import type { EmailClient } from '@azure/communication-email';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderAdminAcceptedNotice } from './admin-accepted-notice-template.js';
import {
  createAzureCommunicationEmailSender,
  parseAzureEmailConfig,
} from './azure-communication-email.js';
import type { AcsEmailClient, AcsEmailMessage } from './azure-communication-email.js';
import { renderInvitationEmail } from './invitation-email-template.js';
import { renderPasswordResetEmail } from './password-reset-email-template.js';
import {
  renderAccountCreatedNotice,
  renderMfaChangedNotice,
  renderMfaResetNotice,
  renderPasswordChangedNotice,
} from './recovery-notice-templates.js';
import type { EmailTemplate } from './sender.js';

/**
 * `043` task 16.12i (design D5, task 6.11, Resolved decision Q149): the Azure sender
 * renders each template through the shared render function, so each body has one
 * definition. The ACS client is always a stub.
 */

/**
 * `048` task 11.2 (design D13): the real `EmailClient` is wrapped, not replaced, so the
 * test sees the arguments it is built with while the SDK's own constructor still runs.
 * Building it opens no connection, and no test here sends through it.
 */
const built = vi.hoisted(() => [] as unknown[][]);

vi.mock('@azure/communication-email', async (importOriginal) => {
  const real = await importOriginal<typeof import('@azure/communication-email')>();
  class RecordingEmailClient extends real.EmailClient {
    constructor(...args: ConstructorParameters<typeof real.EmailClient>) {
      built.push(args);
      super(...args);
    }
  }
  return { ...real, EmailClient: RecordingEmailClient };
});

afterEach(() => {
  built.length = 0;
  vi.restoreAllMocks();
});

const SENDER = 'DoNotReply@mail.tayzu.example';
const RECIPIENT = 'marker-recipient@example.com';

async function sentContent(template: EmailTemplate): Promise<AcsEmailMessage['content']> {
  const messages: AcsEmailMessage[] = [];
  const client: AcsEmailClient = {
    beginSend(message) {
      messages.push(message);
      return Promise.resolve({
        pollUntilDone: () => Promise.resolve({ id: 'op-1', status: 'Succeeded' }),
      });
    },
  };
  await createAzureCommunicationEmailSender({ client, senderAddress: SENDER }).send(
    RECIPIENT,
    template,
  );
  const [message] = messages;
  if (message === undefined) throw new Error('nothing was sent');
  return message.content;
}

describe('The Azure sender renders through the shared render functions', () => {
  it('the sent InvitationEmail body is the output of renderInvitationEmail', async () => {
    const template = {
      kind: 'InvitationEmail',
      link: 'https://app.example.test/accept-invitation#invitation=abc&token=def',
      expiryText: '7 days',
    } as const;
    const rendered = renderInvitationEmail(template);

    const content = await sentContent(template);

    expect(content.subject).toBe(rendered.subject);
    expect(content.plainText).toBe(rendered.text);
    expect(content.html).toBe(rendered.html);
  });

  it('the sent AdminAcceptedNotice body is the output of renderAdminAcceptedNotice', async () => {
    const template = { kind: 'AdminAcceptedNotice' } as const;
    const rendered = renderAdminAcceptedNotice(template);

    const content = await sentContent(template);

    expect(content.subject).toBe(rendered.subject);
    expect(content.plainText).toBe(rendered.text);
    expect(content.html).toBe(rendered.html);
  });
});

/** `044` task 3.4: the five recovery kinds go through the shared renderers. */

async function sentMessage(template: EmailTemplate): Promise<AcsEmailMessage> {
  const messages: AcsEmailMessage[] = [];
  const client: AcsEmailClient = {
    beginSend(message) {
      messages.push(message);
      return Promise.resolve({
        pollUntilDone: () => Promise.resolve({ id: 'op-1', status: 'Succeeded' }),
      });
    },
  };
  await createAzureCommunicationEmailSender({ client, senderAddress: SENDER }).send(
    RECIPIENT,
    template,
  );
  const [message] = messages;
  if (message === undefined) throw new Error('nothing was sent');
  return message;
}

