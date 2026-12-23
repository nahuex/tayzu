/**
 * The entry point of the integrations worker with another time to stop, in a process of its own (004
 * task 9.1). `start` takes it in a second argument: `start(env, { stopMs })`.
 */
import { start } from '../integrations-worker.js';

await start(process.env, { stopMs: 300 });
