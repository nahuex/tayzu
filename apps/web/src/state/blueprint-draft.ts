/**
 * What somebody had written in a blueprint when they left for Visma Connect (061 design D6): in
 * `sessionStorage`, for that trip only. It is deleted when it is shown and when the session ends.
 * Storage that throws never breaks the page: then nothing is kept.
 */
export const BLUEPRINT_DRAFT_KEY = 'tayzu.blueprintDraft';

const MAX_BYTES = 256 * 1024;
const MAX_AGE_MS = 15 * 60_000;

interface Owner {
  readonly organization: string;
  readonly person: string;
  readonly blueprint: string;
}

interface Written {
  /** The one that it was based on. */
  readonly version: number;
  readonly text: string;
}

/** False when it was not kept. */
export function keepBlueprintDraft(draft: Owner & Written): boolean {
  const { organization, person, blueprint, version, text } = draft;
  const kept = JSON.stringify({ organization, person, blueprint, version, at: Date.now(), text });
  if (new TextEncoder().encode(kept).length > MAX_BYTES) return false;
  try {
    window.sessionStorage.setItem(BLUEPRINT_DRAFT_KEY, kept);
    return true;
  } catch {
    return false;
  }
}

export function clearBlueprintDraft(): void {
  try {
    window.sessionStorage.removeItem(BLUEPRINT_DRAFT_KEY);
  } catch {
    // Storage is disabled: there is nothing in it.
  }
}

function read(): Partial<Record<string, unknown>> {
  try {
    const kept: unknown = JSON.parse(window.sessionStorage.getItem(BLUEPRINT_DRAFT_KEY) ?? 'null');
    return typeof kept === 'object' && kept !== null ? kept : {};
  } catch {
    return {};
  }
}

/** Nothing of somebody else, of another blueprint or too old. */
export function readBlueprintDraft(owner: Owner): Written | undefined {
  const { organization, person, blueprint, version, at, text } = read();
  const isOwn =
    organization === owner.organization && person === owner.person && blueprint === owner.blueprint;
  const age = typeof at === 'number' ? Date.now() - at : -1;
  if (!isOwn || age < 0 || age > MAX_AGE_MS) return undefined;
  return typeof version === 'number' && typeof text === 'string' ? { version, text } : undefined;
}
