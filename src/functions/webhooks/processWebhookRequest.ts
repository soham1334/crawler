//C:\Users\SOHAM\Desktop\Crawler-sdk\Crawler-sdk\src\functions\webhooks\processWebhookRequest.ts

import * as crypto from 'crypto';
import { logger } from '@godspeedsystems/core';
import { ProcessedWebhookResult } from '../ingestion/interfaces'; // Import the new interface

/**
 * Defines the structured result returned by any webhook handler.
 */
export interface WebhookResult {
    success: boolean;
    externalResourceId?: string;
    rawPayload?: any;
    changeType?: 'UPSERT' | 'DELETE' | 'UNKNOWN';
    error?: string;
    // Added a flag to indicate if signature validation was attempted and succeeded
    signatureValidated?: boolean; 
}

/**
 * Internal handler for Git webhooks.
 * This function is not exported; it's used only by the central processor.
 */
const handleGitWebhook = (
    headers: Record<string, string>,
    body: string,
    secret?: string // Make secret optional
): WebhookResult => {
    let payload: any;
    try {
        payload = JSON.parse(body);
    } catch (e: any) {
        return { success: false, error: 'Invalid JSON payload.', signatureValidated: false };
    }

    let signatureValidated = false;
    if (secret) { // Only attempt validation if secret is provided
        try {
            const signature = headers['x-hub-signature-256'] || headers['x-hub-signature'];
            if (!signature) {
                // Not an error if secret is optional, just means no signature to validate
                logger.warn('Git webhook: Missing X-Hub-Signature header for validation.');
            } else {
                const [algorithm, hash] = signature.split('=');
                if (algorithm !== 'sha256') {
                    return { success: false, error: 'Unsupported signature algorithm.', signatureValidated: false };
                }
                const hmac = crypto.createHmac(algorithm, secret);
                hmac.update(body);
                const calculatedHash = hmac.digest('hex');
                if (calculatedHash !== hash) {
                    return { success: false, error: 'Invalid webhook signature.', signatureValidated: false };
                }
                signatureValidated = true; // Signature successfully validated
            }
        } catch (e: any) {
            logger.error('Error during Git webhook signature validation:', e);
            return { success: false, error: 'Signature validation failed internally.', signatureValidated: false };
        }
    }

    const eventType = headers['x-github-event'];
    let changeType: 'UPSERT' | 'DELETE' | 'UNKNOWN' = 'UNKNOWN';
    if (eventType === 'push') {
        changeType = payload.deleted ? 'DELETE' : 'UPSERT';
    } else if (eventType === 'pull_request') {
         changeType = 'UPSERT';
    }

    const externalResourceId = payload.repository?.full_name; // Use full_name (owner/repo)
    if (!externalResourceId) {
        return { success: false, error: 'Could not extract externalResourceId (repository full name).', signatureValidated: signatureValidated };
    }

    return {
        success: true,
        externalResourceId: `https://github.com/${externalResourceId}`, // Convert back to full URL for consistency with task config
        rawPayload: payload,
        changeType: changeType,
        signatureValidated: signatureValidated
    };
};

/**
 * Internal handler for Google Drive webhooks.
 * This function is not exported; it's used only by the central processor.
 */