const RESET_TEMPLATE = {
  kind: 'PasswordResetEmail',
  link: 'https://app.example.test/reset-password#reset=abc&token=def',
  expiryText: '30 minutes',
} as const;

const FIVE_KINDS: readonly {
  readonly template: EmailTemplate;
  readonly rendered: { subject: string; text: string; html: string };
}[] = [
  { template: RESET_TEMPLATE, rendered: renderPasswordResetEmail(RESET_TEMPLATE) },
  {
    template: { kind: 'PasswordChangedNotice' },
    rendered: renderPasswordChangedNotice({ kind: 'PasswordChangedNotice' }),
  },
  {
    template: { kind: 'MfaChangedNotice' },
    rendered: renderMfaChangedNotice({ kind: 'MfaChangedNotice' }),
  },
  {
    template: { kind: 'MfaResetNotice' },
    rendered: renderMfaResetNotice({ kind: 'MfaResetNotice' }),
  },
  {
    template: { kind: 'AccountCreatedNotice' },
    rendered: renderAccountCreatedNotice({ kind: 'AccountCreatedNotice' }),
  },
];

describe('The Azure sender and the five recovery kinds', () => {
  it('each of the five kinds is sent with the rendered subject and body', async () => {
    for (const { template, rendered } of FIVE_KINDS) {
      const message = await sentMessage(template);

      expect(message.content.subject).toBe(rendered.subject);
      expect(message.content.plainText).toBe(rendered.text);
      expect(message.content.html).toBe(rendered.html);
    }
  });

  it('engagement and click tracking are off and no Reply-To is set', async () => {
    for (const { template } of FIVE_KINDS) {
      const message = await sentMessage(template);

      expect(message.disableUserEngagementTracking).toBe(true);
      expect(message.replyTo).toBeUndefined();
      expect(message.headers).toBeUndefined();
      expect(message.recipients.to).toEqual([{ address: RECIPIENT }]);
      expect(message.recipients.cc).toBeUndefined();
      expect(message.recipients.bCC).toBeUndefined();
      expect(message.attachments).toBeUndefined();
    }
  });
});

/**
 * `045` task 4.1 (design D5): the eighth kind, `OrgDeletionNotice`, has its case in the
 * renderer and goes through the shared render function. The template module is imported
 * where it is used so that the cases above do not depend on it.
 */
describe('The Azure sender and the org-deletion notice', () => {
  const template = { kind: 'OrgDeletionNotice', purgeDate: '2026-12-01' } as const;

  it('the sent OrgDeletionNotice body is the output of renderOrgDeletionNotice', async () => {
    const { renderOrgDeletionNotice } = await import('./org-deletion-notice-template.js');
    const rendered = renderOrgDeletionNotice(template);

    const message = await sentMessage(template);

    expect(message.content.subject).toBe(rendered.subject);
    expect(message.content.plainText).toBe(rendered.text);
    expect(message.content.html).toBe(rendered.html);
  });

  it('engagement and click tracking are off, no Reply-To is set and there is one recipient', async () => {
    const message = await sentMessage(template);

    expect(message.disableUserEngagementTracking).toBe(true);
    expect(message.replyTo).toBeUndefined();
    expect(message.headers).toBeUndefined();
    expect(message.recipients.to).toEqual([{ address: RECIPIENT }]);
    expect(message.recipients.cc).toBeUndefined();
    expect(message.recipients.bCC).toBeUndefined();
    expect(message.attachments).toBeUndefined();
  });
});

/**
 * `048` task 12.4 (design D14): the ninth kind, `OrgPurgeWarningNotice`, has its case in the
 * renderer and goes through the shared render function, like the eighth. The template module
 * is imported where it is used so that the cases above do not depend on it.
 */
