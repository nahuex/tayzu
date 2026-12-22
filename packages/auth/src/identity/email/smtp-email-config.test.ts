/**
 * `050` task 2.2 (design D3, spec "Startup validates the relay configuration"):
 * `parseSmtpEmailConfig` reads the relay configuration from the environment and fails
 * closed, each error naming only the offending variable and never its value.
 *
 * ## Production symbols expected
 *
 * `packages/auth/src/identity/email/smtp-email-sender.ts` (design D1):
 * - `parseSmtpEmailConfig(env: Readonly<Record<string, string | undefined>>): SmtpEmailConfig`
 *   returning `{ host, port, username, password, senderAddress }`, `port` being the number
 *   `587` or `465`.
 */
import { describe, expect, it } from 'vitest';

import { createSmtpEmailSender, parseSmtpEmailConfig } from './smtp-email-sender.js';

const VARIABLES = [
  'SMTP_HOST',
  'SMTP_PORT',
  'SMTP_USERNAME',
  'SMTP_PASSWORD',
  'EMAIL_SENDER_ADDRESS',
] as const;
type Variable = (typeof VARIABLES)[number];

const VALID: Readonly<Record<Variable, string>> = {
  SMTP_HOST: 'smtp.relay-vendor.example',
  SMTP_PORT: '587',
  SMTP_USERNAME: 'relay-user@tayzu.example',
  SMTP_PASSWORD: 'p@ss w0rd:;"<>,marker',
  EMAIL_SENDER_ADDRESS: 'DoNotReply@mail.tayzu.example',
};

function envWith(
  overrides: Partial<Record<Variable, string | undefined>>,
): Record<string, string | undefined> {
  return { ...VALID, ...overrides };
}

function errorOf(run: () => unknown): Error {
  try {
    run();
  } catch (error) {
    if (error instanceof Error) return error;
    throw new Error(`parseSmtpEmailConfig threw a non-Error: ${typeof error}`, { cause: error });
  }
  throw new Error('parseSmtpEmailConfig accepted an invalid configuration');
}

/**
 * Every text an error carries: name, message, cause chain and own properties. The stack is
 * left out because its file paths and line numbers can contain a short value such as `25`.
 */
function everythingAbout(error: Error): string {
  const parts: string[] = [];
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current instanceof Error && !seen.has(current)) {
    seen.add(current);
    parts.push(current.name, current.message);
    current = current.cause;
  }
  parts.push(
    JSON.stringify(
      error,
      Object.getOwnPropertyNames(error).filter((key) => key !== 'stack'),
    ),
  );
  return parts.join('\n');
}

/** A 253-character DNS name of 50-character labels. */
const LONGEST_HOST = `${'a'.repeat(50)}.${'b'.repeat(50)}.${'c'.repeat(50)}.${'d'.repeat(50)}.${'e'.repeat(46)}.ex`;
/** 512 bytes in UTF-8 (256 two-byte characters). */
const SECRET_512_BYTES = 'é'.repeat(256);
/** 514 bytes in UTF-8, but only 257 characters. */
const SECRET_514_BYTES = 'é'.repeat(257);

interface InvalidRow {
  readonly name: string;
  readonly variable: Variable;
  /** `undefined` removes the variable. */
  readonly value: string | undefined;
  /** The value, or fragments of it, that must not appear anywhere in the error. */
  readonly secrets: readonly string[];
}

