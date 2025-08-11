// C:\Users\SOHAM\Desktop\test-crawler\unittest-crawler\test\http-crawler.test.ts

// First define the mocks at the top level
const mockGet = jest.fn();
const mockCreate = jest.fn(() => ({
  get: mockGet,
}));

// Then mock the modules
jest.mock('axios', () => ({
  create: mockCreate,
  get: mockGet,
}));

jest.mock('cheerio', () => {
  const actualCheerio = jest.requireActual('cheerio');
  return {
    ...actualCheerio,
    load: jest.fn((html: string) => actualCheerio.load(html)),
  };
});

// Mock the core module more safely
jest.mock('@godspeedsystems/core', () => {
  const originalModule = jest.requireActual('@godspeedsystems/core');
  return {
    ...originalModule,
    logger: {
      info: jest.fn(),
      error: jest.fn(),
      debug: jest.fn(),
      child: jest.fn(() => ({
        info: jest.fn(),
        error: jest.fn(),
        debug: jest.fn(),
      })),
    },
    GSStatus: originalModule.GSStatus,
  };
});

import { DataSource, HttpCrawlerConfig } from '../src/datasources/types/http-crawler';
import { GSContext } from "@godspeedsystems/core";
import { IngestionData } from '../src/functions/ingestion/interfaces';

describe('HttpCrawler', () => {
  const mockHtmlResponse = (htmlContent: string) => ({
    data: htmlContent,
    status: 200,
    headers: { 'content-type': 'text/html' },
  });

  const mockContext = {} as GSContext;

  const mockPayload = (config: HttpCrawlerConfig) => ({
    taskDefinition: {
      source: { config },
    },
  });

  beforeEach(() => {
    jest.clearAllMocks();
    mockGet.mockImplementation((url) => {
      if (url.includes('non-existent')) {
        return Promise.reject({
          message: 'Request failed with status code 404',
          response: { status: 404 }
        });
      }
      return Promise.resolve(mockHtmlResponse(`<html><body>Content for ${url}</body></html>`));
    });
  });

  it('should successfully crawl a single URL and return ingestion data', async () => {
    const startUrl = 'https://example.com';
    const htmlContent = '<html><body><h1>Hello, World!</h1></body></html>';
    const config: HttpCrawlerConfig = { startUrl };
    
    // Correct way to mock a single response
    mockGet.mockImplementationOnce(() => Promise.resolve(mockHtmlResponse(htmlContent)));
    
    const crawler = new DataSource({ config });
    const result = await crawler.execute(mockContext, mockPayload(config));
    
    expect(result.success).toBe(true);
    expect(result.data.crawledCount).toBe(1);
    expect(result.data.data).toHaveLength(1);
    expect(result.data.data[0].url).toBe(startUrl);
    expect(result.data.data[0].content).toBe(htmlContent);
    expect(result.data.data[0].statusCode).toBe(200);
    expect(mockGet).toHaveBeenCalledWith(startUrl);
  });
  
  it('should perform recursive crawling and follow links up to the specified depth', async () => {
    const startUrl = 'https://example.com';
    const firstLink = 'https://example.com/page1';
    const secondLink = 'https://example.com/page2';
    
    // Set up mock responses in sequence
    mockGet.mockImplementationOnce(() => 
      Promise.resolve(mockHtmlResponse(`<html><body><a href="${firstLink}">Link 1</a></body></html>`)))
      .mockImplementationOnce(() => 
        Promise.resolve(mockHtmlResponse(`<html><body><a href="${secondLink}">Link 2</a></body></html>`)))
      .mockImplementationOnce(() => 
        Promise.resolve(mockHtmlResponse('<html><body>Content of page 2</body></html>')));

    const config: HttpCrawlerConfig = { 
      startUrl, 
      recursiveCrawling: true, 
      maxDepth: 2 
    };
    
    const crawler = new DataSource({ config });
    const result = await crawler.execute(mockContext, mockPayload(config));

    expect(result.success).toBe(true);
    expect(result.data.crawledCount).toBe(3);
    expect(result.data.data.map((item: IngestionData) => item.url))
      .toEqual(expect.arrayContaining([startUrl, firstLink, secondLink]));
    expect(mockGet).toHaveBeenCalledTimes(3);
    expect(mockGet).toHaveBeenCalledWith(startUrl);
    expect(mockGet).toHaveBeenCalledWith(firstLink);
    expect(mockGet).toHaveBeenCalledWith(secondLink);
  });

  it('should handle a failed HTTP request gracefully', async () => {
    const startUrl = 'https://example.com/non-existent';
    const config: HttpCrawlerConfig = { startUrl };
    
    const crawler = new DataSource({ config });
    const result = await crawler.execute(mockContext, mockPayload(config));

    expect(result.success).toBe(true); 
    expect(result.data.crawledCount).toBe(1);
    expect(result.data.data[0].url).toBe(startUrl);
    expect(result.data.data[0].statusCode).toBe(404);
    expect(result.data.data[0].content).toContain('Error fetching: Request failed with status code 404');
    expect(mockGet).toHaveBeenCalledWith(startUrl);
  });

  describe('URL validation and filtering', () => {
    const baseUrl = 'https://main.com';
    const config: HttpCrawlerConfig = {
      startUrl: baseUrl,
      recursiveCrawling: true,
      maxDepth: 1, 
      allowedDomains: ['main.com', 'sub.main.com'],
      excludePaths: ['/private'],
      includePaths: ['/public']
    };

    let crawler: DataSource;

    beforeEach(() => {
      crawler = new DataSource({ config });
      mockGet.mockImplementation((url) => {
        if (url === baseUrl) {
          return Promise.resolve(mockHtmlResponse(
            `<html><body>
              <a href="https://main.com/public/page1"></a>
              <a href="https://sub.main.com/public/page2"></a>
              <a href="https://external.com/public/page1"></a>
              <a href="https://main.com/private/data"></a>
              <a href="https://main.com/public/about"></a>
              <a href="https://main.com/something-else"></a>
            </body></html>`
          ));
        }
        return Promise.resolve(mockHtmlResponse(`<html><body>Content for ${url}</body></html>`));
      });
    });

    it('should allow URLs from allowed domains', async () => {
      await crawler.execute(mockContext, mockPayload(config));
      expect(mockGet).toHaveBeenCalledWith('https://main.com/public/page1');
      expect(mockGet).toHaveBeenCalledWith('https://sub.main.com/public/page2');
    });

    it('should disallow URLs from non-allowed domains', async () => {
      await crawler.execute(mockContext, mockPayload(config));
      expect(mockGet).not.toHaveBeenCalledWith('https://external.com/public/page1');
    });

    it('should exclude paths that match the excludePaths config', async () => {
      await crawler.execute(mockContext, mockPayload(config));
      expect(mockGet).not.toHaveBeenCalledWith('https://main.com/private/data');
    });

    it('should include paths that match the includePaths config', async () => {
      await crawler.execute(mockContext, mockPayload(config));
      expect(mockGet).toHaveBeenCalledWith('https://main.com/public/about');
    });

    it('should disallow paths that do not match the includePaths config', async () => {
      await crawler.execute(mockContext, mockPayload(config));
      expect(mockGet).not.toHaveBeenCalledWith('https://main.com/something-else');
    });
  });
});