describe('The Azure sender and the pre-purge warning', () => {
  const template = {
    kind: 'OrgPurgeWarningNotice',
    purgeDate: new Date(Date.UTC(2026, 11, 1, 9, 30)).toISOString(),
  } as const;

  it('the sent OrgPurgeWarningNotice body is the output of renderOrgPurgeWarningNotice', async () => {
    const { renderOrgPurgeWarningNotice } = await import('./org-purge-warning-notice-template.js');
    const rendered = renderOrgPurgeWarningNotice(template);

    const message = await sentMessage(template);

    expect(message.content.subject).toBe(rendered.subject);
    expect(message.content.plainText).toBe(rendered.text);
    expect(message.content.html).toBe(rendered.html);
  });

  it('is not rendered as the 045 deletion notice', async () => {
    const { renderOrgDeletionNotice } = await import('./org-deletion-notice-template.js');
    const notice = renderOrgDeletionNotice({
      kind: 'OrgDeletionNotice',
      purgeDate: template.purgeDate,
    });

    const message = await sentMessage(template);

    expect(message.content.subject).not.toBe(notice.subject);
  });

  it('engagement and click tracking are off, no Reply-To is set and there is one recipient', async () => {
    const message = await sentMessage(template);

    expect(message.disableUserEngagementTracking).toBe(true);
    expect(message.replyTo).toBeUndefined();
    expect(message.headers).toBeUndefined();
    expect(message.recipients.to).toEqual([{ address: RECIPIENT }]);
    expect(message.recipients.cc).toBeUndefined();
    expect(message.recipients.bCC).toBeUndefined();
    expect(message.attachments).toBeUndefined();
  });
});

/**
 * `048` task 11.2 (design D13, Q13). Scenario: "The real sender uses a token credential".
 * The adapter builds the SDK's own `EmailClient` from `ACS_ENDPOINT` and the credential its
 * host injects (typed from that constructor), and never from a connection string.
 */
describe('The real sender uses a token credential', () => {
  const ENDPOINT = 'https://acs-test.communication.azure.com/';
  const ACCESS_KEY = Buffer.from('acs-'.repeat(8)).toString('base64');

  type AcsCredential = ConstructorParameters<typeof EmailClient>[1];

  it('the SDK client is built from the endpoint and the injected credential, with no connection string and no network', () => {
    // GIVEN the real email provider is selected with an endpoint and a sender address
    let tokenRequests = 0;
    const credential: AcsCredential = {
      getToken: () => {
        tokenRequests += 1;
        return Promise.reject(new Error('stub credential: no token in tests'));
      },
    };
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const config = parseAzureEmailConfig({
      ACS_ENDPOINT: ENDPOINT,
      EMAIL_SENDER_ADDRESS: SENDER,
      ACS_CONNECTION_STRING: `endpoint=${ENDPOINT};accesskey=${ACCESS_KEY}`,
    });

    const sender = createAzureCommunicationEmailSender({ ...config, credential });

    // THEN the provider client is built with the endpoint and the injected token credential
    expect(typeof sender.send).toBe('function');
    expect(built).toHaveLength(1);
    const args = built[0] ?? [];
    expect(args[0]).toBe(ENDPOINT);
    expect(args[1]).toBe(credential);
    // AND no connection string reaches it
    expect(JSON.stringify(args)).not.toContain('accesskey');
    expect(JSON.stringify(args)).not.toContain(ACCESS_KEY);
    // AND building it touches neither the network nor the credential
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(tokenRequests).toBe(0);
  });

  it('an injected client is used as it is: no SDK client is built', async () => {
    const client: AcsEmailClient = {
      beginSend: () =>
        Promise.resolve({
          pollUntilDone: () => Promise.resolve({ id: 'op-1', status: 'Succeeded' }),
        }),
    };

    await createAzureCommunicationEmailSender({ client, senderAddress: SENDER }).send(RECIPIENT, {
      kind: 'AdminAcceptedNotice',
    });

    expect(built).toHaveLength(0);
  });
});
