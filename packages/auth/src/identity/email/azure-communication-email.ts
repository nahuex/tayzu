/**
 * The Azure Communication Services email adapter (`043` design D5, Q28).
 *
 * `048` design D13: the client is built from the non-secret endpoint and a token credential
 * the host injects (a managed identity for the API and the jobs, the operator's Azure CLI
 * session for the scripts), so this package never reads a connection string and gains no
 * `@azure/identity` dependency.
 *
 * Tracking is disabled because a tracked link would be rewritten and would leak the
 * fragment token. No Reply-To is ever set. Every provider failure is replaced by a
 * fixed error: no address, message text or cause leaves this module.
 */
import { EmailClient } from '@azure/communication-email';

import { renderEmail } from './render-email.js';
import { EmailProviderError, validateRecipient } from './sender.js';
import type { EmailSender, EmailTemplate } from './sender.js';

/** Re-exported until the adapter is removed (`050` task 3.9); the class lives in the port. */
export { EmailProviderError };

/** The subset of the ACS message the adapter builds. */
export interface AcsEmailMessage {
  readonly senderAddress: string;
  readonly recipients: {
    readonly to: readonly { readonly address: string }[];
    readonly cc?: readonly { readonly address: string }[];
    readonly bCC?: readonly { readonly address: string }[];
  };
  readonly content: { readonly subject: string; readonly plainText: string; readonly html: string };
  readonly replyTo?: readonly { readonly address: string }[];
  readonly headers?: Readonly<Record<string, string>>;
  readonly attachments?: readonly unknown[];
  readonly disableUserEngagementTracking: boolean;
}

export interface AcsSendResult {
  readonly id?: string;
  readonly status?: string;
  readonly error?: unknown;
}

/** The subset of `EmailClient` the adapter uses, so tests can stub it. */
export interface AcsEmailClient {
  beginSend(message: AcsEmailMessage): Promise<{ pollUntilDone(): Promise<AcsSendResult> }>;
}

export interface AzureEmailConfig {
  readonly endpoint: string;
  readonly senderAddress: string;
}

/** The token credential the host injects, typed from `EmailClient`'s own constructor. */
export type AcsCredential = ConstructorParameters<typeof EmailClient>[1];

function required(value: string | undefined, name: string): string {
  if (value === undefined || value.trim().length === 0) {
    throw new Error(`${name} is required for the Azure email provider.`);
  }
  return value;
}

/** An absolute `https` URL with a host; the error names only the variable, never the value. */
function httpsEndpoint(value: string, name: string): string {
  let url: URL | undefined;
  try {
    url = new URL(value);
  } catch {
    url = undefined;
  }
  if (url?.protocol !== 'https:' || url.hostname.length === 0) {
    throw new Error(`${name} must be an absolute https URL.`);
  }
  return value;
}

/** Reads the adapter configuration from the environment. Errors name only the variable. */
export function parseAzureEmailConfig(
  env: Readonly<Record<string, string | undefined>>,
): AzureEmailConfig {
  return {
    endpoint: httpsEndpoint(required(env['ACS_ENDPOINT'], 'ACS_ENDPOINT'), 'ACS_ENDPOINT'),
    senderAddress: required(env['EMAIL_SENDER_ADDRESS'], 'EMAIL_SENDER_ADDRESS'),
  };
}

export type AzureCommunicationEmailSenderOptions = { readonly senderAddress: string } & (
  | { readonly client: AcsEmailClient; readonly endpoint?: never; readonly credential?: never }
  | { readonly endpoint: string; readonly credential: AcsCredential; readonly client?: never }
);

function content(template: EmailTemplate): AcsEmailMessage['content'] {
  const rendered = renderEmail(template);
  return { subject: rendered.subject, plainText: rendered.text, html: rendered.html };
}

/** Wraps the real client; building it opens no connection and requests no token. */
function fromEmailClient(endpoint: string, credential: AcsCredential): AcsEmailClient {
  const real = new EmailClient(endpoint, credential);
  return {
    beginSend: (message) =>
      real.beginSend({
        senderAddress: message.senderAddress,
        recipients: { to: message.recipients.to.map(({ address }) => ({ address })) },
        content: message.content,
        disableUserEngagementTracking: message.disableUserEngagementTracking,
      }),
  };
}

export function createAzureCommunicationEmailSender(
  options: AzureCommunicationEmailSenderOptions,
): EmailSender {
  const client: AcsEmailClient =
    options.client ?? fromEmailClient(options.endpoint, options.credential);
  const senderAddress = options.senderAddress;

  return {
    async send(to, template) {
      const recipient = validateRecipient(to);
      const message: AcsEmailMessage = {
        senderAddress,
        recipients: { to: [{ address: recipient }] },
        content: content(template),
        disableUserEngagementTracking: true,
      };
      try {
        const poller = await client.beginSend(message);
        const result = await poller.pollUntilDone();
        if (result.status !== 'Succeeded') {
          throw new Error('not succeeded');
        }
      } catch {
        throw new EmailProviderError({ retryable: false });
      }
    },
  };
}
