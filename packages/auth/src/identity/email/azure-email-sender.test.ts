import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';

import type { EmailClient } from '@azure/communication-email';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createAzureCommunicationEmailSender,
  EmailProviderError,
  parseAzureEmailConfig,
} from './azure-communication-email.js';
import type { AcsEmailClient, AcsEmailMessage } from './azure-communication-email.js';
import { InvalidRecipientError } from './sender.js';

/**
 * `043` task 6.4 (design D5, Q28): the Azure Communication Services adapter.
 * No test here touches the network: the ACS client is always a stub, and the real
 * `EmailClient` is replaced by a recording fake.
 * Scenario: "The email provider's failure never leaks".
 *
 * `048` task 11.2 (design D13, Q13, Q34): the adapter is built from `ACS_ENDPOINT` and a
 * token credential its host injects, typed from `EmailClient`'s own constructor; it never
 * reads `ACS_CONNECTION_STRING`. Scenario: "The real sender uses a token credential".
 *
 * Production symbols expected: `parseAzureEmailConfig(env)` returns exactly
 * `{ endpoint, senderAddress }` from `ACS_ENDPOINT` (an absolute `https` URL) and
 * `EMAIL_SENDER_ADDRESS`; `createAzureCommunicationEmailSender({ endpoint, credential,
 * senderAddress })` builds `new EmailClient(endpoint, credential)`.
 */

/** The fake `EmailClient`: it records each construction and each message, and sends nothing. */
const acs = vi.hoisted(() => ({
  constructed: [] as unknown[][],
  sent: [] as unknown[],
}));

vi.mock('@azure/communication-email', () => ({
  EmailClient: class {
    constructor(...args: unknown[]) {
      acs.constructed.push(args);
    }

    beginSend(message: unknown) {
      acs.sent.push(message);
      return Promise.resolve({
        pollUntilDone: () => Promise.resolve({ id: 'op-fake', status: 'Succeeded' }),
      });
    }
  },
}));

type AcsCredential = ConstructorParameters<typeof EmailClient>[1];

/** A stub token credential that counts its token requests and never issues one. */
function stubCredential(): {
  readonly credential: AcsCredential;
  readonly tokenRequests: () => number;
} {
  let requests = 0;
  const credential: AcsCredential = {
    getToken: () => {
      requests += 1;
      return Promise.reject(new Error('stub credential: no token in tests'));
    },
  };
  return { credential, tokenRequests: () => requests };
}

/** An environment that records every variable name read from it, through any trap. */
function recordingEnv(values: Record<string, string>): {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly read: Set<string>;
} {
  const read = new Set<string>();
  const target: Record<string, string | undefined> = { ...values };
  const env = new Proxy(target, {
    get(object, key, receiver) {
      if (typeof key === 'string') read.add(key);
      return Reflect.get(object, key, receiver) as unknown;
    },
    has(object, key) {
      if (typeof key === 'string') read.add(key);
      return Reflect.has(object, key);
    },
    getOwnPropertyDescriptor(object, key) {
      if (typeof key === 'string') read.add(key);
      return Reflect.getOwnPropertyDescriptor(object, key);
    },
  });
  return { env, read };
}

const ACCESS_KEY = Buffer.from('acs-'.repeat(8)).toString('base64');
const CONNECTION_STRING = `endpoint=https://acs-test.communication.azure.com/;accesskey=${ACCESS_KEY}`;
const ENDPOINT = 'https://acs-test.communication.azure.com/';
const SENDER = 'DoNotReply@mail.tayzu.example';
const RECIPIENT = 'marker-recipient@example.com';
const LINK = 'https://app.example.test/accept-invitation#invitation=abc&token=def';

interface StubClient extends AcsEmailClient {
  readonly messages: AcsEmailMessage[];
}

/** A stub whose poller completes with a Succeeded result. */
function succeedingClient(): StubClient {
  const messages: AcsEmailMessage[] = [];
  return {
    messages,
    beginSend(message) {
      messages.push(message);
      return Promise.resolve({
        pollUntilDone: () => Promise.resolve({ id: 'op-1', status: 'Succeeded' }),
      });
    },
  };
}

function failingClient(error: unknown): AcsEmailClient {
  return {
    beginSend: () => Promise.reject(error instanceof Error ? error : new Error('unreachable')),
  };
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  return undefined;
}

function everythingAbout(error: unknown): string {
  const parts: string[] = [];
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current instanceof Error && !seen.has(current)) {
    seen.add(current);
    parts.push(current.name, current.message, current.stack ?? '');
    current = current.cause;
  }
  parts.push(JSON.stringify(error, Object.getOwnPropertyNames(error)));
  return parts.join('\n');
}

