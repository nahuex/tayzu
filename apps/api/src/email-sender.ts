/**
 * Chooses the `EmailSender` the configuration wires (`043` design D5, Q67, Q96; `050` D3):
 * the recording fake under test when no provider is set, the non-sending sender
 * for `none`, and the SMTP relay adapter for `smtp`.
 */
import {
  createAllowlistEmailSender,
  createNonSendingEmailSender,
  createRecordingEmailSender,
  createSmtpEmailSender,
  parseSmtpEmailConfig,
  type EmailSender,
  type SmtpEmailConfig,
} from '@tayzu/auth';

import type { Config } from './config.js';

/** The fields the sender reads, so a script needs no full `Config` (044 task 11.2). */
export type EmailSenderConfig = Pick<
  Config,
  | 'emailProvider'
  | 'smtpHost'
  | 'smtpPort'
  | 'smtpUsername'
  | 'smtpPassword'
  | 'emailSenderAddress'
  | 'emailRecipientDomainAllowlist'
>;

/** Maps a parsed relay configuration onto the sender's fields (the scripts' path, 050 D3). */
export function relaySenderFields(
  relay: SmtpEmailConfig,
): Pick<
  EmailSenderConfig,
  'smtpHost' | 'smtpPort' | 'smtpUsername' | 'smtpPassword' | 'emailSenderAddress'
> {
  return {
    smtpHost: relay.host,
    smtpPort: relay.port,
    smtpUsername: relay.username,
    smtpPassword: relay.password,
    emailSenderAddress: relay.senderAddress,
  };
}

export function createEmailSender(config: EmailSenderConfig): EmailSender {
  const sender = selectEmailSender(config);
  // The allowlist wraps the provider's sender whenever it is set, in any environment (Q99, Q138).
  return config.emailRecipientDomainAllowlist.length > 0
    ? createAllowlistEmailSender(sender, config.emailRecipientDomainAllowlist)
    : sender;
}

function selectEmailSender(config: EmailSenderConfig): EmailSender {
  switch (config.emailProvider) {
    case undefined:
      return createRecordingEmailSender();
    case 'none':
      return createNonSendingEmailSender();
    case 'smtp': {
      // A second, independent check of the relay configuration (050 D3). No trusted-certificate
      // option: the trust store is Node's bundled roots (D4).
      const relay = parseSmtpEmailConfig({
        SMTP_HOST: config.smtpHost,
        SMTP_PORT: config.smtpPort === undefined ? undefined : String(config.smtpPort),
        SMTP_USERNAME: config.smtpUsername,
        SMTP_PASSWORD: config.smtpPassword,
        EMAIL_SENDER_ADDRESS: config.emailSenderAddress,
      });
      return createSmtpEmailSender(relay);
    }
  }
}
