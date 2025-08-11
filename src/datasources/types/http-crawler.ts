// src/datasources/types/http-crawler.ts

import { GSDataSource, GSContext, GSStatus, logger, PlainObject } from "@godspeedsystems/core";
import * as cheerio from 'cheerio';

import { URL } from 'url'; // Node.js built-in URL class
import { IngestionData } from '../../functions/ingestion/interfaces';
import axios, { AxiosInstance, AxiosResponse } from 'axios';
import { IngestionTaskDefinition } from "../../functions/ingestion/interfaces";

/**
 * Note: This HttpCrawler class has been refactored to focus solely on data crawling.
 * Logic for authentication testing and webhook processing has been moved to
 * a separate handler or utility class, making this a single-responsibility component.
 */

// Define the simplified configuration for the HttpCrawler.
// 'startUrl' is now a mandatory field, and webhook fields are removed.
export interface HttpCrawlerConfig {
    startUrl: string; // Mandatory for a crawl
    maxDepth?: number;
    recursiveCrawling?: boolean;
    sitemapDiscovery?: boolean;
    allowedDomains?: string[];
    excludePaths?: string[];
    includePaths?: string[];
    requestTimeoutMs?: number;
    userAgent?: string;
    headers?: Record<string, string>;
}

// The payload for the execute method has been simplified.
// All test and webhook-related fields are no longer needed.
export interface HttpCrawlerPayload extends PlainObject {
    taskDefinition: IngestionTaskDefinition;
}

// The core DataSource class for crawling HTTP content.
export default class DataSource extends GSDataSource {
    public config: HttpCrawlerConfig;
    private axiosClient: AxiosInstance;
    private visited: Set<string>; // To keep track of visited URLs for recursive crawling

    /**
     * The constructor initializes the crawler with the task configuration.
     * @param configWrapper The configuration object for the crawler.
     */
    constructor(configWrapper: { config: HttpCrawlerConfig } | HttpCrawlerConfig) {
        super(configWrapper);

        const initialConfig = ('config' in configWrapper) ? (configWrapper as { config: HttpCrawlerConfig }).config : (configWrapper as HttpCrawlerConfig);

        this.config = {
            maxDepth: 1,
            recursiveCrawling: false,
            sitemapDiscovery: false,
            requestTimeoutMs: 30000, // 30 seconds
            userAgent: 'GodspeedCrawler/1.0',
            ...initialConfig,
        } as HttpCrawlerConfig;
        
        // The 'startUrl' is now a mandatory configuration for this crawler to function.
        if (!this.config.startUrl) {
            throw new Error("HttpCrawler: 'startUrl' is required for a standard crawl.");
        }

        this.axiosClient = axios.create({
            timeout: this.config.requestTimeoutMs,
            headers: {
                'User-Agent': this.config.userAgent,
                ...this.config.headers,
            },
        });
        this.visited = new Set<string>();
        logger.info(`HttpCrawler initialized for URL: ${this.config.startUrl}.`);
    }

    /**
     * Initializes the client. For Axios, this is not an asynchronous step.
     */
    public async initClient(): Promise<object> {
        logger.info("HttpCrawler: Initializing HTTP client (Axios).");
        return { status: "ready" };
    }

    /**
     * Executes the crawling task, performing a full crawl from the configured starting URL.
     * @param ctx The standard Godspeed context.
     * @param args The payload containing task-specific information. It is cast to HttpCrawlerPayload.
     */
    async execute(ctx: GSContext, args: PlainObject): Promise<GSStatus> {
        const initialPayload = args as HttpCrawlerPayload;
        const ingestionData: IngestionData[] = [];
        this.visited.clear();

        const config = initialPayload.taskDefinition.source.config as HttpCrawlerConfig;
        
        if (!config.startUrl) {
            logger.error("HttpCrawler: 'startUrl' is required and was not provided.");
            return new GSStatus(false, 400, "Missing 'startUrl' configuration for standard crawl.");
        }

        logger.info(`HttpCrawler: Standard mode - starting crawl from: ${config.startUrl}`);
        
        await this.crawlUrl(config.startUrl, 0, ingestionData, config);

        logger.info(`HttpCrawler: Completed crawl. Fetched ${ingestionData.length} items.`);
        return new GSStatus(true, 200, "HTTP crawl successful.", {
            crawledCount: ingestionData.length,
            data: ingestionData,
        });
    }
    
