/**
 * Safe copies of untrusted JSON for the CI scripts in this directory
 * (`dast-openapi.ts`, `image-scan-findings.ts`): every plain object is rebuilt
 * with a null prototype, and `__proto__`, `constructor` and `prototype` are
 * rejected as a key at every depth.
 */

const UNSAFE_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Rebuilds parsed JSON as null-prototype objects; `onUnsafeKey` throws the
 * caller's fixed error when an unsafe key is found.
 */
export function safeCopy(value: unknown, onUnsafeKey: () => never): unknown {
  if (Array.isArray(value)) return value.map((item: unknown) => safeCopy(item, onUnsafeKey));
  if (!isRecord(value)) return value;
  const result = Object.create(null) as Record<string, unknown>;
  for (const key of Object.keys(value)) {
    if (UNSAFE_KEYS.has(key)) onUnsafeKey();
    result[key] = safeCopy(value[key], onUnsafeKey);
  }
  return result;
}
