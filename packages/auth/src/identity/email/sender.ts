/**
 * The outbound email sender port and its providers (`043` design D5).
 *
 * The port takes exactly one recipient and has no CC, BCC or attachment field.
 */

/** Maximum length of an email address (RFC 5321). */
const MAX_ADDRESS_LENGTH = 254;

/** One local part, one `@`, one domain: no whitespace, quotes, angle brackets or list separators. */
const PLAIN_ADDRESS = /^[^\s@<>,;"]+@[^\s@<>,;"]+$/;

/**
 * The closed union of fixed templates; `045` adds `OrgDeletionNotice` and `048` (design D14)
 * the pre-purge warning `OrgPurgeWarningNotice`.
 */
export type EmailTemplate =
  | { readonly kind: 'InvitationEmail'; readonly link: string; readonly expiryText: string }
  | { readonly kind: 'AdminAcceptedNotice' }
  | { readonly kind: 'PasswordResetEmail'; readonly link: string; readonly expiryText: string }
  | { readonly kind: 'PasswordChangedNotice' }
  | { readonly kind: 'MfaChangedNotice' }
  | { readonly kind: 'MfaResetNotice' }
  | { readonly kind: 'AccountCreatedNotice' }
  | { readonly kind: 'OrgDeletionNotice'; readonly purgeDate: string }
  | { readonly kind: 'OrgPurgeWarningNotice'; readonly purgeDate: string };

export interface EmailSender {
  send(to: string, template: EmailTemplate): Promise<void>;
}

/** Raised for an address that is not a single plain address. The message never echoes it. */
export class InvalidRecipientError extends Error {
  constructor() {
    super('The email recipient is not a single plain address.');
    this.name = 'InvalidRecipientError';
  }
}

/**
 * The closed failure classes of `050` design D5 (Q8). Only the class leaves the adapter as
 * detail; it is derived from the provider error's codes, never from its message.
 */
export type EmailFailureClass =
  | 'timeout'
  | 'connection'
  | 'transient_rejection'
  | 'tls'
  | 'authentication'
  | 'permanent_rejection'
  | 'other';

/** Whether each class could succeed on a later attempt (the D5 class table). */
const RETRYABLE_CLASSES: ReadonlySet<EmailFailureClass> = new Set([
  'timeout',
  'connection',
  'transient_rejection',
]);

/**
 * Raised for any provider failure (`050` design D1 and D5, Resolved decision Q20). The message
 * is fixed and there is no cause, so no address, reply text or credential leaves the adapter.
 */
export class EmailProviderError extends Error {
  /** One of the closed classes of D5. */
  readonly failureClass: EmailFailureClass;
  /** Whether a later attempt could succeed; the adapter itself never retries. */
  readonly retryable: boolean;

  constructor(failureClass: EmailFailureClass) {
    super('The email provider failed to send the message.');
    this.name = 'EmailProviderError';
    this.failureClass = failureClass;
    this.retryable = RETRYABLE_CLASSES.has(failureClass);
  }
}

/** True when the value holds a C0 control character, NUL included (`050` Q26). */
function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    if (value.charCodeAt(index) < 0x20) return true;
  }
  return false;
}

/** Returns the address unchanged when it is a single plain address, else throws. */
export function validateRecipient(address: string): string {
  if (
    address.length === 0 ||
    address.length > MAX_ADDRESS_LENGTH ||
    hasControlCharacter(address) ||
    !PLAIN_ADDRESS.test(address)
  ) {
    throw new InvalidRecipientError();
  }
  return address;
}

export interface RecordedEmail {
  readonly to: string;
  readonly template: EmailTemplate;
}

export interface RecordingEmailSender extends EmailSender {
  readonly sent: readonly RecordedEmail[];
}

/** A fake that validates the recipient like a real sender and records each message. */
export function createRecordingEmailSender(): RecordingEmailSender {
  const sent: RecordedEmail[] = [];
  return {
    sent,
    // eslint-disable-next-line @typescript-eslint/require-await -- the port is async; the fake has nothing to await
    async send(to, template) {
      sent.push({ to: validateRecipient(to), template });
    },
  };
}
