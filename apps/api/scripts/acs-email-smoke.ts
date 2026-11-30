/**
 * Manual smoke check of the ACS email adapter against a real sandbox account (`048` design
 * D13, Q34). Never run in CI. It authenticates as the operator through `az login`, like
 * `recover-admin-mfa`. Usage (from the repository root):
 *
 *   ACS_ENDPOINT=https://... EMAIL_SENDER_ADDRESS=... SMOKE_RECIPIENT=you@example.com \
 *     pnpm --filter @tayzu/api exec tsx scripts/acs-email-smoke.ts
 *
 * Sends the fixed admin-accepted notice (no link) to SMOKE_RECIPIENT and prints only "ok" or
 * "failed". The retired connection string is refused when set, as every script refuses it.
 */
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { AzureCliCredential } from '@azure/identity';
import { createAzureCommunicationEmailSender, parseAzureEmailConfig } from '@tayzu/auth';

import { FixedMessageError } from './script-config.js';

type Env = Readonly<Record<string, string | undefined>>;

export interface AcsEmailSmokeOptions {
  /** Defaults to `process.env`. */
  readonly env?: Env;
}

function isSet(value: string | undefined): value is string {
  return value !== undefined && value.trim() !== '';
}

/** The entry point. A refused configuration rejects; a send failure prints `failed`. */
export async function main(options: AcsEmailSmokeOptions = {}): Promise<void> {
  const env = options.env ?? process.env;
  if (isSet(env['ACS_CONNECTION_STRING'])) {
    throw new FixedMessageError(
      'ACS_CONNECTION_STRING is retired: set ACS_ENDPOINT and sign in with az login.',
    );
  }
  const recipient = env['SMOKE_RECIPIENT'];
  if (!isSet(recipient)) {
    throw new FixedMessageError('SMOKE_RECIPIENT is required.');
  }
  let config;
  try {
    config = parseAzureEmailConfig(env);
  } catch (error) {
    // The adapter's configuration errors name only the variable.
    throw new FixedMessageError(
      error instanceof Error ? error.message : 'The configuration is malformed.',
    );
  }

  const sender = createAzureCommunicationEmailSender({
    endpoint: config.endpoint,
    senderAddress: config.senderAddress,
    credential: new AzureCliCredential(),
  });
  try {
    await sender.send(recipient, { kind: 'AdminAcceptedNotice' });
    console.log('ok');
  } catch {
    // Only a fixed word: a provider error can quote the recipient.
    console.error('failed');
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
      `acs-email-smoke failed: ${error instanceof FixedMessageError ? error.message : 'the configuration was refused.'}\n`,
    );
    process.exitCode = 1;
  });
}