beforeEach(() => {
  acs.constructed.length = 0;
  acs.sent.length = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('parseAzureEmailConfig: construction and config parsing', () => {
  it('reads the endpoint and the sender address from the environment, and nothing else', () => {
    const config = parseAzureEmailConfig({ ACS_ENDPOINT: ENDPOINT, EMAIL_SENDER_ADDRESS: SENDER });
    expect(config.endpoint).toBe(ENDPOINT);
    expect(config.senderAddress).toBe(SENDER);
    expect(Object.keys(config).sort()).toEqual(['endpoint', 'senderAddress']);
  });

  it('fails closed when the endpoint is missing or blank, naming only ACS_ENDPOINT', () => {
    for (const value of [undefined, '', '   ']) {
      const env = { ACS_ENDPOINT: value, EMAIL_SENDER_ADDRESS: SENDER };
      expect(() => parseAzureEmailConfig(env)).toThrow(/ACS_ENDPOINT/);
    }
  });

  it('fails closed when the endpoint is not an absolute https URL, without echoing it', () => {
    for (const value of [
      'http://marker-endpoint.communication.azure.com/',
      'marker-endpoint.communication.azure.com',
      'ftp://marker-endpoint.communication.azure.com/',
      'not a marker-endpoint url',
    ]) {
      let message = '';
      try {
        parseAzureEmailConfig({ ACS_ENDPOINT: value, EMAIL_SENDER_ADDRESS: SENDER });
      } catch (error) {
        message = everythingAbout(error);
      }
      expect(message, value).toContain('ACS_ENDPOINT');
      expect(message, value).not.toContain('marker-endpoint');
    }
  });

  it('fails closed when the sender address is missing or blank', () => {
    for (const value of [undefined, '', '   ']) {
      const env = { ACS_ENDPOINT: ENDPOINT, EMAIL_SENDER_ADDRESS: value };
      expect(() => parseAzureEmailConfig(env)).toThrow();
    }
  });

  it('refuses a configuration that has only the retired connection string, without echoing it', () => {
    let message = '';
    try {
      parseAzureEmailConfig({
        ACS_CONNECTION_STRING: CONNECTION_STRING,
        EMAIL_SENDER_ADDRESS: SENDER,
      });
    } catch (error) {
      message = everythingAbout(error);
    }
    expect(message).toContain('ACS_ENDPOINT');
    expect(message).not.toContain(ACCESS_KEY);
    expect(message).not.toContain('accesskey');
  });

  it('never reads ACS_CONNECTION_STRING, even when it is set beside the endpoint', () => {
    const { env, read } = recordingEnv({
      ACS_ENDPOINT: ENDPOINT,
      EMAIL_SENDER_ADDRESS: SENDER,
      ACS_CONNECTION_STRING: CONNECTION_STRING,
    });

    const config = parseAzureEmailConfig(env);

    expect(read.has('ACS_CONNECTION_STRING')).toBe(false);
    expect(read.has('ACS_ENDPOINT')).toBe(true);
    expect(JSON.stringify(config)).not.toContain(ACCESS_KEY);
  });
});

describe('The real sender uses a token credential', () => {
  it('builds the provider client with the endpoint and the injected credential, and reads no connection string', async () => {
    // GIVEN the real email provider is selected with an endpoint and a sender address
    const { env, read } = recordingEnv({
      ACS_ENDPOINT: ENDPOINT,
      EMAIL_SENDER_ADDRESS: SENDER,
      ACS_CONNECTION_STRING: CONNECTION_STRING,
    });
    const { credential, tokenRequests } = stubCredential();
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const sender = createAzureCommunicationEmailSender({
      ...parseAzureEmailConfig(env),
      credential,
    });

    // WHEN an invitation email is sent
    await sender.send(RECIPIENT, { kind: 'InvitationEmail', link: LINK, expiryText: '48 hours' });

    // THEN the provider client is built with the endpoint and the injected token credential
    expect(acs.constructed).toHaveLength(1);
    const args = acs.constructed[0] ?? [];
    expect(args[0]).toBe(ENDPOINT);
    expect(args[1]).toBe(credential);
    expect(JSON.stringify(args.slice(2))).not.toContain('accesskey');
    // AND no connection string is read
    expect(read.has('ACS_CONNECTION_STRING')).toBe(false);
    // AND the message reached that client, with nothing on the network
    expect(acs.sent).toHaveLength(1);
    const message = acs.sent[0] as AcsEmailMessage;
    expect(message.senderAddress).toBe(SENDER);
    expect(message.recipients.to).toEqual([{ address: RECIPIENT }]);
    expect(message.disableUserEngagementTracking).toBe(true);
    expect(message.content.plainText).toContain(LINK);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(tokenRequests()).toBe(0);
  });
});

describe('createAzureCommunicationEmailSender', () => {
  it('constructs without any network call and without sending anything', () => {
    const client = succeedingClient();
    const beginSend = vi.spyOn(client, 'beginSend');
    const sender = createAzureCommunicationEmailSender({ senderAddress: SENDER, client });
    expect(typeof sender.send).toBe('function');
    expect(beginSend).not.toHaveBeenCalled();
  });

  it('constructs from the endpoint and an injected credential, with no network call and no token request', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const { credential, tokenRequests } = stubCredential();
    const sender = createAzureCommunicationEmailSender({
      senderAddress: SENDER,
      endpoint: ENDPOINT,
      credential,
    });
    expect(typeof sender.send).toBe('function');
    expect(acs.constructed).toEqual([[ENDPOINT, credential]]);
    expect(acs.sent).toHaveLength(0);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(tokenRequests()).toBe(0);
  });

  it('sends the invitation with user-engagement tracking disabled', async () => {
    const client = succeedingClient();
    const sender = createAzureCommunicationEmailSender({ senderAddress: SENDER, client });
    await sender.send(RECIPIENT, { kind: 'InvitationEmail', link: LINK, expiryText: '48 hours' });

    expect(client.messages).toHaveLength(1);
    const message = client.messages[0];
    expect(message?.disableUserEngagementTracking).toBe(true);
  });

  it('sends with no Reply-To, in any form', async () => {
    const client = succeedingClient();
    const sender = createAzureCommunicationEmailSender({ senderAddress: SENDER, client });
    await sender.send(RECIPIENT, { kind: 'InvitationEmail', link: LINK, expiryText: '48 hours' });
    await sender.send(RECIPIENT, { kind: 'AdminAcceptedNotice' });

    expect(client.messages).toHaveLength(2);
    for (const message of client.messages) {
      expect(message.replyTo === undefined || message.replyTo.length === 0).toBe(true);
      const headerNames = Object.keys(message.headers ?? {}).map((name) => name.toLowerCase());
      expect(headerNames).not.toContain('reply-to');
    }
  });

  it('sends to exactly one recipient, with no CC, BCC or attachment', async () => {
    const client = succeedingClient();
    const sender = createAzureCommunicationEmailSender({ senderAddress: SENDER, client });
    await sender.send(RECIPIENT, { kind: 'InvitationEmail', link: LINK, expiryText: '48 hours' });

    const message = client.messages[0];
    expect(message?.senderAddress).toBe(SENDER);
    expect(message?.recipients.to).toEqual([{ address: RECIPIENT }]);
    expect(message?.recipients.cc ?? []).toHaveLength(0);
    expect(message?.recipients.bCC ?? []).toHaveLength(0);
    expect(message?.attachments ?? []).toHaveLength(0);
  });

  it('renders the fixed invitation template, with the link in both bodies and no tracking wrapper', async () => {
    const client = succeedingClient();
    const sender = createAzureCommunicationEmailSender({ senderAddress: SENDER, client });
    await sender.send(RECIPIENT, { kind: 'InvitationEmail', link: LINK, expiryText: '48 hours' });

    const content = client.messages[0]?.content;
    expect(content?.subject).toBe('You have been invited to join Tayzu');
    expect(content?.plainText).toContain(LINK);
    expect(content?.html).toContain('#invitation=abc&amp;token=def');
  });

  it('sends the admin-accepted notice with no link', async () => {
    const client = succeedingClient();
    const sender = createAzureCommunicationEmailSender({ senderAddress: SENDER, client });
    await sender.send(RECIPIENT, { kind: 'AdminAcceptedNotice' });

    const content = client.messages[0]?.content;
    expect(content?.subject.length).toBeGreaterThan(0);
    expect(`${content?.plainText ?? ''}${content?.html ?? ''}`).not.toMatch(/https?:\/\//);
  });

  it('refuses an injected recipient before calling the client', async () => {
    const client = succeedingClient();
    const sender = createAzureCommunicationEmailSender({ senderAddress: SENDER, client });
    const error = await rejectionOf(
      sender.send(`${RECIPIENT}\nBcc: attacker@example.com`, { kind: 'AdminAcceptedNotice' }),
    );
    expect(error).toBeInstanceOf(InvalidRecipientError);
    expect(client.messages).toHaveLength(0);
  });
});

describe("The email provider's failure never leaks", () => {
  it('sanitizes a send failure whose error contains the recipient address', async () => {
    const leaky = new Error(`Invalid recipient ${RECIPIENT}: mailbox unavailable`);
    const sender = createAzureCommunicationEmailSender({
      senderAddress: SENDER,
      client: failingClient(leaky),
    });

    const error = await rejectionOf(
      sender.send(RECIPIENT, { kind: 'InvitationEmail', link: LINK, expiryText: '48 hours' }),
    );

    expect(error).toBeInstanceOf(EmailProviderError);
    const text = everythingAbout(error);
    expect(text).not.toContain(RECIPIENT);
    expect(text).not.toContain('marker-recipient');
    expect(text).not.toContain('token=def');
    expect((error as Error).cause).toBeUndefined();
  });

  it('sanitizes a failure raised while polling for the result', async () => {
    const client: AcsEmailClient = {
      beginSend: () =>
        Promise.resolve({
          pollUntilDone: () => Promise.reject(new Error(`Delivery to ${RECIPIENT} failed`)),
        }),
    };
    const sender = createAzureCommunicationEmailSender({ senderAddress: SENDER, client });

    const error = await rejectionOf(sender.send(RECIPIENT, { kind: 'AdminAcceptedNotice' }));

    expect(error).toBeInstanceOf(EmailProviderError);
    expect(everythingAbout(error)).not.toContain('marker-recipient');
  });

  it('sanitizes a Failed result whose error details contain the recipient address', async () => {
    const client: AcsEmailClient = {
      beginSend: () =>
        Promise.resolve({
          pollUntilDone: () =>
            Promise.resolve({
              id: 'op-2',
              status: 'Failed',
              error: { code: 'BadRecipient', message: `Cannot deliver to ${RECIPIENT}` },
            }),
        }),
    };
    const sender = createAzureCommunicationEmailSender({ senderAddress: SENDER, client });

    const error = await rejectionOf(sender.send(RECIPIENT, { kind: 'AdminAcceptedNotice' }));

    expect(error).toBeInstanceOf(EmailProviderError);
    expect(everythingAbout(error)).not.toContain('marker-recipient');
  });

  it('writes the address nowhere on the console while failing', async () => {
    const spies = [
      vi.spyOn(console, 'log'),
      vi.spyOn(console, 'error'),
      vi.spyOn(console, 'warn'),
      vi.spyOn(console, 'info'),
      vi.spyOn(console, 'debug'),
    ];
    const sender = createAzureCommunicationEmailSender({
      senderAddress: SENDER,
      client: failingClient(new Error(`bounce for ${RECIPIENT}`)),
    });

    await rejectionOf(sender.send(RECIPIENT, { kind: 'AdminAcceptedNotice' }));

    for (const spy of spies) {
      expect(JSON.stringify(spy.mock.calls)).not.toContain('marker-recipient');
    }
  });
});

/**
 * `048` task 11.2 (design D13, Q34): `@tayzu/auth` keeps no file that reads the retired
 * connection string, and the manual smoke script has moved to `apps/api/scripts/`. Tests
 * (the refusal tests) are the only files allowed to name the variable; comment lines are
 * prose, not reads.
 */
describe('@tayzu/auth reads no ACS connection string', () => {
  const PACKAGE_ROOT = resolve(import.meta.dirname, '../../..');

  function sourceFiles(dir: string): string[] {
    const out: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'dist') continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) out.push(...sourceFiles(full));
      else if (/\.(ts|tsx|js|mjs|cjs|mts|cts|json)$/.test(entry.name)) out.push(full);
    }
    return out;
  }

  function isTestFile(path: string): boolean {
    return (
      /\.test\.[cm]?[tj]sx?$/.test(path) ||
      path.split(sep).includes('__fixtures__') ||
      path.split(sep).includes('__tests__')
    );
  }

  function codeOf(path: string): string {
    return readFileSync(path, 'utf8')
      .split('\n')
      .filter((line) => {
        const t = line.trimStart();
        return !(t.startsWith('*') || t.startsWith('//') || t.startsWith('/*'));
      })
      .join('\n');
  }

  it('no source or script file under packages/auth/ reads ACS_CONNECTION_STRING', () => {
    const files = sourceFiles(PACKAGE_ROOT).filter((file) => !isTestFile(file));
    expect(files.length).toBeGreaterThan(0);
    const offenders = files
      .filter((file) => codeOf(file).includes('ACS_CONNECTION_STRING'))
      .map((file) => file.slice(PACKAGE_ROOT.length + 1));
    expect(offenders).toEqual([]);
  });

  it('the manual smoke script no longer lives in packages/auth/scripts/', () => {
    expect(existsSync(resolve(PACKAGE_ROOT, 'scripts/acs-email-smoke.ts'))).toBe(false);
  });
});
