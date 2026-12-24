/** The limits of a mapping and of its evaluation (004 design D3, D4). */
export interface MappingLimits {
  /** The whole mapping, as JSON. */
  readonly bytes: number;
  readonly resources: number;
  readonly expressionsPerResource: number;
  readonly expressions: number;
  readonly expressionLength: number;
  /** The result of one object of the source, with all its entities. */
  readonly objectOutputBytes: number;
  /** Those of a page together: the worker keeps them all in memory. */
  readonly pageOutputBytes: number;
  readonly pageTimeoutMs: number;
  readonly compileTimeoutMs: number;
  /** How long a check waits for the ones before it. */
  readonly compileQueueMs: number;
}

export const MAPPING_LIMITS: MappingLimits = {
  bytes: 128 * 1024,
  resources: 20,
  expressionsPerResource: 50,
  expressions: 300,
  expressionLength: 4096,
  objectOutputBytes: 1024 * 1024,
  pageOutputBytes: 8 * 1024 * 1024,
  pageTimeoutMs: 5000,
  compileTimeoutMs: 2000,
  compileQueueMs: 5000,
};