const INVALID: readonly InvalidRow[] = [
  // SMTP_HOST: required, a DNS host name, no scheme, port, path, user info or IP literal.
  { name: 'a missing host', variable: 'SMTP_HOST', value: undefined, secrets: [] },
  { name: 'a blank host', variable: 'SMTP_HOST', value: '   ', secrets: [] },
  {
    name: 'a host with a scheme',
    variable: 'SMTP_HOST',
    value: 'smtps://marker-host.relay.example',
    secrets: ['marker-host'],
  },
  {
    name: 'a host with another scheme',
    variable: 'SMTP_HOST',
    value: 'smtp://marker-host.relay.example',
    secrets: ['marker-host'],
  },
  {
    name: 'a host with a port',
    variable: 'SMTP_HOST',
    value: 'marker-host.relay.example:587',
    secrets: ['marker-host'],
  },
  {
    name: 'a host with a path',
    variable: 'SMTP_HOST',
    value: 'marker-host.relay.example/submit',
    secrets: ['marker-host'],
  },
  {
    name: 'a host with user info',
    variable: 'SMTP_HOST',
    value: 'marker-user@marker-host.relay.example',
    secrets: ['marker-user', 'marker-host'],
  },
  {
    name: 'an IPv4 literal host',
    variable: 'SMTP_HOST',
    value: '198.51.100.73',
    secrets: ['198.51.100.73'],
  },
  {
    name: 'a bracketed IPv4 literal host',
    variable: 'SMTP_HOST',
    value: '[198.51.100.73]',
    secrets: ['198.51.100.73'],
  },
  {
    name: 'an IPv6 literal host',
    variable: 'SMTP_HOST',
    value: '2001:db8::73',
    secrets: ['2001:db8::73'],
  },
  {
    name: 'a bracketed IPv6 literal host',
    variable: 'SMTP_HOST',
    value: '[2001:db8::73]',
    secrets: ['2001:db8::73'],
  },
  {
    name: 'a host without a dot',
    variable: 'SMTP_HOST',
    value: 'markerhostname',
    secrets: ['markerhostname'],
  },
  {
    name: 'a host with an underscore',
    variable: 'SMTP_HOST',
    value: 'marker_host.relay.example',
    secrets: ['marker_host'],
  },
  {
    name: 'a host with a space',
    variable: 'SMTP_HOST',
    value: 'marker host.relay.example',
    secrets: ['marker host'],
  },
  {
    name: 'a host with a line break',
    variable: 'SMTP_HOST',
    value: 'marker-host.relay.example\r\nX-Injected: 1',
    secrets: ['marker-host', 'X-Injected'],
  },
  {
    name: 'a host longer than 253 characters',
    variable: 'SMTP_HOST',
    value: `a${LONGEST_HOST}`,
    secrets: ['a'.repeat(50)],
  },
  // SMTP_PORT: exactly 587 or 465.
  { name: 'a missing port', variable: 'SMTP_PORT', value: undefined, secrets: [] },
  { name: 'a blank port', variable: 'SMTP_PORT', value: ' ', secrets: [] },
  { name: 'port 25', variable: 'SMTP_PORT', value: '25', secrets: ['25'] },
  { name: 'port 2525', variable: 'SMTP_PORT', value: '2525', secrets: ['2525'] },
  { name: 'port 0587', variable: 'SMTP_PORT', value: '0587', secrets: ['0587'] },
  { name: 'port 587.0', variable: 'SMTP_PORT', value: '587.0', secrets: ['587.0'] },
  // The value is a substring of any message that names the allowed ports, so no fragment check.
  { name: 'port 587 with spaces', variable: 'SMTP_PORT', value: ' 587 ', secrets: [] },
  {
    name: 'a port that is not a number',
    variable: 'SMTP_PORT',
    value: 'smtps',
    secrets: ['smtps'],
  },
  // SMTP_USERNAME and SMTP_PASSWORD: non-blank, at most 512 bytes, no CR, LF or NUL.
  ...(['SMTP_USERNAME', 'SMTP_PASSWORD'] as const).flatMap((variable): InvalidRow[] => [
    { name: `a missing ${variable}`, variable, value: undefined, secrets: [] },
    { name: `an empty ${variable}`, variable, value: '', secrets: [] },
    { name: `a blank ${variable}`, variable, value: ' \t ', secrets: [] },
    {
      name: `${variable} with a CR`,
      variable,
      value: 'marker-secret-cr\rAUTH',
      secrets: ['marker-secret-cr'],
    },
    {
      name: `${variable} with an LF`,
      variable,
      value: 'marker-secret-lf\nAUTH',
      secrets: ['marker-secret-lf'],
    },
    {
      name: `${variable} with CRLF`,
      variable,
      value: 'marker-secret-crlf\r\nAUTH',
      secrets: ['marker-secret-crlf'],
    },
    {
      name: `${variable} with a NUL`,
      variable,
      value: 'marker-secret-nul\u0000AUTH',
      secrets: ['marker-secret-nul'],
    },
    {
      name: `${variable} longer than 512 bytes`,
      variable,
      value: SECRET_514_BYTES,
      secrets: ['é'.repeat(16)],
    },
  ]),
  // EMAIL_SENDER_ADDRESS: a single plain address.
  { name: 'a missing sender', variable: 'EMAIL_SENDER_ADDRESS', value: undefined, secrets: [] },
  { name: 'a blank sender', variable: 'EMAIL_SENDER_ADDRESS', value: '  ', secrets: [] },
  {
    name: 'a sender with two comma-separated addresses',
    variable: 'EMAIL_SENDER_ADDRESS',
    value: 'marker-one@mail.tayzu.example,marker-two@mail.tayzu.example',
    secrets: ['marker-one', 'marker-two'],
  },
  {
    name: 'a sender with two semicolon-separated addresses',
    variable: 'EMAIL_SENDER_ADDRESS',
    value: 'marker-one@mail.tayzu.example; marker-two@mail.tayzu.example',
    secrets: ['marker-one', 'marker-two'],
  },
  {
    name: 'a sender with a display name',
    variable: 'EMAIL_SENDER_ADDRESS',
    value: '"Marker Name" <marker-one@mail.tayzu.example>',
    secrets: ['Marker Name', 'marker-one'],
  },
  {
    name: 'a sender without @',
    variable: 'EMAIL_SENDER_ADDRESS',
    value: 'marker-no-at.mail.tayzu.example',
    secrets: ['marker-no-at'],
  },
  {
    name: 'a sender with a line break',
    variable: 'EMAIL_SENDER_ADDRESS',
    value: 'marker-one@mail.tayzu.example\r\nBcc: marker-two@mail.tayzu.example',
    secrets: ['marker-one', 'marker-two'],
  },
];

