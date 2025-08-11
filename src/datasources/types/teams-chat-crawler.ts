// src/datasources/types/teams-chat-crawler.ts

import { GSDataSource, GSContext, GSStatus, logger } from "@godspeedsystems/core";
import axios, { AxiosResponse } from 'axios';
import { IngestionData } from '../../functions/ingestion/interfaces';

export interface TeamsChatCrawlerConfig {
    tenantId?: string;
    clientId?: string;
    clientSecret?: string;
    meetingId?: string;
    userIdForMeetings?: string; // This will NOT be used in _getMeetingChatId, but kept for config/future use.
    webhookMode?: boolean;
    webhookMeetingIdPath?: string;
    webhookChatIdPath?: string;
}

export default class DataSource extends GSDataSource {
    private accessToken: string | undefined;
    private tokenExpiresAt: number = 0; // Unix timestamp in milliseconds
    public config: TeamsChatCrawlerConfig;
    private isConfiguredAndReady: boolean = false; // Internal flag for readiness

    constructor(configWrapper: { config: TeamsChatCrawlerConfig } | TeamsChatCrawlerConfig) {
        super(configWrapper);

        const initialConfig = (configWrapper as { config: TeamsChatCrawlerConfig }).config || (configWrapper as TeamsChatCrawlerConfig);

        this.config = {
            webhookMode: false,
            ...initialConfig,
        } as TeamsChatCrawlerConfig;

        logger.info(`TeamsChatCrawler initialized for tenant: ${this.config.tenantId || 'N/A'} (Webhook Mode: ${this.config.webhookMode})`);
    }
    
    /**
     * Required by GSDataSource. This method is now a stub because initialization
     * is handled lazily in the execute method.
     */
    public async initClient(): Promise<object> {
        logger.info("TeamsChatCrawler: initClient called. Initialization is handled lazily upon execution.");
        return { status: "initialized lazily" };
    }

    /**
     * Performs a lazy initialization check. 
     * This method will validate the configuration and acquire the first access token.
     * It is only called once per instance to set the readiness flag.
     */
    private async _lazyInit(): Promise<void> {
        if (this.isConfiguredAndReady) {
            return; // Already initialized, do nothing
        }

        logger.info(`TeamsChatCrawler: Performing lazy initialization...`);

        // Check for required authentication configurations
        if (!this.config.tenantId || !this.config.clientId || !this.config.clientSecret) {
            const errorMessage = "TeamsChatCrawler: Missing one or more required authentication configurations (tenantId, clientId, clientSecret). This crawler will be disabled.";
            logger.error(errorMessage);
            throw new Error(errorMessage);
        }

        try {
            await this._ensureAccessToken(); // Acquire the first token
            this.isConfiguredAndReady = true;
            logger.info(`TeamsChatCrawler client initialized and ready.`);
        } catch (error) {
            this.isConfiguredAndReady = false;
            logger.error("TeamsChatCrawler: Failed during lazy initialization.", { error });
            throw error; // Re-throw the error to be caught by the caller
        }
    }

    /**
     * Ensures a valid, non-expired access token is available. Refreshes if needed.
     */
    private async _ensureAccessToken(): Promise<string> {
        const now = Date.now();
        // Token considered expired if less than 5 minutes (300,000 ms) remain until expiry
        if (!this.accessToken || this.tokenExpiresAt <= (now + 300000)) {
            logger.info("TeamsChatCrawler: Access token expired or not present. Acquiring new token...");
            try {
                const response = await this._getNewAccessToken(); 
                this.accessToken = response.access_token;
                // Use expires_in from response, convert to milliseconds, and add a buffer (e.g., 5 minutes)
                this.tokenExpiresAt = now + ((response.expires_in - 300) * 1000); // Expires in seconds, so convert to ms and subtract buffer
                logger.info("TeamsChatCrawler: New access token acquired successfully.");
            } catch (error: any) {
                logger.error(`TeamsChatCrawler: Failed to acquire new access token: ${error.message}`, { error });
                throw new Error(`TeamsChatCrawler: Authentication failed during token acquisition: ${error.message}`);
            }
        }
        return this.accessToken!;
    }

    /**
     * Makes the actual request to Azure AD to get a new access token using direct Axios.
     * Uses client_credentials grant type, which is for application permissions.
     */
    private async _getNewAccessToken(): Promise<any> {
        const tokenEndpoint = `https://login.microsoftonline.com/${this.config.tenantId}/oauth2/v2.0/token`;
        const params = new URLSearchParams();
        params.append('client_id', this.config.clientId!); 
        params.append('client_secret', this.config.clientSecret!); 
        // Request permissions for Microsoft Graph (e.g., .default for all consented app permissions)
        params.append('scope', 'https://graph.microsoft.com/.default');
        params.append('grant_type', 'client_credentials');

        try {
            const response: AxiosResponse<any> = await axios.post(tokenEndpoint, params.toString(), {
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                validateStatus: (status) => status >= 200 && status < 300 
            });

            if (response.data && response.data.access_token) {
                return response.data; // Return full data to get expires_in
            } else {
                const errorMessage = `No access token received. Response: ${JSON.stringify(response.data)}`;
                throw new Error(errorMessage);
            }
        } catch (error: any) {
            logger.error(`TeamsChatCrawler: Error during token request to Azure AD: ${error.message}`, { error: error.response?.data || error.message });
            throw new Error(`Failed to get new access token: ${error.response?.data?.error_description || error.message}`); 
        }
    }

