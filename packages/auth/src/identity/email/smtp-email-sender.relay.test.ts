/**
 * `050` tasks 2.5 to 2.8 (design D4, D5, D10): the SMTP sender against the local test relay.
 * The real `nodemailer` transport is used; the injected factory only redirects the connection
 * to the relay's ephemeral port on `127.0.0.1`, so the adapter's own options (TLS posture,
 * `servername: 'localhost'`, timeouts) are the ones on the wire.
 *
 * ## Production symbols expected
 *
 * `packages/auth/src/identity/email/smtp-email-sender.ts`: `createSmtpEmailSender(options)`
 * enforcing the 20 s overall deadline with the global `setTimeout` (so fake timers drive it)
 * and closing the transport when it fires.
 * `packages/auth/src/identity/email/sender.ts`: `EmailProviderError` with read-only
 * `retryable: boolean` and `failureClass`, one of `timeout`, `connection`,
 * `transient_rejection`, `tls`, `authentication`, `permanent_rejection`, `other`.
 */
import { readFileSync } from 'node:fs';
import { inspect } from 'node:util';

import { createTransport } from 'nodemailer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';

import { smtpTestCerts, startSmtpTestRelay } from './__fixtures__/smtp-test-relay.js';
import type { SmtpTestRelay, SmtpTestRelayOptions } from './__fixtures__/smtp-test-relay.js';
import { renderInvitationEmail } from './invitation-email-template.js';
import { EmailProviderError } from './sender.js';
import type { EmailTemplate } from './sender.js';
import { createSmtpEmailSender } from './smtp-email-sender.js';

/** The test leaves are issued for `localhost`; the factory connects to `127.0.0.1`. */
const HOST = 'localhost';
const USERNAME = 'relay-user';
const PASSWORD = 'relay-password-marker';
const SENDER = 'DoNotReply@mail.tayzu.example';
const RECIPIENT = 'marker-recipient@example.com';
const REPLY_MARKER = 'MARKERREPLYTEXT';
const INVITATION: EmailTemplate = {
  kind: 'InvitationEmail',
  link: 'https://app.example.test/accept-invitation#invitation=abc&token=def',
  expiryText: '7 days',
};
const DEADLINE_MS = 20_000;

/** Verbs that must never cross the wire before TLS (D4). */
const PROTECTED_VERBS = new Set(['AUTH', 'MAIL', 'RCPT', 'DATA']);

/** Top-level header names `nodemailer` may emit for the fixed message (D1). */
const ALLOWED_HEADERS = new Set([
  'content-type',
  'content-transfer-encoding',
  'from',
  'to',
  'subject',
  'message-id',
  'date',
  'mime-version',
]);

let relay: SmtpTestRelay | undefined;
let consoleSpies: MockInstance[] = [];

beforeEach(() => {
  consoleSpies = (['log', 'info', 'warn', 'error', 'debug', 'trace'] as const).map((method) =>
    vi.spyOn(console, method).mockImplementation(() => undefined),
  );
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await relay?.close();
  relay = undefined;
});

async function start(options: SmtpTestRelayOptions): Promise<SmtpTestRelay> {
  relay = await startSmtpTestRelay(options);
  return relay;
}

function caPem(): string {
  return readFileSync(smtpTestCerts().caCert, 'utf8');
}

function senderFor(
  target: SmtpTestRelay,
  port: 587 | 465,
  overrides: { readonly password?: string } = {},
) {
  return createSmtpEmailSender({
    host: HOST,
    port,
    username: USERNAME,
    password: overrides.password ?? PASSWORD,
    senderAddress: SENDER,
    trustedCertificates: [caPem()],
    transportFactory: (options) =>
      createTransport({ ...options, host: target.host, port: target.port }),
  });
}

async function failureOf(promise: Promise<void>): Promise<unknown> {
  return promise.then(
    () => 'sent',
    (error: unknown) => error,
  );
}

function verbs(target: SmtpTestRelay): string[] {
  return target.commands.map((line) => (line.split(' ')[0] ?? '').toUpperCase());
}

function expectNoProtectedCommand(target: SmtpTestRelay): void {
  expect(verbs(target).filter((verb) => PROTECTED_VERBS.has(verb))).toEqual([]);
  expect(target.authAttempts).toEqual([]);
  expect(target.messages).toEqual([]);
}

