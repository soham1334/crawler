//C:\Users\SOHAM\Desktop\Crawler-sdk\Crawler-sdk\src\functions\webhooks\git-webhook-handler.ts

import * as crypto from 'crypto';

/**
 * Interface for the structured result returned by the webhook handler.
 */
export interface WebhookResult {
    success: boolean;
    externalResourceId?: string;
    rawPayload?: any;
    changeType?: 'UPSERT' | 'DELETE' | 'UNKNOWN';
    error?: string;
}

/**
 * Handles incoming webhook POST requests from a Git service (e.g., GitHub).
 * This function is stateless and performs authentication and data extraction.
 *
 * @param headers The raw HTTP headers from the incoming request.
 * @param body The raw HTTP body (payload) from the incoming request.
 * @param secret The shared secret registered with the webhook for authentication.
 * @returns A structured WebhookResult object.
 */
export const gitWebhookHandler = (
    headers: Record<string, string>,
    body: string,
    secret: string
): WebhookResult => {
    try {
        // --- 1. Authentication: Verify the request signature ---
        const signature = headers['x-hub-signature-256'] || headers['x-hub-signature'];
        if (!signature) {
            return { success: false, error: 'Missing X-Hub-Signature header.' };
        }

        // The signature header is in the format "sha256=..."
        const [algorithm, hash] = signature.split('=');
        if (algorithm !== 'sha256') {
             return { success: false, error: 'Unsupported signature algorithm.' };
        }

        // Calculate our own hash using the shared secret and the request body
        const hmac = crypto.createHmac(algorithm, secret);
        hmac.update(body);
        const calculatedHash = hmac.digest('hex');

        // Compare the calculated hash with the one from the header
        if (calculatedHash !== hash) {
            return { success: false, error: 'Invalid webhook signature.' };
        }

        // --- 2. Payload Extraction ---
        let payload: any;
        try {
            payload = JSON.parse(body);
        } catch (e) {
            return { success: false, error: 'Invalid JSON payload.' };
        }

        // Determine the change type based on the 'X-GitHub-Event' header
        const eventType = headers['x-github-event'];
        let changeType: 'UPSERT' | 'DELETE' | 'UNKNOWN' = 'UNKNOWN';

        if (eventType === 'push') {
            changeType = 'UPSERT';
            // A 'push' event can also indicate a deletion if the branch is deleted.
            if (payload.deleted) {
                changeType = 'DELETE';
            }
        } else if (eventType === 'pull_request') {
             // For simplicity, we'll treat pull requests as an UPSERT,
             // signaling a potential change to be crawled.
             changeType = 'UPSERT';
        }

        // Extract the unique resource ID (the repository URL)
        const externalResourceId = payload.repository?.html_url;
        if (!externalResourceId) {
            return { success: false, error: 'Could not extract externalResourceId from payload.' };
        }

        // --- 3. Return a successful result object ---
        return {
            success: true,
            externalResourceId: externalResourceId,
            rawPayload: payload,
            changeType: changeType
        };

    } catch (e) {
        console.error('Error processing git webhook:', e);
        return { success: false, error: 'An internal error occurred.' };
    }
};
