//C:\Users\SOHAM\Desktop\Crawler-sdk\Crawler-sdk\src\functions\webhooks\gdrive-webhook-handler.ts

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
 * Handles incoming webhook POST requests from Google Drive.
 * This function is stateless and performs authentication and data extraction.
 *
 * @param headers The raw HTTP headers from the incoming request.
 * @param body The raw HTTP body (payload) from the incoming request.
 * @param expectedToken The shared channel token registered with the webhook for authentication.
 * @returns A structured WebhookResult object.
 */
export const gdriveWebhookHandler = (
    headers: Record<string, string>,
    body: string,
    expectedToken: string
): WebhookResult => {
    try {
        // --- 1. Authentication: Verify the channel token ---
        const channelToken = headers['x-goog-channel-token'];
        if (!channelToken) {
            return { success: false, error: 'Missing X-Goog-Channel-Token header.' };
        }
        
        // Compare the token from the header with our expected, registered token
        if (channelToken !== expectedToken) {
            return { success: false, error: 'Invalid channel token.' };
        }

        // --- 2. Payload Extraction ---
        // For Google Drive, the body is typically empty. The key information is in the headers.
        const externalResourceId = headers['x-goog-resource-id'];
        if (!externalResourceId) {
            return { success: false, error: 'Could not extract X-Goog-Resource-Id from headers.' };
        }

        // Determine the change type from the 'X-Goog-Resource-State' header
        const resourceState = headers['x-goog-resource-state'];
        let changeType: 'UPSERT' | 'DELETE' | 'UNKNOWN' = 'UNKNOWN';

        if (resourceState === 'exists') {
            // This state indicates a change, update, or new file.
            changeType = 'UPSERT';
        } else if (resourceState === 'not_exists') {
            // This state indicates a deletion.
            changeType = 'DELETE';
        }

        // Since the body is often empty, we can just return a success object with extracted info.
        // If the body is not empty, we can include it as well.
        let rawPayload = {};
        if (body) {
            try {
                rawPayload = JSON.parse(body);
            } catch (e) {
                // Ignore parsing errors if the body isn't expected to be JSON.
                console.warn('Could not parse Google Drive webhook body as JSON.');
            }
        }

        // --- 3. Return a successful result object ---
        return {
            success: true,
            externalResourceId: externalResourceId,
            rawPayload: rawPayload,
            changeType: changeType
        };

    } catch (e) {
        console.error('Error processing GDrive webhook:', e);
        return { success: false, error: 'An internal error occurred.' };
    }
};