    /**
     * Fetches the chat ID (threadId) associated with a Teams online meeting.
     * Now uses the /communications/onlineMeetings endpoint for Application Permissions.
     * @param meetingId The GUID of the online meeting.
     * @returns The chat ID (threadId) or undefined if not found.
     */
    private async _getMeetingChatId(meetingId: string): Promise<string | undefined> { // Removed userId parameter
        const accessToken = await this._ensureAccessToken(); 
        // FIX: Reverted API endpoint to /communications/onlineMeetings
        const graphApiUrl = `https://graph.microsoft.com/v1.0/communications/onlineMeetings/${meetingId}`;

        try {
            logger.info(`TeamsChatCrawler: Fetching chat info for meeting '${meetingId}' using application permissions directly via /communications endpoint.`);
            const response: AxiosResponse<any> = await axios.get(graphApiUrl, {
                headers: { Authorization: `Bearer ${accessToken}` },
                validateStatus: (status) => status >= 200 && status < 300
            });

            if (response.data && response.data.chatInfo && response.data.chatInfo.threadId) {
                logger.info(`TeamsChatCrawler: Found chat ID '${response.data.chatInfo.threadId}' for meeting '${meetingId}'.`);
                return response.data.chatInfo.threadId;
            }
            logger.warn(`TeamsChatCrawler: No chat info found (or no threadId) for meeting '${meetingId}'. Response: ${JSON.stringify(response.data)}`);
            return undefined;
        } catch (error: any) {
            logger.error(`TeamsChatCrawler: Failed to get chat ID for meeting '${meetingId}': ${error.message}`, { error: error.response?.data || error.message });
            throw new Error(`Failed to get chat ID for meeting '${meetingId}': ${error.response?.data?.error_description || error.message}`);
        }
    }

    /**
     * Fetches all chat messages for a given chat ID, handling pagination.
     */
    private async _fetchChatMessages(chatId: string): Promise<any[]> { 
        const accessToken = await this._ensureAccessToken(); 
        let allMessages: any[] = [];
        let nextLink: string | undefined = `https://graph.microsoft.com/v1.0/chats/${chatId}/messages`; 

        logger.info(`TeamsChatCrawler: Fetching chat messages for chat ID: ${chatId}`);

        try {
            while (nextLink) {
                const response: AxiosResponse<any> = await axios.get(nextLink, {
                    headers: { Authorization: `Bearer ${accessToken}` },
                    validateStatus: (status) => status >= 200 && status < 300
                });

                if (response.data && Array.isArray(response.data.value)) {
                    allMessages = allMessages.concat(response.data.value);
                    nextLink = response.data['@odata.nextLink']; 
                    logger.debug(`TeamsChatCrawler: Fetched ${response.data.value.length} messages. Total: ${allMessages.length}. Next link: ${nextLink || 'none'}`);
                } else {
                    logger.warn(`TeamsChatCrawler: No messages found or unexpected response for chat '${chatId}'. Response: ${JSON.stringify(response.data)}`);
                    nextLink = undefined;
                }
            }
            logger.info(`TeamsChatCrawler: Finished fetching all ${allMessages.length} messages for chat ID: ${chatId}.`);
            return allMessages;
        } catch (error: any) {
            logger.error(`TeamsChatCrawler: Failed to fetch chat messages for chat ID '${chatId}': ${error.message}`, { error: error.response?.data || error.message });
            throw new Error(`Failed to fetch chat messages for chat ID '${chatId}': ${error.response?.data?.error_description || error.message}`);
        }
    }

    /**
     * Helper to get nested property from an object (e.g., 'data.url')
     * Supports array indexing like 'Records[0]'
     */
    private getNestedProperty(obj: any, path: string): any | undefined {
        return path.split('.').reduce((acc, part) => {
            if (acc === undefined || acc === null) return undefined;

            const arrayMatch = part.match(/(\w+)\[(\d+)\]/);
            if (arrayMatch) {
                const arrayName = arrayMatch[1];
                const index = parseInt(arrayMatch[2], 10);
                return acc[arrayName]?.[index];
            }
            return acc[part];
            }, obj);
    }

