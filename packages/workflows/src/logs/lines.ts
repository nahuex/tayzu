/** The lines and the links of a step (007 design D4). */
import { z } from 'zod';

export const LOG_LEVELS = ['DEBUG', 'INFO', 'WARN', 'ERROR'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export const MAX_LINKS = 3;
const MAX_LINK_LENGTH = 2_048;
const MAX_LINES = 100;
const MAX_MESSAGE_LENGTH = 4_096;

export interface LogLine {
  readonly level: LogLevel;
  readonly message: string;
}

/** What one row has. */
export interface LogContent {
  /** `tayzu` for the lines that the step writes. */
  readonly source: 'receiver' | 'tayzu';
  readonly lines: readonly LogLine[];
  readonly links?: readonly string[];
}

/** Only `https`, and nobody's user or password. */
export function isLink(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > MAX_LINK_LENGTH) return false;
  // The browser takes away some of these characters, and others hide or turn round what is there.
  if (/[\s\p{Cc}\p{Cf}]/u.test(value) || !URL.canParse(value)) return false;
  const { protocol, username, password } = new URL(value);
  return protocol === 'https:' && username === '' && password === '';
}

export const linksSchema = z.array(z.string().refine(isLink)).max(MAX_LINKS);

export const logsSchema = z
  .strictObject({
    logs: z
      .array(
        z.strictObject({
          level: z.enum(LOG_LEVELS).default('INFO'),
          message: z.string().max(MAX_MESSAGE_LENGTH),
        }),
      )
      .max(MAX_LINES)
      .default([]),
    links: linksSchema.default([]),
  })
  .refine(({ logs, links }) => logs.length + links.length > 0);

export type ReceivedLogs = z.infer<typeof logsSchema>;
