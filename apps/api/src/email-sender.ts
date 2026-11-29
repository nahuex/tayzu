/**
 * Chooses the `EmailSender` the configuration wires (`043` design D5, Q67, Q96):
 * the recording fake under test when no provider is set, the non-sending sender
 * for `none`, and the Azure Communication Services adapter for `acs`.
 */
import { ManagedIdentityCredential } from '@azure/identity';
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
  | 'emailProvider'
  | 'acsEndpoint'
  | 'emailSenderAddress'
  | 'emailRecipientDomainAllowlist'
  | 'azureClientId'
>;

export interface EmailSenderOptions {
  /** The token credential of the `acs` provider (048 D13); the host builds it, never `@tayzu/auth`. */
  readonly credential?: AcsCredential;
}

/**
 * The API's own identity (048 D13): the user-assigned identity named by `AZURE_CLIENT_ID`, else
 * the system-assigned one. Construction is lazy, so no token is requested until the first send.
 */
function managedIdentityCredential(config: EmailSenderConfig): AcsCredential {
  return config.azureClientId === undefined
    ? new ManagedIdentityCredential()
    : new ManagedIdentityCredential({ clientId: config.azureClientId });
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
      // An injected credential (the operator CLI, tests) wins; otherwise the managed identity.
      const credential = options.credential ?? managedIdentityCredential(config);
      return createAzureCommunicationEmailSender({ ...azure, credential });
    }
  }
}