    /**
     * Executes the Teams Chat Crawler.
     * This method handles both standard fetching by meeting ID and webhook-triggered ingestion.
     * It performs a lazy initialization check before proceeding.
     *
     * @param ctx The Godspeed context.
     * @param initialPayload Optional payload, used for webhook data.
     * @returns A GSStatus containing the ingested data.
     */
    async execute(ctx: GSContext, initialPayload?: any): Promise<GSStatus> {
        try {
            await this._lazyInit();

            const fetchedAt = new Date();
            const ingestionData: IngestionData[] = [];
            let targetChatId: string | undefined;

            // --- Webhook Mode Logic ---
            if (this.config.webhookMode && initialPayload?.webhookPayload) {
                logger.info(`TeamsChatCrawler: Operating in webhook mode.`);
                const rawWebhookPayload = initialPayload.webhookPayload;

                const webhookMeetingId = this.config.webhookMeetingIdPath ? this.getNestedProperty(rawWebhookPayload, this.config.webhookMeetingIdPath) : undefined;
                const webhookChatId = this.config.webhookChatIdPath ? this.getNestedProperty(rawWebhookPayload, this.config.webhookChatIdPath) : undefined;

                if (webhookChatId) {
                    targetChatId = webhookChatId;
                    logger.info(`TeamsChatCrawler: Extracted chat ID '${targetChatId}' directly from webhook payload.`);
                } else if (webhookMeetingId) { // userIdForMeetings is no longer strictly needed here
                    logger.info(`TeamsChatCrawler: Extracted meeting ID '${webhookMeetingId}' from webhook. Attempting to get chat ID directly from meeting.`);
                    targetChatId = await this._getMeetingChatId(webhookMeetingId); // userId parameter removed
                } else {
                    logger.warn(`TeamsChatCrawler: Webhook payload did not contain a usable meeting/chat ID. Ingesting raw payload.`);
                    ingestionData.push({
                        id: `teams-webhook-raw-${fetchedAt.getTime()}`,
                        content: JSON.stringify(rawWebhookPayload),
                        url: 'N/A',
                        statusCode: 200,
                        fetchedAt: fetchedAt,
                        metadata: {
                            sourceWebhookPayload: rawWebhookPayload,
                            ingestionType: 'raw_webhook_payload_teams',
                        }
                    });
                }
            } else {
                // --- Standard Mode Logic ---
                logger.info(`TeamsChatCrawler: Operating in standard mode.`);
                if (!this.config.meetingId) {
                    return new GSStatus(false, 400, "TeamsChatCrawler: 'meetingId' is required in standard mode.");
                }
                // userIdForMeetings is no longer used in the API call for getting chat ID from meeting ID directly.
                logger.info(`TeamsChatCrawler: Using configured meeting ID '${this.config.meetingId}'.`);
                targetChatId = await this._getMeetingChatId(this.config.meetingId); // userId parameter removed
            }

            if (targetChatId) {
                const messages = await this._fetchChatMessages(targetChatId); 
                messages.forEach(msg => {
                    ingestionData.push({
                        id: `${targetChatId}-${msg.id}`,
                        content: msg.body?.content || '',
                        url: msg.webUrl || `https://teams.microsoft.com/l/chat/${targetChatId}/0?context=%7b%22chatId%22%3a%22${targetChatId}%22%7d`,
                        statusCode: 200,
                        fetchedAt: fetchedAt,
                        metadata: {
                            chatId: targetChatId,
                            messageId: msg.id,
                            createdDateTime: msg.createdDateTime,
                            lastModifiedDateTime: msg.lastModifiedDateTime,
                            messageType: msg.messageType,
                            from: msg.from?.user?.displayName || msg.from?.application?.displayName || 'Unknown',
                            subject: msg.subject,
                            importance: msg.importance,
                            originalMessage: msg
                        }
                    });
                });
                logger.info(`TeamsChatCrawler: Ingested ${ingestionData.length} chat messages for chat ID: ${targetChatId}.`);
            } else if (ingestionData.length === 0) {
                return new GSStatus(true, 200, "TeamsChatCrawler: No chat ID found or no messages to ingest.", { crawledCount: 0 });
            }

            return new GSStatus(true, 200, "Teams chat ingestion successful.", {
                crawledCount: ingestionData.length,
                data: ingestionData,
            });

        } catch (error: any) {
            logger.error(`TeamsChatCrawler: Execution failed: ${error.message}`, { error });
            return new GSStatus(false, 500, `Teams chat ingestion failed: ${error.message}`);
        }
    }
}

const SourceType = 'DS';
const Type = "teams-chat-crawler";
const CONFIG_FILE_NAME = "teams-chat-crawler";
const DEFAULT_CONFIG = {
    tenantId: "", 
    clientId: "",
    clientSecret: "",
    webhookMode: false,
    webhookMeetingIdPath: "data.meetingId",
    webhookChatIdPath: "data.chatId",
};

export {
    DataSource,
    SourceType,
    Type,
    CONFIG_FILE_NAME,
    DEFAULT_CONFIG
};
