/** Checks of the parts of an answer that the code itself uses. The rest goes to the mapping as it is. */
import { SourceError } from '../types.js';

export type JsonObject = Record<string, unknown>;

export const invalidAnswer = (): SourceError => new SourceError('source_response_invalid');

export function readObject(value: unknown): JsonObject {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw invalidAnswer();
  return value as JsonObject;
}

/** An object of GitHub: all of them have a numeric `id`. */
export function readIdentified(value: unknown): JsonObject & { id: number } {
  const object = readObject(value);
  if (!Number.isSafeInteger(object['id'])) throw invalidAnswer();
  return object as JsonObject & { id: number };
}

export function readText(value: unknown): string {
  if (typeof value !== 'string' || value === '') throw invalidAnswer();
  return value;
}

/** Epoch milliseconds. */
export function readTime(value: unknown): number {
  const time = Date.parse(readText(value));
  if (Number.isNaN(time)) throw invalidAnswer();
  return time;
}
