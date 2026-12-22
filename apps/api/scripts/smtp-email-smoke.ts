/**
 * Manual smoke check of the SMTP email adapter against a real relay account (`050` design D3).
 * Never run in CI. Usage (from the repository root):
 *
 *   SMTP_HOST=... SMTP_PORT=587 SMTP_USERNAME=... SMTP_PASSWORD=... \
 *     EMAIL_SENDER_ADDRESS=... SMOKE_RECIPIENT=you@example.com \
 *     pnpm --filter @tayzu/api exec tsx scripts/smtp-email-smoke.ts
 *
 * Sends the fixed admin-accepted notice (no link) to SMOKE_RECIPIENT and prints only "ok" or
 * "failed: <failure class>" (D5's closed classes, never relay text). The retired ACS variables
 * are refused when set.
 */
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { createSmtpEmailSender, EmailProviderError, parseSmtpEmailConfig } from '@tayzu/auth';

import { FixedMessageError } from './script-config.js';

type Env = Readonly<Record<string, string | undefined>>;

export interface SmtpEmailSmokeOptions {
  /** Defaults to `process.env`. */
  readonly env?: Env;
}

const RETIRED_VARIABLES = ['ACS_CONNECTION_STRING', 'ACS_ENDPOINT'] as const;

function isSet(value: string | undefined): value is string {
  return value !== undefined && value.trim() !== '';
}

/** The entry point. A refused configuration rejects; a send failure prints its class. */
export async function main(options: SmtpEmailSmokeOptions = {}): Promise<void> {
  const env = options.env ?? process.env;
  for (const name of RETIRED_VARIABLES) {
    if (isSet(env[name])) {
      throw new FixedMessageError(`${name} is retired: set the SMTP_* variables instead.`);
    }
  }
  const recipient = env['SMOKE_RECIPIENT'];
  if (!isSet(recipient)) {
    throw new FixedMessageError('SMOKE_RECIPIENT is required.');
  }
  let config;
  try {
    config = parseSmtpEmailConfig(env);
  } catch (error) {
    // The adapter's configuration errors name only the variable.
    throw new FixedMessageError(
      error instanceof Error ? error.message : 'The configuration is malformed.',
    );
  }

  const sender = createSmtpEmailSender(config);
  try {
    await sender.send(recipient, { kind: 'AdminAcceptedNotice' });
    console.log('ok');
  } catch (error) {
    // Only the closed class: a relay reply can quote the recipient.
    const failureClass = error instanceof EmailProviderError ? error.failureClass : 'other';
    console.error(`failed: ${failureClass}`);
    process.exitCode = 1;
  }
}

function isEntryPoint(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  main().catch((error: unknown) => {
    process.stderr.write(
      `smtp-email-smoke failed: ${error instanceof FixedMessageError ? error.message : 'the configuration was refused.'}\n`,
    );
    process.exitCode = 1;
  });
}