describe('parseSmtpEmailConfig (050 task 2.2, design D3)', () => {
  it('a valid configuration is returned with the port as a number', () => {
    expect(parseSmtpEmailConfig(envWith({}))).toEqual({
      host: VALID.SMTP_HOST,
      port: 587,
      username: VALID.SMTP_USERNAME,
      password: VALID.SMTP_PASSWORD,
      senderAddress: VALID.EMAIL_SENDER_ADDRESS,
    });
  });

  it('port 465 is accepted', () => {
    expect(parseSmtpEmailConfig(envWith({ SMTP_PORT: '465' })).port).toBe(465);
  });

  it('a 253-character host name is accepted', () => {
    expect(LONGEST_HOST).toHaveLength(253);
    expect(parseSmtpEmailConfig(envWith({ SMTP_HOST: LONGEST_HOST })).host).toBe(LONGEST_HOST);
  });

  it('a username and a password of exactly 512 bytes are accepted', () => {
    expect(Buffer.byteLength(SECRET_512_BYTES, 'utf8')).toBe(512);
    const config = parseSmtpEmailConfig(
      envWith({ SMTP_USERNAME: SECRET_512_BYTES, SMTP_PASSWORD: SECRET_512_BYTES }),
    );
    expect(config.username).toBe(SECRET_512_BYTES);
    expect(config.password).toBe(SECRET_512_BYTES);
  });

  it.each(INVALID)(
    '$name fails, naming only $variable and never the value',
    ({ variable, value, secrets }) => {
      const error = errorOf(() => parseSmtpEmailConfig(envWith({ [variable]: value })));

      expect(error.message).toContain(variable);
      for (const other of VARIABLES.filter((name) => name !== variable)) {
        expect(error.message).not.toContain(other);
      }
      const text = everythingAbout(error);
      for (const secret of secrets) {
        expect(text).not.toContain(secret);
      }
      // The valid values of the other variables never leak either.
      expect(text).not.toContain(VALID.SMTP_PASSWORD);
      expect(text).not.toContain(VALID.SMTP_USERNAME);
    },
  );
});

/**
 * `049` task 5.2 (design D9; spec "The sender address yields a valid host name"): the sender
 * address follows the recipient rule, because the EHLO name is derived from its domain. A
 * domain of one label and an all-numeric domain are left open by the design.
 */
const INVALID_SENDERS: readonly (readonly [string, string])[] = [
  ['an underscore in the domain', 'marker-local@marker_domain.example'],
  ['a label that starts with a hyphen', 'marker-local@-marker-domain.example'],
  ['a label that ends with a hyphen', 'marker-local@marker-domain-.example'],
  ['an empty label', 'marker-local@marker-domain..example'],
  ['a leading dot', 'marker-local@.marker-domain.example'],
  ['a trailing dot', 'marker-local@marker-domain.example.'],
  ['a label of 64 characters', `marker-local@${'a'.repeat(64)}.marker-domain.example`],
  ['a bracketed IP literal', 'marker-local@[192.0.2.10]'],
  ['a port', 'marker-local@marker-domain.example:25'],
  ['an IDN domain in Unicode form', 'marker-local@marker-b\u00fccher.example'],
  ['a homoglyph in the domain', 'marker-local@marker-dom\u0430in.example'],
  ['DEL in the domain', 'marker-local@marker-domain\u007f.example'],
  ['DEL in the local part', 'marker-local\u007f@marker-domain.example'],
  ['a non-ASCII local part', 'marker-local-\u00e9@marker-domain.example'],
];

describe('the sender address rule (049 task 5.2, design D9)', () => {
  it.each(INVALID_SENDERS)(
    'The sender address yields a valid host name: startup refuses %s, naming only the variable',
    (_name, value) => {
      const error = errorOf(() => parseSmtpEmailConfig(envWith({ EMAIL_SENDER_ADDRESS: value })));

      expect(error.message).toContain('EMAIL_SENDER_ADDRESS');
      for (const other of VARIABLES.filter((name) => name !== 'EMAIL_SENDER_ADDRESS')) {
        expect(error.message).not.toContain(other);
      }
      const text = everythingAbout(error);
      expect(text).not.toContain('marker');
      expect(text).not.toContain(value.slice(value.indexOf('@') + 1));
    },
  );

  it.each(['mail.tayzu.example', `${'a'.repeat(63)}.example`, 'xn--bcher-kva.example'])(
    'The sender address yields a valid host name: %s is accepted and is the EHLO name',
    async (domain) => {
      const config = parseSmtpEmailConfig(
        envWith({ EMAIL_SENDER_ADDRESS: `DoNotReply@${domain}` }),
      );
      const names: unknown[] = [];
      const sender = createSmtpEmailSender({
        ...config,
        transportFactory: (options) => {
          names.push(options.name);
          return { sendMail: () => Promise.resolve({}), close: () => undefined };
        },
      });

      await sender.send('person@example.com', { kind: 'AdminAcceptedNotice' });

      expect(names).toEqual([domain]);
    },
  );
});