const handleGDriveWebhook = (
    headers: Record<string, string>,
    body: string, 
    expectedToken?: string 
): WebhookResult => {
    console.log("DEBUG START------- FROM handlegdrive-----------------")
    console.log("headers:",headers)
    console.log("expectedToken:",expectedToken)
    console.log("DEBUG END------------------------------------------")

    let signatureValidated = false;
    if (expectedToken) { 
        const channelToken = headers['x-goog-channel-id'];
        if (!channelToken || channelToken !== expectedToken) {
            return { success: false, error: 'Invalid channel ID or token mismatch.', signatureValidated: false };
        }
        signatureValidated = true; 
    } else {
        logger.warn('GDrive webhook: No expected token provided for validation.');
    }

    // FIX: Extract the actual Google Drive file/folder ID from x-goog-resource-uri
    const resourceUri = headers['x-goog-resource-uri'];
    let externalResourceId: string | undefined; // This will be the folder ID

    if (resourceUri) {
        try {
            // The URI looks like: https://www.googleapis.com/drive/v3/files/FOLDER_ID?alt=json&null
            const url = new URL(resourceUri);
            const pathSegments = url.pathname.split('/');
            // The folder ID is typically the last segment before query parameters
            externalResourceId = pathSegments[pathSegments.length - 1];
        } catch (e: any) {
            logger.error(`Failed to parse x-goog-resource-uri: ${resourceUri}. Error: ${e.message}`);
        }
    }

    if (!externalResourceId) {
        return { success: false, error: 'Could not extract actual Drive folder ID from x-goog-resource-uri.', signatureValidated: signatureValidated };
    }

    const resourceState = headers['x-goog-resource-state'];
    let changeType: 'UPSERT' | 'DELETE' | 'UNKNOWN' = 'UNKNOWN';
    
    if (resourceState === 'exists' || resourceState === 'add' || resourceState === 'update') {
        changeType = 'UPSERT';
    } else if (resourceState === 'not_exists' || resourceState === 'trash') {
        changeType = 'DELETE';
    }

    const rawPayload = {
        // Store the channel's resource ID (from x-goog-resource-id) for deregistration
        channelResourceId: headers['x-goog-resource-id'], 
        resourceState: resourceState,
        
        'x-goog-channel-id': headers['x-goog-channel-id'],
        'x-goog-message-number': headers['x-goog-message-number'],
        'x-goog-resource-state': headers['x-goog-resource-state'],
        'x-goog-resource-uri': headers['x-goog-resource-uri'],
        'x-goog-resource-uri-path': headers['x-goog-resource-uri-path'],
    };
    console.log("DEBUG START------- FROM handlegdrive-----------------")
    console.log("externalResourceId (folder ID):",externalResourceId) // This line confirms it's the folder ID
    console.log("rawPayload (includes channelResourceId):",rawPayload)
    console.log("DEBUG END------------------------------------------")
    return {
        success: true,
        externalResourceId: externalResourceId, // This is the actual folder ID
        rawPayload: rawPayload,
        changeType: changeType,
        signatureValidated: signatureValidated
    };
};



/**
 * A central, public function to process all incoming webhook requests.
 * It selects the correct internal handler based on the service type and
 * performs the authentication and data extraction.
 *
 * @param webhookService The type of webhook service (e.g., 'git-crawler', 'gdrive-crawler').
 * @param headers The raw HTTP headers from the incoming request.
 * @param secret The shared secret or token required for authentication (optional for initial parsing).
 * @param body The raw HTTP body from the incoming request.
 * @returns A structured ProcessedWebhookResult object.
 */
export const processWebhookRequest = (
    webhookService: string,
    headers: Record<string, string>,
    secret: string | undefined, // Make secret optional
    body: any
): ProcessedWebhookResult => {
    let bodyString: string;
    
    if (typeof body === 'object' && body !== null) {
        bodyString = JSON.stringify(body);
    } else if (typeof body === 'string') {
        bodyString = body;
    } else {
        return { isValid: false, error: 'Invalid webhook body type.' };
    }

    let result: WebhookResult;

    // Dispatch to the correct internal handler based on the endpoint.
    if (webhookService === 'git-crawler') {
        result = handleGitWebhook(headers, bodyString, secret);
    } else if (webhookService === 'googledrive-crawler') {
        result = handleGDriveWebhook(headers, bodyString, secret);
    } else {
        result = { success: false, error: `No handler found for webhook service: ${webhookService}` };
    }

    // Map the WebhookResult to a ProcessedWebhookResult
    return {
        isValid: (result.success && (secret ? result.signatureValidated : true)) as boolean, // isValid considers signature only if secret was provided
        payload: result.rawPayload,
        externalResourceId: result.externalResourceId,
        changeType: result.changeType,
        error: result.error || (result.success && !result.signatureValidated && secret ? 'Webhook signature validation skipped or failed.' : undefined)
    };
};
