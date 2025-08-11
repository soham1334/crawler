// src/datasources/types/git-crawler.ts

import { GSContext, GSDataSource, GSStatus, logger, PlainObject } from "@godspeedsystems/core";
import simpleGit, { SimpleGit, CloneOptions } from "simple-git";
import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';
import { v4 as uuidv4 } from 'uuid';
import { IngestionData } from '../../functions/ingestion/interfaces';
import { IngestionTaskDefinition } from "../../functions/ingestion/interfaces";

// Define GitHubPushPayload interfaces for type safety.
export interface GitHubCommit {
    id: string;
    message: string;
    timestamp: string;
    url: string;
    author: { name: string; email: string; username: string };
    added?: string[];
    removed?: string[];
    modified?: string[];
}

export interface GitHubRepository {
    id: number;
    name: string;
    full_name: string;
    html_url: string;
}

export interface GitHubPushPayload {
    ref: string;
    before: string;
    after: string;
    repository: GitHubRepository;
    pusher: { name: string; email: string };
    commits: GitHubCommit[];
    head_commit: GitHubCommit;
}

// Configuration for the GitCrawler.
export interface GitCrawlerConfig {
    repoUrl: string;
    branch?: string;
    depth?: number;
}

// Define the structure of the initialPayload passed to the execute method.
export interface GitCrawlerPayload extends PlainObject {
    webhookPayload?: GitHubPushPayload;
    taskDefinition: IngestionTaskDefinition;
}

export default class DataSource extends GSDataSource {
    private git: SimpleGit = simpleGit();
    public config: GitCrawlerConfig;

    constructor(configWrapper: { config: GitCrawlerConfig } | GitCrawlerConfig) {
        super(configWrapper);

        const extractedConfig = ('config' in configWrapper) ? (configWrapper as { config: GitCrawlerConfig }).config : (configWrapper as GitCrawlerConfig);

        this.config = {
            branch: "main",
            depth: 1,
            ...extractedConfig,
        } as GitCrawlerConfig;

        if (!this.config.repoUrl) {
            throw new Error("GitCrawler: 'repoUrl' is required in the configuration.");
        }

        logger.info(`GitCrawler initialized for repo: ${this.config.repoUrl}. Local path will be temporary.`);
    }

    public async initClient(): Promise<object> {
        logger.info("GitCrawler client initialized (ready).");
        return { status: "connected" };
    }

