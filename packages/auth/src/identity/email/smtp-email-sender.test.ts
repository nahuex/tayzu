/**
 * `050` tasks 2.3 and 2.4 (design D1, D4, D5; Resolved decisions Q19 and Q26): the SMTP
 * sender builds one transport per send through an injected factory, with the TLS posture,
 * timeouts and hardening of the design, renders through the shared render functions, and
 * validates the single recipient before any transport exists. The factory is always a fake.
 *
 * ## Production symbols expected
 *
 * `packages/auth/src/identity/email/smtp-email-sender.ts`:
 * - `createSmtpEmailSender(options): EmailSender`, `options` being
 *   `{ host, port: 587 | 465, username, password, senderAddress, transportFactory?,
 *   trustedCertificates? }`. `transportFactory(transportOptions)` returns
 *   `{ sendMail(message): Promise<unknown>; close(): void }` (the subset of a `nodemailer`
 *   transporter the adapter uses); `transportOptions` are `nodemailer` SMTP transport options.
 */
import { describe, expect, it } from 'vitest';

import { renderAdminAcceptedNotice } from './admin-accepted-notice-template.js';
import { renderInvitationEmail } from './invitation-email-template.js';
import { renderOrgDeletionNotice } from './org-deletion-notice-template.js';
import { renderOrgPurgeWarningNotice } from './org-purge-warning-notice-template.js';
import { renderPasswordResetEmail } from './password-reset-email-template.js';
import {
  renderAccountCreatedNotice,
  renderMfaChangedNotice,
  renderMfaResetNotice,
  renderPasswordChangedNotice,
} from './recovery-notice-templates.js';
import { EmailProviderError, InvalidRecipientError } from './sender.js';
import type { EmailTemplate } from './sender.js';
import { createSmtpEmailSender } from './smtp-email-sender.js';

const HOST = 'smtp.relay-vendor.example';
const USERNAME = 'relay-user';
const PASSWORD = 'relay-password-marker';
const SENDER = 'DoNotReply@mail.tayzu.example';
const SENDER_DOMAIN = 'mail.tayzu.example';
const RECIPIENT = 'marker-recipient@example.com';
const NOTICE: EmailTemplate = { kind: 'AdminAcceptedNotice' };

type Recorded = Record<string, unknown>;

interface FakeTransport {
  readonly options: Recorded;
  readonly messages: Recorded[];
}

/** A fake `nodemailer` transport factory that records every step in order. */
function fakeFactory(sendResult: 'accept' | 'reject' = 'accept') {
  const transports: FakeTransport[] = [];
  const events: string[] = [];
  const transportFactory = (options: unknown) => {
    const index = transports.length;
    const transport: FakeTransport = { options: options as Recorded, messages: [] };
    transports.push(transport);
    events.push(`create:${String(index)}`);
    return {
      sendMail(message: unknown): Promise<unknown> {
        transport.messages.push(message as Recorded);
        events.push(`send:${String(index)}`);
        return sendResult === 'accept'
          ? Promise.resolve({ accepted: [RECIPIENT], rejected: [] })
          : Promise.reject(Object.assign(new Error('synthetic'), { code: 'ECONNECTION' }));
      },
      close(): void {
        events.push(`close:${String(index)}`);
      },
    };
  };
  return { transportFactory, transports, events };
}

function senderFor(
  port: 587 | 465,
  fake: ReturnType<typeof fakeFactory>,
  extra: { readonly trustedCertificates?: readonly string[] } = {},
) {
  return createSmtpEmailSender({
    host: HOST,
    port,
    username: USERNAME,
    password: PASSWORD,
    senderAddress: SENDER,
    transportFactory: fake.transportFactory,
    ...extra,
  });
}

function onlyTransport(fake: ReturnType<typeof fakeFactory>): FakeTransport {
  expect(fake.transports).toHaveLength(1);
  const [transport] = fake.transports;
  if (transport === undefined) throw new Error('no transport was built');
  return transport;
}

function onlyMessage(fake: ReturnType<typeof fakeFactory>): Recorded {
  const transport = onlyTransport(fake);
  expect(transport.messages).toHaveLength(1);
  const [message] = transport.messages;
  if (message === undefined) throw new Error('nothing was sent');
  return message;
}

const COMMON_TRANSPORT_OPTIONS = {
  host: HOST,
  auth: { user: USERNAME, pass: PASSWORD },
  name: SENDER_DOMAIN,
  tls: { minVersion: 'TLSv1.2', rejectUnauthorized: true, servername: HOST },
  connectionTimeout: 5_000,
  greetingTimeout: 5_000,
  socketTimeout: 15_000,
  dnsTimeout: 5_000,
  logger: false,
  debug: false,
  disableFileAccess: true,
  disableUrlAccess: true,
};

