// C:\Users\SOHAM\Desktop\Crawler-sdk\crawler\src\functions\triggerIngestionManagerWebhookTasks.ts

import { GSContext, GSStatus, logger } from "@godspeedsystems/core";
import { processWebhookRequest } from "./webhooks/processWebhookRequest";
// import { testrun } from "./test-run";
// import {testrun2} from './gdrivetest-run'
import {globalIngestionManager} from './final-test'
export default async function (ctx: GSContext): Promise<GSStatus> {
    logger.info("------------Received webhook event.-----------------------");

    const webhookPayload = (ctx.inputs as any).data.body; 
    const requestHeaders = (ctx.inputs as any).data.headers; 
    const eventTypePath = (ctx.inputs as any).type; 

    const secretMap: Record<string, string> = {
        "/webhook/github/": "github-webhook-1234",   // TODO: Replace with process.env.GITHUB_SECRET
        "/webhook/gdrive/": "gdrive-webhook-1234"    // TODO: Replace with process.env.GDRIVE_SECRET
    };

    // const secretOrToken = secretMap[eventTypePath];
    // if (!secretOrToken) {
    //     return new GSStatus(false, 400, `Unsupported webhook endpoint: ${eventTypePath}`);
    // }

    try {
         logger.debug("START DEBUG-----webhookPayload from trgwebhook-----------------")
         logger.debug("requestHeaders:",requestHeaders)
         logger.debug("webhookPayload:",webhookPayload)
         logger.debug("END DEBUG-------------------------------------------------------")
        const result = globalIngestionManager.triggerWebhookTask(ctx, eventTypePath, webhookPayload,requestHeaders);

        if (!result) {
            logger.warn(`Failed to process webhook: ${result || result}`, { result });
            return new GSStatus(false, 400, `Webhook validation failed: ${result}`);
        }

        
        
        // if(eventTypePath == '/webhook/github/'){
        //     await testrun(ctx, payload);
        // }else{ .m
        //     await testrun2(ctx,payload)
        // }
         logger.warn("delete initiated.....")
       function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function deleteWithDelay() {
  await sleep(200000); // wait for 30 seconds
  const response = await globalIngestionManager.deleteTask('my-google-drive-crawl-task');
  console.log("Delete response:", response);
}

 deleteWithDelay();


        
        return new GSStatus(true, 200, "Webhook event processed and ingestion triggered.", result);
       // return new GSStatus(true, 200, "Webhook event processed and ingestion triggered.")
     

    } catch (error: any) {
        logger.error(`Error while processing webhook: ${error.message}`, { error });
        return new GSStatus(false, 500, `Internal server error: ${error.message}`);
    }
}