    /**
     * Recursively crawls a URL and its links up to a specified depth.
     * @param url The URL to crawl.
     * @param depth The current depth of the crawl.
     * @param ingestionData The array to store the fetched data.
     * @param config The configuration for the crawl.
     */
    private async crawlUrl(url: string, depth: number, ingestionData: IngestionData[], config: HttpCrawlerConfig): Promise<void> {
        if (depth > (config.maxDepth || 1) || this.visited.has(url)) {
            return;
        }

        this.visited.add(url);
        logger.info(`HttpCrawler: Fetching URL: ${url} (Depth: ${depth})`);

        try {
            const response: AxiosResponse = await this.axiosClient.get(url);
            const fetchedAt = new Date();

            const item: IngestionData = {
                id: url,
                content: response.data,
                url: url,
                statusCode: response.status,
                fetchedAt: fetchedAt,
                metadata: {
                    contentType: response.headers['content-type'],
                    depth: depth,
                },
            };
            ingestionData.push(item);

            if (config.recursiveCrawling && response.headers['content-type']?.includes('text/html')) {
                const $ = cheerio.load(response.data);
                // FIX: Use cheerio.Element directly as it should be available in the namespace
                const links = $('a[href]')
                    .map((_: number, el: cheerio.Element) => $(el).attr("href")) 
                    .get()
                    .filter(link => link && this.isValidUrl(link, url, config))
                    .map(link => new URL(link!, url).href);

                for (const link of links) {
                    await this.crawlUrl(link, depth + 1, ingestionData, config);
                }
            }
        } catch (error: any) {
            logger.error(`HttpCrawler: Failed to fetch URL ${url}: ${error.message}`, { error });
            ingestionData.push({
                id: url,
                content: `Error fetching: ${error.message}`,
                url: url,
                statusCode: error.response?.status || 500,
                fetchedAt: new Date(),
                metadata: {
                    error: error.message,
                    depth: depth,
                },
            });
        }
    }

    /**
     * Validates a URL based on the crawler's configuration.
     * @param link The URL to validate.
     * @param baseUrl The base URL to resolve relative links.
     * @param config The configuration for the crawl.
     */
    private isValidUrl(link: string, baseUrl: string, config: HttpCrawlerConfig): boolean {
        try {
            const parsedUrl = new URL(link, baseUrl);
            const allowed = config.allowedDomains ? config.allowedDomains.some(domain => parsedUrl.hostname.endsWith(domain)) : true;
            const excluded = config.excludePaths ? config.excludePaths.some(path => parsedUrl.pathname.startsWith(path)) : false;
            const included = config.includePaths ? config.includePaths.some(path => parsedUrl.pathname.startsWith(path)) : true;

            return parsedUrl.protocol.startsWith('http') && allowed && !excluded && included;
        } catch (e) {
            logger.debug(`HttpCrawler: Invalid URL encountered: ${link}`);
            return false;
        }
    }
}

const SourceType = 'DS';
const Type = "http-crawler";
const CONFIG_FILE_NAME = "http-crawler";
const DEFAULT_CONFIG = {
    maxDepth: 1,
    recursiveCrawling: false,
    sitemapDiscovery: false,
    requestTimeoutMs: 30000,
    userAgent: 'GodspeedCrawler/1.0',
};

export {
    DataSource,
    SourceType,
    Type,
    CONFIG_FILE_NAME,
    DEFAULT_CONFIG
};