describe('createSmtpEmailSender transport (050 task 2.3, design D4, D5, Q19)', () => {
  it('transport options per port', async () => {
    const starttls = fakeFactory();
    await senderFor(587, starttls).send(RECIPIENT, NOTICE);
    const implicit = fakeFactory();
    await senderFor(465, implicit).send(RECIPIENT, NOTICE);

    // Port 587: STARTTLS is required and cannot be stripped.
    const options587 = onlyTransport(starttls).options;
    expect(options587).toMatchObject({
      ...COMMON_TRANSPORT_OPTIONS,
      port: 587,
      secure: false,
      requireTLS: true,
      ignoreTLS: false,
      opportunisticTLS: false,
    });
    // Port 465: TLS from the first byte.
    const options465 = onlyTransport(implicit).options;
    expect(options465).toMatchObject({ ...COMMON_TRANSPORT_OPTIONS, port: 465, secure: true });

    for (const [options, fake] of [
      [options587, starttls],
      [options465, implicit],
    ] as const) {
      // No pool: one connection per message (Q6).
      expect(options['pool']).not.toBe(true);
      // Node's bundled roots only, and no maximum TLS version.
      expect(options['tls']).not.toHaveProperty('ca');
      expect(options['tls']).not.toHaveProperty('maxVersion');
      // `nodemailer` reads `xMailer` from the message: the X-Mailer header is left out.
      expect(onlyMessage(fake)['xMailer']).toBe(false);
      // One transport per send, closed after the send.
      expect(fake.events).toEqual(['create:0', 'send:0', 'close:0']);
    }
  });

  it('transport options per port: the test-only trustedCertificates become the only CA', async () => {
    const pem = '-----BEGIN CERTIFICATE-----\nMARKERTESTCA\n-----END CERTIFICATE-----\n';
    const fake = fakeFactory();

    await senderFor(587, fake, { trustedCertificates: [pem] }).send(RECIPIENT, NOTICE);

    expect(onlyTransport(fake).options).toMatchObject({
      tls: { minVersion: 'TLSv1.2', rejectUnauthorized: true, servername: HOST, ca: [pem] },
    });
  });

  it('transport options per port: every send builds its own transport and closes it, also on failure', async () => {
    const fake = fakeFactory();
    const sender = senderFor(587, fake);

    await sender.send(RECIPIENT, NOTICE);
    await sender.send(RECIPIENT, NOTICE);

    expect(fake.events).toEqual(['create:0', 'send:0', 'close:0', 'create:1', 'send:1', 'close:1']);

    const failing = fakeFactory('reject');
    await expect(senderFor(465, failing).send(RECIPIENT, NOTICE)).rejects.toThrow();
    expect(failing.events).toEqual(['create:0', 'send:0', 'close:0']);
  });
});

const INVITATION = {
  kind: 'InvitationEmail',
  link: 'https://app.example.test/accept-invitation#invitation=abc&token=def',
  expiryText: '7 days',
} as const;
const PASSWORD_RESET = {
  kind: 'PasswordResetEmail',
  link: 'https://app.example.test/reset-password#reset=abc&token=def',
  expiryText: '30 minutes',
} as const;
const ORG_DELETION = { kind: 'OrgDeletionNotice', purgeDate: '2026-12-01' } as const;
const ORG_PURGE_WARNING = {
  kind: 'OrgPurgeWarningNotice',
  purgeDate: new Date(Date.UTC(2026, 11, 1, 9, 30)).toISOString(),
} as const;

/** All nine kinds of the `EmailTemplate` union with the shared render function's output. */
const NINE_TEMPLATES: readonly {
  readonly template: EmailTemplate;
  readonly rendered: { readonly subject: string; readonly text: string; readonly html: string };
}[] = [
  { template: INVITATION, rendered: renderInvitationEmail(INVITATION) },
  {
    template: { kind: 'AdminAcceptedNotice' },
    rendered: renderAdminAcceptedNotice({ kind: 'AdminAcceptedNotice' }),
  },
  { template: PASSWORD_RESET, rendered: renderPasswordResetEmail(PASSWORD_RESET) },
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
  { template: ORG_DELETION, rendered: renderOrgDeletionNotice(ORG_DELETION) },
  { template: ORG_PURGE_WARNING, rendered: renderOrgPurgeWarningNotice(ORG_PURGE_WARNING) },
];

