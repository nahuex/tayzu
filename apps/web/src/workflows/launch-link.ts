/**
 * A link that fills in a form (010 design D7): `#trigger=…&inputs=<JSON>`. A browser never sends
 * what is after the `#`, so the values are in no access log. Nothing here launches anything.
 */
import { parseUntrustedJson } from '../lib/untrusted.js';

/** Of the JSON, in UTF-8. */
const MAX_BYTES = 4096;
/** Each byte is at most `%XX`, and there is room for the name of the trigger. */
const MAX_HASH_LENGTH = 3 * MAX_BYTES + 512;

export type LaunchLink =
  | {
      readonly state: 'read';
      readonly trigger: string;
      readonly inputs: Readonly<Record<string, unknown>>;
    }
  | { readonly state: 'invalid' | 'tooLong' };

const bytesOf = (text: string): number => new TextEncoder().encode(text).length;

/** `undefined` when `hash` is not a link of these. */
export function readLaunchLink(hash: string): LaunchLink | undefined {
  const text = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!text.startsWith('trigger=')) return undefined;
  if (text.length > MAX_HASH_LENGTH) return { state: 'tooLong' };
  const params = new URLSearchParams(text);
  const trigger = params.get('trigger') ?? '';
  const json = params.get('inputs') ?? '{}';
  if (bytesOf(json) > MAX_BYTES) return { state: 'tooLong' };
  const parsed = parseUntrustedJson(json, { maxLength: MAX_BYTES });
  if (!parsed.ok) return { state: 'invalid' };
  const { value } = parsed;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { state: 'invalid' };
  }
  return { state: 'read', trigger, inputs: value as Readonly<Record<string, unknown>> };
}

/** What goes after the `#`, or `undefined` when the values are too long for a link. */
export function launchHash(
  trigger: string,
  inputs: Readonly<Record<string, unknown>>,
): string | undefined {
  const json = JSON.stringify(inputs);
  if (bytesOf(json) > MAX_BYTES) return undefined;
  return `trigger=${encodeURIComponent(trigger)}&inputs=${encodeURIComponent(json)}`;
}
