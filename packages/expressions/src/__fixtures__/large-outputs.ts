/** A process that evaluates large results, and prints the most memory that it took, in MiB. */
import { createJqRunner } from '../index.js';

const MEBIBYTE = 1024 * 1024;

const runner = createJqRunner();
const outputs = await runner.evaluate({
  // As JSON in JSON, each quotation mark takes four bytes. A string of them is fast to build.
  program: String.raw`"\"" * .`,
  objects: Array.from({ length: 50 }, () => 520_000),
  // This measures memory, not speed: the machines of the CI take four times longer.
  timeoutMs: 40_000,
  maxObjectBytes: 2 * MEBIBYTE,
  maxTotalBytes: 8 * MEBIBYTE,
});
await runner.close();
const given = outputs.filter(({ type }) => type === 'output').length;
// `maxRSS` is in KiB.
const peak = Math.round(process.resourceUsage().maxRSS / 1024);
process.stdout.write(JSON.stringify({ given, tooLarge: outputs.length - given, peak }));
