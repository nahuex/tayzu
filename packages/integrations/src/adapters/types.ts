/** The one interface of every source (004 design D1). An adapter never touches the database. */

/** Where to read: the columns of `integration` that an adapter needs. */
export interface Installation {
  readonly externalId: string;
  readonly accountName: string;
}

/** An object of the source, with only the ids that a webhook gives. */
export type ObjectRef =
  | { readonly kind: 'repository'; readonly repository: number }
  /** `pullRequest` is its number in the repository. */
  | { readonly kind: 'pull-request'; readonly repository: number; readonly pullRequest: number }
  | { readonly kind: 'team'; readonly organization: number; readonly team: number };

/** What is kept of an event of a source, and never its text. */
export interface LiveEvent {
  /** The installation, as in `integration.external_id`. */
  readonly externalId: string;
  readonly type: string;
  readonly action: string | null;
  /** The ids that the event points at. */
  readonly object: unknown;
}

export type IntegrationState = 'active' | 'suspended' | 'needs_attention';

/** What an event asks for: to read one object again, a full sync, or another state. */
export type EventRequest =
  | { readonly read: ObjectRef }
  | { readonly sync: true }
  | { readonly state: IntegrationState; readonly sync: boolean }
  | 'ignored';

/** Objects as the source gives them: untrusted, and only for the mapping. */
export interface ObjectPage {
  readonly kind: string;
  readonly objects: unknown[];
}

export interface ReadOptions {
  readonly signal: AbortSignal;
}

export interface SourceDefaults {
  /** In the order to create them: the target of a relation comes first. */
  readonly blueprints: readonly Readonly<Record<string, unknown>>[];
  readonly mapping: Readonly<Record<string, unknown>>;
}

export interface SourceAdapter {
  readonly kind: string;
  readonly objectKinds: readonly string[];
  readonly defaults: SourceDefaults;
  /** What a stored event asks for. The row is untrusted: one that cannot be read is `ignored`. */
  readonly fromEvent: (event: LiveEvent) => EventRequest;
  /** Ends only when everything was read. Any failure rejects, so it never looks like the end. */
  readAll: (
    installation: Installation,
    kind: string,
    options: ReadOptions,
  ) => AsyncIterable<ObjectPage>;
  /** `gone` only when the source says that this object is not there. */
  readOne: (
    installation: Installation,
    ref: ObjectRef,
    options: ReadOptions,
  ) => Promise<ObjectPage | 'gone'>;
}

const MESSAGES = {
  source_unauthorized: 'The source refused the access',
  source_gone: 'The source does not have this object',
  source_rate_limited: 'The source keeps refusing by its rate limit',
  source_unavailable: 'The source did not answer',
  source_response_invalid: 'The answer of the source is not valid',
} as const;

export type SourceErrorCode = keyof typeof MESSAGES;

/** It takes only a code and has no `cause`, so nothing of the source can reach a log. */
export class SourceError extends Error {
  constructor(
    readonly code: SourceErrorCode,
    /** When the source answers again, in epoch milliseconds. Only it knows, so it can be absent. */
    readonly retryAt?: number,
  ) {
    super(MESSAGES[code]);
    this.name = 'SourceError';
  }
}