    async execute(ctx: GSContext, args: PlainObject): Promise<GSStatus> {
        const initialPayload = args as GitCrawlerPayload;
        const fetchedAt = new Date();
        const baseTempDir = os.tmpdir();
        const tempLocalPath = path.join(baseTempDir, `git-crawler-${uuidv4()}`);

        try {
            // --- SCENARIO 1: TARGETED CRAWL (WEBHOOK) ---
            if (initialPayload?.webhookPayload) {
                logger.info(`GitCrawler: Operating in webhook mode.`);
                const githubPayload = initialPayload.webhookPayload;

                if (!githubPayload.ref || !githubPayload.repository || !Array.isArray(githubPayload.commits)) {
                    throw new Error("Invalid GitHub Push webhook payload structure.");
                }
                logger.info(`GitCrawler: Processing GitHub push for repo '${githubPayload.repository.full_name}', ref: '${githubPayload.ref}', after commit: ${githubPayload.after}`);

                const webhookBranch = githubPayload.ref.replace('refs/heads/', '');

                // Pass the correct branch and depth from this.config
                await this.ensureLocalRepo(githubPayload.repository.html_url, webhookBranch, { ...this.config, localPath: tempLocalPath });
                await this.git.cwd(tempLocalPath).reset(['--hard', githubPayload.after]);
                logger.info(`GitCrawler: Reset temporary local repo to commit ${githubPayload.after}`);

                const ingestionData: IngestionData[] = [];
                const headCommit = githubPayload.head_commit;
                if (headCommit) {
                    const changedFiles = [
                        ...(headCommit.added || []).map(f => ({ path: f, type: 'added' })),
                        ...(headCommit.modified || []).map(f => ({ path: f, type: 'modified' }))
                    ];

                    for (const fileChange of changedFiles) {
                        const fullPath = path.join(tempLocalPath, fileChange.path);
                        try {
                            const content = await fs.readFile(fullPath, 'utf8');
                            ingestionData.push({
                                id: `${githubPayload.repository.full_name}-${fileChange.path}`,
                                content: content,
                                url: `${githubPayload.repository.html_url}/blob/${webhookBranch}/${fileChange.path}`,
                                statusCode: 200,
                                fetchedAt: fetchedAt,
                                metadata: {
                                    filePath: fileChange.path,
                                    changeType: fileChange.type,
                                    commitSha: headCommit.id,
                                    commitMessage: headCommit.message,
                                    repo: githubPayload.repository.full_name,
                                    branch: webhookBranch,
                                    pusher: githubPayload.pusher.name,
                                    commitAuthor: headCommit.author.name
                                }
                            });
                        } catch (readError: any) {
                            logger.warn(`GitCrawler: Could not read file ${fullPath} for ingestion (added/modified): ${readError.message}`);
                            ingestionData.push({
                                id: `${githubPayload.repository.full_name}-${fileChange.path}-error`,
                                content: `Error reading file: ${readError.message}`,
                                statusCode: 500,
                                fetchedAt: fetchedAt,
                                metadata: {
                                    filePath: fileChange.path,
                                    changeType: fileChange.type,
                                    commitSha: headCommit.id,
                                    repo: githubPayload.repository.full_name,
                                    branch: webhookBranch,
                                    error: readError.message
                                }
                            });
                        }
                    }

                    for (const removedFile of (headCommit.removed || [])) {
                        ingestionData.push({
                            id: `${githubPayload.repository.full_name}-${removedFile}`,
                            content: '',
                            url: `${githubPayload.repository.html_url}/blob/${webhookBranch}/${removedFile}`,
                            statusCode: 200,
                            fetchedAt: fetchedAt,
                            metadata: {
                                filePath: removedFile,
                                changeType: 'removed',
                                commitSha: headCommit.id,
                                commitMessage: headCommit.message,
                                repo: githubPayload.repository.full_name,
                                branch: webhookBranch,
                                pusher: githubPayload.pusher.name,
                                commitAuthor: headCommit.author.name
                            }
                        });
                    }
                } else {
                    logger.warn(`GitCrawler: No head_commit found in GitHub push payload for detailed file changes.`);
                }

                logger.info(`GitCrawler: Processed webhook, generated ${ingestionData.length} IngestionData items.`);
                return new GSStatus(true, 200, "Webhook processed and files ingested.", { data: ingestionData });

            }

            // --- SCENARIO 2: FULL CRAWL (DEFAULT) ---
            else {
                logger.info(`GitCrawler: Operating in standard (full clone) mode.`);
                const { repoUrl, branch, depth } = this.config;

                if (!repoUrl) {
                    return new GSStatus(false, 400, "Missing 'repoUrl' configuration for standard crawl.");
                }

                // Pass the correct branch and depth to ensureLocalRepo
                await this.ensureLocalRepo(repoUrl, branch, { ...this.config, localPath: tempLocalPath });
                const allFilesData = await this.readAllFilesFromLocalPath(tempLocalPath, repoUrl, fetchedAt, branch);
                logger.info(`GitCrawler: Cloned/Pulled and read ${allFilesData.length} files from ${repoUrl}.`);

                return new GSStatus(true, 200, "Repository cloned/pulled and files read successfully", {
                    path: tempLocalPath,
                    branch: branch,
                    repoUrl: repoUrl,
                    data: allFilesData
                });
            }
        } catch (error: any) {
            const errMessage = error instanceof Error ? error.message : "Unknown error during Git operation";
            logger.error(`Git operation failed for ${this.config.repoUrl}: ${errMessage}`, { error: error });
            return new GSStatus(false, 500, `Git operation failed: ${errMessage}`, {
                repoUrl: this.config.repoUrl,
                localPath: tempLocalPath,
                error: errMessage,
            });
        } finally {
            try {
                if (await fs.access(tempLocalPath).then(() => true).catch(() => false)) {
                    logger.info(`GitCrawler: Cleaning up temporary local path: ${tempLocalPath}`);
                    await fs.rm(tempLocalPath, { recursive: true, force: true });
                }
            } catch (cleanupError: any) {
                logger.error(`GitCrawler: Failed to clean up temporary directory ${tempLocalPath}: ${cleanupError.message}`);
            }
        }
    }