/** Message fields D1 forbids: no CC, BCC, Reply-To, attachment, custom header or tracking. */
const FORBIDDEN_MESSAGE_FIELDS = [
  'cc',
  'bcc',
  'replyTo',
  'inReplyTo',
  'references',
  'attachments',
  'alternatives',
  'headers',
  'list',
  'priority',
  'icalEvent',
  'amp',
  'raw',
] as const;

function addressOf(value: unknown): unknown {
  return typeof value === 'string' ? value : (value as { address?: unknown } | undefined)?.address;
}

function expectSingleRecipientShape(message: Recorded): void {
  expect(addressOf(message['from'])).toBe(SENDER);
  const to = Array.isArray(message['to']) ? message['to'] : [message['to']];
  expect(to).toEqual([{ address: RECIPIENT }]);
  expect(message['envelope']).toEqual({ from: SENDER, to: [RECIPIENT] });
  for (const field of FORBIDDEN_MESSAGE_FIELDS) {
    expect(message, `message field ${field}`).not.toHaveProperty(field);
  }
}

describe('createSmtpEmailSender message (050 task 2.4, design D1, Q26)', () => {
  it('renders every template through the shared renderer', async () => {
    expect(new Set(NINE_TEMPLATES.map(({ template }) => template.kind)).size).toBe(9);

    for (const { template, rendered } of NINE_TEMPLATES) {
      const fake = fakeFactory();
      await senderFor(587, fake).send(RECIPIENT, template);

      const message = onlyMessage(fake);
      expect(message['subject'], template.kind).toBe(rendered.subject);
      expect(message['text'], template.kind).toBe(rendered.text);
      expect(message['html'], template.kind).toBe(rendered.html);
      expectSingleRecipientShape(message);
    }
  });

  it('refuses an injected recipient before building a transport', async () => {
    const accepted = fakeFactory();
    await senderFor(587, accepted).send(RECIPIENT, NOTICE);
    expectSingleRecipientShape(onlyMessage(accepted));

    const injected = [
      `${RECIPIENT}, second-marker@example.com`,
      `${RECIPIENT};second-marker@example.com`,
      `"Marker Name" <${RECIPIENT}>`,
      `<${RECIPIENT}>`,
      `${RECIPIENT}\r\nRCPT TO:<second-marker@example.com>`,
      `${RECIPIENT}\nBcc: second-marker@example.com`,
      `${RECIPIENT}\u0000second-marker@example.com`,
      `${RECIPIENT}\u0000`,
      `marker\u0000recipient@example.com`,
      `marker\u0001recipient@example.com`,
      `marker-recipient@exa\u0008mple.com`,
      `\u001bmarker-recipient@example.com`,
      `marker-recipient@example.com\u001f`,
      '',
    ];
    for (const recipient of injected) {
      const fake = fakeFactory();

      const outcome = await senderFor(587, fake)
        .send(recipient, NOTICE)
        .then(
          () => 'sent',
          (error: unknown) => error,
        );

      expect(outcome, JSON.stringify(recipient)).toBeInstanceOf(InvalidRecipientError);
      expect(fake.events, JSON.stringify(recipient)).toEqual([]);
    }
  });
});

type FailureClass =
  | 'timeout'
  | 'connection'
  | 'transient_rejection'
  | 'tls'
  | 'authentication'
  | 'permanent_rejection'
  | 'other';

/** A `nodemailer`-shaped error: only `code`, `responseCode`, `originalCode` and `command` count. */
function smtpError(
  fields: {
    readonly code?: string;
    readonly responseCode?: number;
    readonly originalCode?: string;
    readonly command?: string;
  },
  message = `synthetic ${RECIPIENT} reply`,
): Error {
  return Object.assign(new Error(message), fields, { response: `999 ${RECIPIENT} reply` });
}

