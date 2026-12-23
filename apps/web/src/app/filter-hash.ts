/**
 * The filter of the catalog table in the link, after the `#` (005 design D7 and Q10):
 * `#filter=<JSON>`. The browser never sends that part, so what a filter holds, which can be
 * an email, is in no access log. `#filter=` with nothing says "no filter", over a view that
 * has one.
 *
 * Only JSON is read here: whether an object is a filter is for the filter language to say.
 */
import type { Filter } from '@tayzu/catalog/filter';

import { parseUntrustedJson } from '../lib/untrusted.js';

/** What a link says about the filter. A filter that cannot be read is not the same as none. */
export type LinkFilter =
  | { readonly state: 'absent' }
  | { readonly state: 'none' }
  | { readonly state: 'filter'; readonly filter: unknown }
  | { readonly state: 'invalid' };

const PREFIX = 'filter=';

/** Of the JSON, in UTF-16 code units. */
const MAX_LENGTH = 2000;

/** One code unit is at most three bytes of UTF-8, each written as `%XX`. */
const MAX_ENCODED_LENGTH = 9 * MAX_LENGTH;

/** The filter of `hash` as it is written, without the `#`, or `''` when it has none. */
export function writtenFilter(hash: string): string {
  const text = hash.startsWith('#') ? hash.slice(1) : hash;
  return text.startsWith(PREFIX) ? text : '';
}

export function readFilterHash(hash: string): LinkFilter {
  const written = writtenFilter(hash);
  if (written === '') return { state: 'absent' };
  const encoded = written.slice(PREFIX.length);
  if (encoded === '') return { state: 'none' };
  if (encoded.length > MAX_ENCODED_LENGTH) return { state: 'invalid' };

  let json: string;
  try {
    json = decodeURIComponent(encoded);
  } catch {
    return { state: 'invalid' };
  }
  const parsed = parseUntrustedJson(json, { maxLength: MAX_LENGTH });
  return parsed.ok &&
    typeof parsed.value === 'object' &&
    parsed.value !== null &&
    !Array.isArray(parsed.value)
    ? { state: 'filter', filter: parsed.value }
    : { state: 'invalid' };
}

/** What goes after the `#` for `filter`, or `undefined` when it is too long for a link. */
export function filterHash(filter: Filter | undefined): string | undefined {
  if (filter === undefined) return PREFIX;
  const json = JSON.stringify(filter);
  return json.length > MAX_LENGTH ? undefined : `${PREFIX}${encodeURIComponent(json)}`;
}

/**
 * What the sign-in and gate pages keep of `hash` for `returnTo`, a safe return path: the
 * filter of a catalog table as it is written, else `''`. A filter that cannot be read is
 * kept too, because without it the table would show every entity.
 */
export function returnFilter(returnTo: string, hash: string): string {
  return /^\/catalog\/[^/?]+(\?|$)/.test(returnTo) ? writtenFilter(hash) : '';
}
