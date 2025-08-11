import axios, { AxiosInstance } from 'axios';
import { GSContext, GSDataSource, GSStatus } from "@godspeedsystems/core";
import { logger } from "@godspeedsystems/core";

/**
 * A utility class for interacting with the GitHub API for non-crawling tasks.
 * This class does NOT implement GSDataSource.
 *
 * NOTE: This version correctly uses 'axios' for all HTTP requests and the
 * dedicated 'logger' from the core library, as this is the intended pattern
 * for the application's runtime.
 */

/**
 * A client to interact with the Git provider's API.
 */
export class GitAPIClient {
    private axiosClient: AxiosInstance;
    private baseUrl: string;

    constructor(accessToken: string) {
        if (!accessToken) {
            throw new Error('Access token is required for GitAPIClient.');
        }
        // In a real implementation, this would be a specific API URL, e.g., 'https://api.github.com'
        this.baseUrl = 'https://api.github.com';

        this.axiosClient = axios.create({
            baseURL: this.baseUrl,
            headers: {
                'Authorization': `token ${accessToken}`,
                'Content-Type': 'application/json',
            },
            timeout: 15000, // 15 seconds
        });
    }

    /**
     * Creates a webhook for a given repository.
     * @param repoName The name of the repository (e.g., 'owner/repo-name').
     * @param payload The webhook configuration payload.
     * @returns A Promise resolving to the API response data.
     */
    public async createWebhook(repoName: string, payload: any): Promise<any> {
        logger.info(`[GitAPIClient] Registering webhook for repo: ${repoName}`);
        try {
            const response = await this.axiosClient.post(`/repos/${repoName}/hooks`, payload);
            return response.data;
        } catch (error: any) {
            logger.error(`[GitAPIClient] Failed to create webhook for ${repoName}: ${error.message}`, {
                status: error.response?.status,
                data: error.response?.data,
            });
            throw error;
        }
    }

    /**
     * Deletes a webhook by its ID.
     * @param repoName The repository name (required by many Git APIs for hook deletion).
     * @param webhookId The ID of the webhook to delete.
     */
    public async deleteWebhook(repoName: string, webhookId: string): Promise<void> {
    
    logger.info(`[GitAPIClient] Attempting to delete webhook with ID: ${webhookId} from repository: ${repoName}`);

    try {
        // First, confirm the webhook exists by listing all webhooks.
        // This is a crucial debugging step.
        const allWebhooksResponse = await this.axiosClient.get(`/repos/${repoName}/hooks`);
        
        // Check if the webhook with the given ID exists in the list
        const webhookExists = allWebhooksResponse.data.some(
            (webhook: { id: number }) => webhook.id === Number(webhookId)
        );

        if (!webhookExists) {
            logger.warn(`[GitAPIClient] Webhook with ID ${webhookId} not found in the repository's hooks list. It may have already been deleted or the ID is incorrect.`);
            // Throw an error to stop execution, as the webhook cannot be deleted.
            throw new Error(`Webhook with ID ${webhookId} not found. Status: 404`);
        }

        // Now, attempt to delete the webhook.
        await this.axiosClient.delete(`/repos/${repoName}/hooks/${Number(webhookId)}`);
        logger.info(`[GitAPIClient] Successfully deleted webhook with ID: ${webhookId}`);

    } catch (error: any) {
        // Log the full error details, including status code and response data.
        logger.error(`[GitAPIClient] Failed to delete webhook ${webhookId}: ${error.message}`, {
            status: error.response?.status,
            data: error.response?.data,
        });
        throw error;
    }
}

    /**
     * Fetches the authenticated user's profile to verify the access token.
     * @returns A Promise resolving to the user profile object.
     */
    public async getUserProfile(): Promise<any> {
        logger.info(`[GitAPIClient] Verifying token...`);
        try {
            const response = await this.axiosClient.get(`/user`);
            return response.data;
        } catch (error: any) {
            logger.error(`[GitAPIClient] Token verification failed: ${error.message}`, {
                status: error.response?.status,
                data: error.response?.data,
            });
            throw error;
        }
    }
}

/**
 * Interface for the result of a webhook registration attempt.
 */
export interface WebhookRegistrationResult {
    success: boolean;
    externalId?: string;
    error?: string;
}

/**
 * Interface for the result of a webhook deregistration attempt.
 */
export interface WebhookDeregistrationResult {
    success: boolean;
    error?: string;
}

export class GitApiUtils {

    /**
     * Registers a new webhook with the GitHub service.
     */
    public static async registerWebhook(
        externalResourceId: string,
        callbackUrl: string,
        secret: string,
        accessToken: string
    ): Promise<WebhookRegistrationResult> {
        // Log that the registration process is starting
        logger.info(`[GitApiUtils] Starting webhook registration for repository: ${externalResourceId}`);
        console.log("DEBUG START-------from regisgit------------")
        console.log("externalResourceId/repoName:",externalResourceId) 
        console.log("callbackUrl:",callbackUrl)
        console.log("secret:",secret)
        console.log(" accessToken:", accessToken)
        console.log("DEBUG END --------------------------------------")
        try {
           

            const gitClient = new GitAPIClient(accessToken);
            const repoName = externalResourceId;

            const webhookPayload = {
                name: 'web',
                active: true,
                events: ['push', 'pull_request'],
                config: {
                    url: callbackUrl,
                    content_type: 'json',
                    secret: secret,
                },
            };
            const response = await gitClient.createWebhook(repoName, webhookPayload);

            // Log successful registration with the new webhook ID
            logger.info(`[GitApiUtils] Successfully registered webhook with ID: ${response.id} for repository: ${externalResourceId}`);
            
            return { success: true,externalId: response.id };
        } catch (error: any) {
            // Log failed registration attempt
            logger.error(`[GitApiUtils] Failed to register webhook for ${externalResourceId}: ${error.message}`);
            return { success: false, error: error.message };
        }
    }

    /**
     * De-registers a webhook with the GitHub service.
     */
    public static async deregisterWebhook(
    externalResourceId: string, // e.g., 'username/repo'
    webhookId: string,
    accessToken: string
): Promise<WebhookDeregistrationResult> {
    // Log that the deregistration process is starting
    logger.info(`[GitApiUtils] Starting webhook deregistration for webhook ID: ${webhookId} on repository: ${externalResourceId}`);

    try {
        if (!externalResourceId || !webhookId || !accessToken) {
            return { success: false, error: 'Missing required parameters' };
        }

        const gitClient = new GitAPIClient(accessToken);

        await gitClient.deleteWebhook(externalResourceId, webhookId);

        // Log successful deregistration
        logger.info(`[GitApiUtils] Successfully deregistered GitHub webhook with ID: ${webhookId}`);
        return { success: true };

    } catch (error: any) {
        // Log failed deregistration attempt
        logger.error(`[GitApiUtils] Failed to deregister GitHub webhook ${webhookId}: ${error.message}`);
        return { success: false, error: error.message };
    }
}

    /**
     * Verifies that the access token is valid for a given user.
     */
    public static async verifyCredentials(accessToken: string): Promise<boolean> {
        try {
            const gitClient = new GitAPIClient(accessToken);
            await gitClient.getUserProfile();
            return true;
        } catch (error) {
            return false;
        }
    }
}