/** Every row of the design's class table (D5), with the sources task 1.2 recorded. */
const CLASS_TABLE: readonly {
  readonly name: string;
  readonly thrown: unknown;
  readonly failureClass: FailureClass;
  readonly retryable: boolean;
}[] = [
  {
    name: 'ETIMEDOUT',
    thrown: smtpError({ code: 'ETIMEDOUT' }),
    failureClass: 'timeout',
    retryable: true,
  },
  {
    name: 'ECONNECTION',
    thrown: smtpError({ code: 'ECONNECTION' }),
    failureClass: 'connection',
    retryable: true,
  },
  {
    name: 'ESOCKET with ECONNREFUSED',
    thrown: smtpError({ code: 'ESOCKET', originalCode: 'ECONNREFUSED' }),
    failureClass: 'connection',
    retryable: true,
  },
  {
    name: 'ESOCKET without originalCode',
    thrown: smtpError({ code: 'ESOCKET' }),
    failureClass: 'connection',
    retryable: true,
  },
  {
    name: 'EDNS',
    thrown: smtpError({ code: 'EDNS' }),
    failureClass: 'connection',
    retryable: true,
  },
  {
    name: '4xx on RCPT TO (EENVELOPE)',
    thrown: smtpError({ code: 'EENVELOPE', responseCode: 451, command: 'RCPT TO' }),
    failureClass: 'transient_rejection',
    retryable: true,
  },
  {
    name: '4xx on MAIL FROM',
    thrown: smtpError({ code: 'EENVELOPE', responseCode: 452, command: 'MAIL FROM' }),
    failureClass: 'transient_rejection',
    retryable: true,
  },
  {
    name: '4xx on DATA',
    thrown: smtpError({ code: 'EMESSAGE', responseCode: 421, command: 'DATA' }),
    failureClass: 'transient_rejection',
    retryable: true,
  },
  {
    name: 'ETLS',
    thrown: smtpError({ code: 'ETLS', command: 'CONN' }),
    failureClass: 'tls',
    retryable: false,
  },
  {
    name: 'ESOCKET with an untrusted certificate',
    thrown: smtpError({ code: 'ESOCKET', originalCode: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' }),
    failureClass: 'tls',
    retryable: false,
  },
  {
    name: 'ESOCKET with another host name',
    thrown: smtpError({ code: 'ESOCKET', originalCode: 'ERR_TLS_CERT_ALTNAME_INVALID' }),
    failureClass: 'tls',
    retryable: false,
  },
  {
    name: 'EAUTH 535',
    thrown: smtpError({ code: 'EAUTH', responseCode: 535, command: 'AUTH PLAIN' }),
    failureClass: 'authentication',
    retryable: false,
  },
  {
    name: 'EAUTH 454 (a 4xx inside AUTH)',
    thrown: smtpError({ code: 'EAUTH', responseCode: 454, command: 'AUTH LOGIN' }),
    failureClass: 'authentication',
    retryable: false,
  },
  {
    name: 'EAUTH missing credentials',
    thrown: smtpError({ code: 'EAUTH', command: 'API' }),
    failureClass: 'authentication',
    retryable: false,
  },
  {
    name: 'ENOAUTH',
    thrown: smtpError({ code: 'ENOAUTH' }),
    failureClass: 'authentication',
    retryable: false,
  },
  {
    name: '5xx on RCPT TO (EENVELOPE)',
    thrown: smtpError({ code: 'EENVELOPE', responseCode: 550, command: 'RCPT TO' }),
    failureClass: 'permanent_rejection',
    retryable: false,
  },
  {
    name: '5xx on DATA',
    thrown: smtpError({ code: 'EMESSAGE', responseCode: 554, command: 'DATA' }),
    failureClass: 'permanent_rejection',
    retryable: false,
  },
  {
    name: 'EENVELOPE without a reply',
    thrown: smtpError({ code: 'EENVELOPE' }),
    failureClass: 'permanent_rejection',
    retryable: false,
  },
  {
    name: 'an unknown code',
    thrown: smtpError({ code: 'EPROTOCOL' }),
    failureClass: 'other',
    retryable: false,
  },
  {
    name: 'no code, a message that names a timeout (never read)',
    thrown: new Error('ETIMEDOUT ECONNECTION 451 timeout'),
    failureClass: 'other',
    retryable: false,
  },
  { name: 'a thrown non-error', thrown: 'ETIMEDOUT', failureClass: 'other', retryable: false },
];

describe('createSmtpEmailSender failure classes (050 task 2.7, design D5)', () => {
  it('maps every row of the class table from synthetic errors', async () => {
    for (const row of CLASS_TABLE) {
      const transportFactory = () => ({
        sendMail: (): Promise<unknown> =>
          // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- a thrown non-error is one of the rows.
          Promise.reject(row.thrown),
        close: (): void => undefined,
      });
      const sender = createSmtpEmailSender({
        host: HOST,
        port: 587,
        username: USERNAME,
        password: PASSWORD,
        senderAddress: SENDER,
        transportFactory,
      });

      const error = await sender.send(RECIPIENT, NOTICE).then(
        () => 'sent',
        (failure: unknown) => failure,
      );

      expect(error, row.name).toBeInstanceOf(EmailProviderError);
      expect(error, row.name).toMatchObject({
        message: 'The email provider failed to send the message.',
        failureClass: row.failureClass,
        retryable: row.retryable,
      });
      expect(error, row.name).not.toHaveProperty('cause');
      expect(JSON.stringify(error), row.name).not.toContain(RECIPIENT);
    }
  });
});
