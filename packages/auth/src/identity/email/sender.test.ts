/**
 * `049` task 5.1 (design D9, `050` Q31 G4; spec "Outbound email accepts only plain ASCII
 * addresses"): the recipient rule of `sender.ts`. The local part is printable ASCII without
 * spaces and the domain is made of DNS labels. The rest of the port is covered by
 * `email-sender.test.ts`.
 *
 * Left open by the design, so not asserted: a domain of one label, and an all-numeric domain.
 */
import { describe, expect, it } from 'vitest';

import { InvalidRecipientError, validateRecipient } from './sender.js';
import { createSmtpEmailSender } from './smtp-email-sender.js';

const FIXED_MESSAGE = 'The email recipient is not a single plain address.';

/** Every refused address carries this marker, so an echo in the error cannot hide. */
const MARKER = 'z8qv';

interface Row {
  readonly name: string;
  readonly address: string;
}

const NON_ASCII_OR_DEL: readonly Row[] = [
  { name: 'DEL in the local part', address: 'z8qv\u007fuser@example.com' },
  { name: 'DEL at the start', address: '\u007fz8qv@example.com' },
  { name: 'DEL in the domain', address: 'z8qv@exam\u007fple.com' },
  { name: 'DEL at the end', address: 'z8qv@example.com\u007f' },
  { name: 'the first C1 control (U+0080)', address: 'z8qv\u0080@example.com' },
  { name: 'NEL (U+0085)', address: 'z8qv@example.com\u0085' },
  { name: 'the last C1 control (U+009F)', address: 'z8qv\u009f@example.com' },
  { name: 'an accented local part', address: 'z8qv-jos\u00e9@example.com' },
  { name: 'a combining accent', address: 'z8qv-jose\u0301@example.com' },
  { name: 'a Cyrillic homoglyph in the local part', address: 'z8qv-\u0430dmin@example.com' },
  { name: 'a Cyrillic homoglyph in the domain', address: 'z8qv@ex\u0430mple.com' },
  // U+212A and U+017F fold to `k` and `s` under a case-insensitive Unicode match.
  { name: 'a Kelvin sign in the domain', address: 'z8qv@ban\u212a.example' },
  { name: 'a long s in the domain', address: 'z8qv@\u017fafe.example' },
  { name: 'an IDN domain in Unicode form', address: 'z8qv@b\u00fccher.example' },
  { name: 'a non-ASCII top-level label', address: 'z8qv@example.\u4e2d\u56fd' },
  { name: 'an ideographic full stop in the domain', address: 'z8qv@example\u3002com' },
  { name: 'a zero-width space', address: 'z8qv\u200b@example.com' },
  { name: 'a right-to-left override', address: 'z8qv\u202e@example.com' },
  { name: 'an emoji', address: 'z8qv\u{1f600}@example.com' },
  { name: 'a lone surrogate', address: 'z8qv\ud83d@example.com' },
];

const INVALID_DOMAIN: readonly Row[] = [
  { name: 'a label of 64 characters', address: `z8qv@${'a'.repeat(64)}.example` },
  { name: 'a label that starts with a hyphen', address: 'z8qv@-example.com' },
  { name: 'a label that ends with a hyphen', address: 'z8qv@example-.com' },
  { name: 'an empty label', address: 'z8qv@example..com' },
  { name: 'a leading dot', address: 'z8qv@.example.com' },
  { name: 'a trailing dot', address: 'z8qv@example.com.' },
  { name: 'an underscore', address: 'z8qv@exam_ple.com' },
  { name: 'a slash', address: 'z8qv@example.com/path' },
  { name: 'a port', address: 'z8qv@example.com:25' },
  { name: 'a bracketed IP literal', address: 'z8qv@[192.0.2.10]' },
];

const ACCEPTED: readonly Row[] = [
  { name: 'a plain address', address: 'person@example.com' },
  { name: 'upper case', address: 'DoNotReply@Mail.Example.COM' },
  { name: 'dots, a plus tag and a hyphen', address: 'first.last+tag-1@example.com' },
  { name: 'an apostrophe', address: "o'brien@example.com" },
  {
    name: 'every atom symbol, from `!` to `~` at the ends of printable ASCII',
    address: "!#$%&'*+-/=?^_`{|}~@example.com",
  },
  { name: 'one-character parts', address: 'a@b.co' },
  { name: 'a subdomain with inner hyphens and digits', address: 'a@mx-1.eu--west.3com.example' },
  { name: 'an IDN domain in its ASCII form', address: 'a@xn--bcher-kva.example' },
  { name: 'a label of 63 characters', address: `a@${'b'.repeat(63)}.example` },
];

/** Sends through the SMTP adapter with a fake transport and counts the transports built. */
async function sendTo(address: string): Promise<{ outcome: unknown; transports: number }> {
  let transports = 0;
  const sender = createSmtpEmailSender({
    host: 'smtp.relay-vendor.example',
    port: 587,
    username: 'relay-user',
    password: 'relay-password-marker',
    senderAddress: 'DoNotReply@mail.tayzu.example',
    transportFactory: () => {
      transports += 1;
      return { sendMail: () => Promise.resolve({}), close: () => undefined };
    },
  });
  const outcome: unknown = await sender.send(address, { kind: 'AdminAcceptedNotice' }).then(
    () => 'sent',
    (error: unknown) => error,
  );
  return { outcome, transports };
}

async function expectRefused(address: string): Promise<void> {
  expect(address).toContain(MARKER);
  expect(() => validateRecipient(address)).toThrow(InvalidRecipientError);

  const { outcome, transports } = await sendTo(address);
  expect(outcome).toBeInstanceOf(InvalidRecipientError);
  expect(transports).toBe(0);
  const error = outcome as InvalidRecipientError;
  // The fixed message is the whole detail, so the address is nowhere in the error.
  expect(error.message).toBe(FIXED_MESSAGE);
  expect(error.cause).toBeUndefined();
  expect(JSON.stringify(error, Object.getOwnPropertyNames(error))).not.toContain(MARKER);
}

describe('the recipient address rule (049 task 5.1, design D9)', () => {
  it.each(NON_ASCII_OR_DEL)(
    'A non-ASCII or DEL recipient is refused: $name',
    async ({ address }) => {
      await expectRefused(address);
    },
  );

  it.each(INVALID_DOMAIN)(
    'a recipient whose domain is not made of DNS labels is refused: $name',
    async ({ address }) => {
      await expectRefused(address);
    },
  );

  it('every C0 control character, the space and DEL are refused in both parts', () => {
    for (const code of [...Array.from({ length: 0x21 }, (_, index) => index), 0x7f]) {
      const character = String.fromCharCode(code);
      for (const address of [`a${character}b@example.com`, `a@exam${character}ple.com`]) {
        expect(() => validateRecipient(address), `code ${String(code)}`).toThrow(
          InvalidRecipientError,
        );
      }
    }
  });

  it.each(ACCEPTED)('an ordinary address is still accepted: $name', async ({ address }) => {
    expect(validateRecipient(address)).toBe(address);
    expect(await sendTo(address)).toEqual({ outcome: 'sent', transports: 1 });
  });
});