function expectFailure(
  error: unknown,
  failureClass: string,
  retryable: boolean,
): asserts error is EmailProviderError {
  expect(error).toBeInstanceOf(EmailProviderError);
  expect(error).toMatchObject({ failureClass, retryable });
}

function consoleText(): string {
  return consoleSpies.flatMap((spy) => spy.mock.calls.map((call) => inspect(call))).join('\n');
}

/** Everything the error carries: message, stack, own and hidden properties, JSON. */
function errorText(error: unknown): string {
  return [
    String(error),
    inspect(error, { showHidden: true, depth: 5 }),
    JSON.stringify(error),
  ].join('\n');
}

function topLevelHeaderNames(raw: string): string[] {
  const head = raw.split(/\r?\n\r?\n/, 1)[0] ?? '';
  return head
    .split(/\r?\n/)
    .filter((line) => line.length > 0 && !/^[ \t]/.test(line))
    .map((line) => line.slice(0, line.indexOf(':')).toLowerCase());
}

/** Lets real I/O run (setImmediate is never faked here) until the check holds. */
async function untilReal(check: () => boolean, label: string, limitMs = 3_000): Promise<void> {
  const startedAt = performance.now();
  while (!check()) {
    if (performance.now() - startedAt > limitMs) throw new Error(`timed out waiting: ${label}`);
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

describe('smtp-email-sender against the test relay: TLS (050 task 2.5, design D4)', () => {
  it('a relay without STARTTLS receives no AUTH, envelope or data (587)', async () => {
    const target = await start({
      mode: 'no-starttls',
      auth: { username: USERNAME, password: PASSWORD },
    });

    const error = await failureOf(senderFor(target, 587).send(RECIPIENT, INVITATION));

    // D5: "no STARTTLS offered" is the `tls` class, not retryable.
    expectFailure(error, 'tls', false);
    expectNoProtectedCommand(target);
  });

  it('a relay without STARTTLS receives no AUTH, envelope or data (465)', async () => {
    // A plaintext relay where implicit TLS is expected: the handshake never completes.
    const target = await start({
      mode: 'no-starttls',
      auth: { username: USERNAME, password: PASSWORD },
    });

    const error = await failureOf(senderFor(target, 465).send(RECIPIENT, INVITATION));

    expect(error).toBeInstanceOf(EmailProviderError);
    expectNoProtectedCommand(target);
  });

  for (const [port, mode] of [
    [587, 'starttls'],
    [465, 'implicit-tls'],
  ] as const) {
    it(`the credential and the message travel only inside TLS (${String(port)})`, async () => {
      const target = await start({ mode, auth: { username: USERNAME, password: PASSWORD } });

      await senderFor(target, port).send(RECIPIENT, INVITATION);

      // AUTH only after TLS, and it succeeded.
      expect(target.authAttempts).toEqual([{ username: USERNAME, secure: true, accepted: true }]);
      const seen = verbs(target);
      if (port === 587) {
        const upgrade = seen.indexOf('STARTTLS');
        expect(upgrade).toBeGreaterThan(-1);
        expect(seen.slice(0, upgrade).filter((verb) => PROTECTED_VERBS.has(verb))).toEqual([]);
      }
      expect(seen).toContain('AUTH');

      // Exactly one envelope recipient.
      expect(target.messages).toHaveLength(1);
      const [message] = target.messages;
      if (message === undefined) throw new Error('the relay received no message');
      expect(message.mailFrom).toBe(SENDER);
      expect(message.rcptTo).toEqual([RECIPIENT]);

      // The fixed template, and no CC, BCC, Reply-To, attachment or tracking header.
      const subjectLine = message.raw.split(/\r?\n/).find((line) => /^subject:/i.test(line));
      expect(subjectLine).toBe(`Subject: ${renderInvitationEmail(INVITATION).subject}`);
      for (const name of topLevelHeaderNames(message.raw)) {
        expect(ALLOWED_HEADERS, `header ${name}`).toContain(name);
      }
      expect(message.raw).not.toMatch(/^content-disposition:\s*attachment/im);
      expect(consoleText()).toBe('');
    });
  }
});

describe('smtp-email-sender against the test relay: verification (050 task 2.6, design D4)', () => {
  it('an untrusted issuer, another host name and a TLS 1.1-only relay fail as tls, not retryable, before any credential is sent', async () => {
    for (const mode of ['untrusted-issuer', 'wrong-host', 'tls11-only'] as const) {
      const target = await start({ mode, auth: { username: USERNAME, password: PASSWORD } });

      const error = await failureOf(senderFor(target, 587).send(RECIPIENT, INVITATION));

      expect(error, mode).toBeInstanceOf(EmailProviderError);
      expect(error, mode).toMatchObject({ failureClass: 'tls', retryable: false });
      expect(target.connections, mode).toBe(1);
      expect(verbs(target), mode).toContain('STARTTLS');
      expectNoProtectedCommand(target);

      await target.close();
      relay = undefined;
    }
  });
});

describe('smtp-email-sender against the test relay: classes and no leak (050 task 2.7, design D5)', () => {
  it('a 4xx reply containing the recipient, a 5xx reply, a rejected AUTH and a closed connection give the fixed error with the right class and retryable flag, and neither the reply text nor the address reaches the error or the console', async () => {
    const auth = { username: USERNAME, password: PASSWORD };
    const replyText = `Mailbox <${RECIPIENT}> unavailable ${REPLY_MARKER}`;
    const cases = [
      {
        name: '4xx reply',
        relay: { mode: 'starttls', auth, rcptReply: { code: 451, message: replyText } },
        password: PASSWORD,
        failureClass: 'transient_rejection',
        retryable: true,
      },
      {
        name: '5xx reply',
        relay: { mode: 'starttls', auth, rcptReply: { code: 550, message: replyText } },
        password: PASSWORD,
        failureClass: 'permanent_rejection',
        retryable: false,
      },
      {
        name: 'rejected AUTH',
        relay: { mode: 'starttls', auth },
        password: 'wrong-password-marker',
        failureClass: 'authentication',
        retryable: false,
      },
      {
        name: 'closed connection',
        relay: { mode: 'close-after-ehlo' },
        password: PASSWORD,
        failureClass: 'connection',
        retryable: true,
      },
    ] as const satisfies readonly {
      name: string;
      relay: SmtpTestRelayOptions;
      password: string;
      failureClass: string;
      retryable: boolean;
    }[];

    for (const testCase of cases) {
      const target = await start(testCase.relay);

      const error = await failureOf(
        senderFor(target, 587, { password: testCase.password }).send(RECIPIENT, INVITATION),
      );

      expect(error, testCase.name).toBeInstanceOf(EmailProviderError);
      expect(error, testCase.name).toMatchObject({
        message: 'The email provider failed to send the message.',
        failureClass: testCase.failureClass,
        retryable: testCase.retryable,
      });
      expect(error, testCase.name).not.toHaveProperty('cause');
      const text = errorText(error);
      for (const secret of [RECIPIENT, REPLY_MARKER, 'unavailable', PASSWORD, HOST, '127.0.0.1']) {
        expect(text, `${testCase.name}: ${secret}`).not.toContain(secret);
      }
      expect(target.messages, testCase.name).toEqual([]);

      await target.close();
      relay = undefined;
    }

    const printed = consoleText();
    expect(printed).not.toContain(RECIPIENT);
    expect(printed).not.toContain(REPLY_MARKER);
  });
});

describe('smtp-email-sender against the test relay: deadline (050 task 2.8, design D5)', () => {
  it('a relay that never greets, and one that stops answering after EHLO, fail as timeout and retryable within the deadline', async () => {
    for (const mode of ['silent', 'stall-after-ehlo'] as const) {
      const target = await start({ mode, auth: { username: USERNAME, password: PASSWORD } });
      // Only the timer functions are faked: socket I/O and setImmediate stay real.
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });

      let settled: unknown = 'pending';
      void failureOf(senderFor(target, 587).send(RECIPIENT, INVITATION)).then((outcome) => {
        settled = outcome;
      });
      await untilReal(() => target.connections === 1, `${mode}: connection`);
      if (mode === 'stall-after-ehlo') {
        await untilReal(() => target.commands.length >= 2, `${mode}: a command after EHLO`);
      }

      await vi.advanceTimersByTimeAsync(DEADLINE_MS);
      await untilReal(() => settled !== 'pending', `${mode}: the send settles at the deadline`);

      expect(settled, mode).toBeInstanceOf(EmailProviderError);
      expect(settled, mode).toMatchObject({ failureClass: 'timeout', retryable: true });
      await untilReal(() => target.closedConnections === 1, `${mode}: the connection is closed`);
      expectNoProtectedCommand(target);

      vi.useRealTimers();
      await target.close();
      relay = undefined;
    }
  }, 15_000);
});
