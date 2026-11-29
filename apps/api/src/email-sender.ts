/**
 * Chooses the `EmailSender` the configuration wires (`043` design D5, Q67, Q96):
 * the recording fake under test when no provider is set, the non-sending sender
 * for `none`, and the Azure Communication Services adapter for `acs`.
 */
import {
  createAllowlistEmailSender,
  createAzureCommunicationEmailSender,
  createNonSendingEmailSender,
  createRecordingEmailSender,
  parseAzureEmailConfig,
  type AcsCredential,
  type EmailSender,
} from '@tayzu/auth';

import type { Config } from './config.js';

/** The fields the sender reads, so a script needs no full `Config` (044 task 11.2). */
export type EmailSenderConfig = Pick<
  Config,
  'emailProvider' | 'acsEndpoint' | 'emailSenderAddress' | 'emailRecipientDomainAllowlist'
>;

export interface EmailSenderOptions {
  /** The token credential of the `acs` provider (048 D13); the host builds it, never `@tayzu/auth`. */
  readonly credential?: AcsCredential;
}

/** Raised when `acs` is selected and no credential was given. Fixed message. */
class MissingEmailCredentialError extends Error {
  constructor() {
    super('The acs email provider requires a token credential.');
    this.name = 'MissingEmailCredentialError';
  }
}

export function createEmailSender(
  config: EmailSenderConfig,
  options: EmailSenderOptions = {},
): EmailSender {
  const sender = selectEmailSender(config, options);
  // The allowlist wraps the provider's sender whenever it is set, in any environment (Q99, Q138).
  return config.emailRecipientDomainAllowlist.length > 0
    ? createAllowlistEmailSender(sender, config.emailRecipientDomainAllowlist)
    : sender;
}

function selectEmailSender(config: EmailSenderConfig, options: EmailSenderOptions): EmailSender {
  switch (config.emailProvider) {
    case undefined:
      return createRecordingEmailSender();
    case 'none':
      return createNonSendingEmailSender();
    case 'acs': {
      const azure = parseAzureEmailConfig({
        ACS_ENDPOINT: config.acsEndpoint,
        EMAIL_SENDER_ADDRESS: config.emailSenderAddress,
      });
      // Fail closed: without an injected credential there is no way to reach the provider.
      if (options.credential === undefined) throw new MissingEmailCredentialError();
      return createAzureCommunicationEmailSender({ ...azure, credential: options.credential });
    }
  }
}
