/**
 * The entry point of the worker of the workflows with another time to stop, in a process of its own
 * (006 task 10.1). `start` takes it in a second argument: `start(env, { stopMs })`.
 */
import { start } from '../workflows-worker.js';

await start(process.env, { stopMs: 300 });
