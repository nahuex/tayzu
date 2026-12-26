/**
 * Task 9.1 of 004-integrations-sdk-core: an idle evaluator lets the process end (design D4). Only a
 * process of its own can show it, because the one of the tests ends by force.
 */
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { expect, it } from 'vitest';

const PROCESS = fileURLToPath(new URL('./__fixtures__/idle-evaluator.ts', import.meta.url));
/** Far more than it takes, and less than the time of the test. */
const TIMEOUT_MS = 30_000;

it('an evaluator with nothing to do lets the process end', async () => {
  // It rejects when the process fails, or has to be ended past its time.
  const { stdout } = await promisify(execFile)(process.execPath, ['--import', 'tsx', PROCESS], {
    timeout: TIMEOUT_MS,
    killSignal: 'SIGKILL',
  });

  expect(stdout).toBe('api');
}, 40_000);
