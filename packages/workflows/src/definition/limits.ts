/** The limits of a workflow (006 design D2). */
export const WORKFLOW_LIMITS = {
  bytes: 256 * 1024,
  nodes: 50,
  connections: 100,
  triggers: 10,
  /** Of the whole workflow. */
  expressions: 300,
  /** Of one trigger. */
  inputs: 30,
  expressionLength: 4096,
  titleLength: 120,
  nodeIdentifierLength: 64,
} as const;