    private async ensureLocalRepo(repoUrl: string, branch: string | undefined, config: GitCrawlerConfig & { localPath: string }): Promise<void> {
        const repoExists = await fs.access(config.localPath).then(() => true).catch(() => false);
        if (repoExists && (await fs.stat(config.localPath)).isDirectory()) {
            try {
                const currentRemote = await this.git.cwd(config.localPath).remote(['get-url', 'origin']);
                if (currentRemote && currentRemote.trim() === repoUrl) {
                    logger.info(`GitCrawler: Local repo ${config.localPath} exists and matches URL, pulling latest changes.`);
                    await this.git.cwd(config.localPath).reset(['--hard']);
                    await this.git.cwd(config.localPath).fetch('origin', branch || 'main');
                    await this.git.cwd(config.localPath).checkout(branch || 'main');
                    await this.git.cwd(config.localPath).pull('origin', branch || 'main');
                } else {
                    logger.warn(`GitCrawler: Local path ${config.localPath} exists but is a different repo or not a git repo. Attempting to remove and clone.`);
                    // FIX: Added 'await' here
                    await fs.rm(config.localPath, { recursive: true, force: true });
                    await this.cloneRepo(repoUrl, branch, config.localPath, config.depth);
                }
            } catch (gitError: any) {
                logger.warn(`GitCrawler: Error checking existing repo at ${config.localPath}: ${gitError.message}. Attempting to remove and re-clone.`);
                // FIX: Added 'await' here
                await fs.rm(config.localPath, { recursive: true, force: true });
                await this.cloneRepo(repoUrl, branch, config.localPath, config.depth);
            }
        } else {
            logger.info(`GitCrawler: Local path ${config.localPath} does not exist or is not a directory, cloning repo.`);
            await fs.mkdir(config.localPath, { recursive: true });
            await this.cloneRepo(repoUrl, branch, config.localPath, config.depth);
        }
    }

    private async cloneRepo(repoUrl: string, branch: string | undefined, localPath: string, depth: number | undefined): Promise<void> {
        const cloneOptions: CloneOptions = {};
        if (branch !== undefined) {
            cloneOptions['--branch'] = branch;
        }
        if (depth !== undefined) {
            cloneOptions['--depth'] = depth;
        }
        await this.git.clone(repoUrl, localPath, cloneOptions);
    }

    private async readAllFilesFromLocalPath(basePath: string, repoUrl: string, fetchedAt: Date, branch: string | undefined): Promise<IngestionData[]> {
        const ingestionData: IngestionData[] = [];
        const files = await this.getFilesRecursive(basePath, basePath);
        const repoBranch = branch || 'main';

        for (const filePath of files) {
            const fullPath = path.join(basePath, filePath);
            try {
                const content = await fs.readFile(fullPath, 'utf8');
                ingestionData.push({
                    id: `${repoUrl}-${filePath}`,
                    content: content,
                    url: `${repoUrl}/blob/${repoBranch}/${filePath}`,
                    statusCode: 200,
                    fetchedAt: fetchedAt,
                    metadata: {
                        filePath: filePath,
                        changeType: 'full_scan',
                        repo: repoUrl,
                        branch: repoBranch
                    }
                });
            } catch (readError: any) {
                logger.warn(`GitCrawler: Could not read file ${fullPath} during full scan: ${readError.message}`);
            }
        }
        return ingestionData;
    }

    private async getFilesRecursive(dir: string, rootDir: string): Promise<string[]> {
        let files: string[] = [];
        const entries = await fs.readdir(dir, { withFileTypes: true });

        for (const entry of entries) {
            const fullPath = path.join(dir, entry.name);
            if (entry.name === '.git' || entry.name.startsWith('.')) {
                continue;
            }

            if (entry.isDirectory()) {
                files = files.concat(await this.getFilesRecursive(fullPath, rootDir));
            } else {
                files.push(path.relative(rootDir, fullPath));
            }
        }
        return files;
    }
}

const SourceType = "DS";
const Type = "git-crawler";
const CONFIG_FILE_NAME = "git-crawler";
const DEFAULT_CONFIG = {
    repoUrl: "",
    branch: "main",
    depth: 1,
};

export {
    DataSource,
    SourceType,
    Type,
    CONFIG_FILE_NAME,
    DEFAULT_CONFIG
};