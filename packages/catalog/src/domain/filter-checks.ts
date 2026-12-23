/**
 * Checks shared by the filter modules. Messages are fixed texts: they never
 * hold a value or an unknown name (005 design D1).
 */
import { CatalogError } from './errors.js';
import type { CatalogLimits } from './limits.js';

export type UnknownRecord = Record<string, unknown>;

export function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** `record[key]`, never an inherited member such as `toString`. */
export function ownValue<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

export function invalid(path: string, message: string): never {
  throw new CatalogError('CATALOG_VALIDATION_FAILED', 'Filter is invalid', {
    issues: [{ path, message }],
  });
}

export function exceeded(limit: keyof CatalogLimits['filter']): never {
  throw new CatalogError('CATALOG_LIMIT_EXCEEDED', 'Filter exceeds a limit', {
    details: { limit: `filter.${limit}` },
  });
}

/** Reports the object, not the key, because an unknown key is caller text. */
export function allowKeys(record: UnknownRecord, keys: readonly string[], path: string): void {
  if (Object.keys(record).some((key) => !keys.includes(key))) {
    invalid(path, 'Unknown key, or keys that do not go together');
  }
}
