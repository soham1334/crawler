    // src/functions/triggerIngestionManagerCronTasks.ts
    // This function is responsible for triggering all enabled cron tasks
    // managed by the GlobalIngestionLifecycleManager.

    import { GSContext, logger } from '@godspeedsystems/core';
    // Import from your SDK package
    import {globalIngestionManager} from './final-test'
    //import { testrun } from './test-run'; // Import the manager instance from test-run
    import test from 'node:test';
    // import {testrun2} from './gdrivetest-run'
    // import {testrun3} from './tests/teamstest-run'
    /**
     * Godspeed event handler for cron triggers.
     * This function is expected to be called by a Godspeed cron event source
     * (e.g., configured in events/cron_events.yaml).
     * It instructs the GlobalIngestionLifecycleManager to check and trigger
     * any scheduled cron tasks that are due.
     *
     * @param ctx The Godspeed context object.
     * @returns A GSStatus indicating the result of triggering cron tasks.
     */
    export default async function (ctx: GSContext) {
       logger.info("--- Received cron trigger. Initiating comprehensive manager method check. ---");
         logger.info("Attempting to trigger all enabled cron tasks via GlobalIngestionLifecycleManager.");
       
         try {
            // The manager itself now handles waiting for readiness internally
            const status = await globalIngestionManager.triggerAllEnabledCronTasks(ctx);

            const tasks = globalIngestionManager.listTasks();
            
            console.log("START DEBUG ---------TRGCRON------------")
            console.log(tasks)
            console.log("END DEBUG ---------TRGCRON------------")
            return status;
        } catch (error: any) {
            logger.error(`Error in triggerIngestionManagerCronTasks: ${error.message}`, { error });
            return { success: false, message: `Failed to trigger cron tasks: ${error.message}` };
        }
        // try {
        //     // The manager itself now handles waiting for readiness internally
        //     //const status = await testrun(ctx);
        //     //const status  = await testrun2(ctx);
        //     const status  = await testrun3(ctx);
            
        //     return status;
        // } catch (error: any) {
        //     logger.error(`Error in triggerIngestionManagerCronTasks: ${error.message}`, { error });
        //     return { success: false, message: `Failed to trigger cron tasks: ${error.message}` };
        // }
    }
    