/**
 * The stack of a thrown value without its message, for the
 * `exception.stacktrace` attribute. Like `./semconv.ts`, it has no imports, so
 * a library that depends on the OTel API only can use it.
 */

/** The start of a V8 stack, before the message: `Error`, or `TypeError [ERR_CODE]` in Node. */
const HEADER = /^[^\s:]+(?: \[[^\s\]]+\])?/;

/**
 * Returns only the call-site lines of `error.stack`. The message can hold SQL
 * bind values, and one of its lines can look exactly like a call site, so it is
 * cut off by its position and never by the shape of its lines. When the current
 * message is not right after the header (it was changed after the stack was
 * made), nothing tells the two apart and the result is empty. The header is not
 * compared with `error.name`, which is often set after the stack is made.
 */
export function stacktraceWithoutMessage(error: unknown): string {
  if (!(error instanceof Error)) return '';
  const { stack, message } = error as { stack?: unknown; message: unknown };
  if (typeof stack !== 'string' || typeof message !== 'string') return '';

  const header = HEADER.exec(stack)?.[0];
  if (header === undefined) return '';
  const beforeFrames = message === '' ? `${header}\n` : `${header}: ${message}\n`;
  if (!stack.startsWith(beforeFrames)) return '';

  return stack
    .slice(beforeFrames.length)
    .split('\n')
    .filter((line) => line.trim().startsWith('at '))
    .join('\n');
}
