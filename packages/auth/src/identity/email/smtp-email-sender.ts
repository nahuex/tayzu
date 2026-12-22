/**
 * The SMTP email adapter behind the `EmailSender` port (`050` design D1, D3, D4 and D5).
 *
 * The relay is any vendor that accepts authenticated submission on 587 (STARTTLS required)
 * or 465 (implicit TLS). One transport is built per message and closed afterwards. The SMTP
 * transcript is never logged, the message carries one recipient and no other header, and
 * every failure becomes the port's fixed `EmailProviderError`.
 */
import { isIP } from 'node:net';

import { createTransport } from 'nodemailer';
import type { SendMailOptions } from 'nodemailer/lib/mailer';
import type { SMTPTransportOptions } from 'nodemailer/lib/smtp-transport';

import { recordIdentityMetric } from '../../telemetry/identity-telemetry.js';
import { emailTemplateName } from './email-template-name.js';
import { renderEmail } from './render-email.js';
import { EmailProviderError, validateRecipient } from './sender.js';
import type { EmailFailureClass, EmailSender } from './sender.js';

/** The counter of failed sends (D5, "Observability contract"); recorded by this adapter only. */
const PROVIDER_FAILURES = 'tayzu.identity.email.provider_failures';

/** Submission ports only (Q5): 587 with STARTTLS required, 465 with implicit TLS. */
export type SmtpPort = 587 | 465;

export interface SmtpEmailConfig {
  readonly host: string;
  readonly port: SmtpPort;
  readonly username: string;
  readonly password: string;
  readonly senderAddress: string;
}

/** The subset of a `nodemailer` transporter the adapter uses, so tests can fake it. */
export interface SmtpTransport {
  sendMail(message: SendMailOptions): Promise<unknown>;
  close(): void;
}

export type SmtpTransportFactory = (options: SMTPTransportOptions) => SmtpTransport;

export interface SmtpEmailSenderOptions extends SmtpEmailConfig {
  /** Defaults to `nodemailer.createTransport`. */
  readonly transportFactory?: SmtpTransportFactory;
  /** Test only (D4, D10): the CA the test relay's certificate chains to. The host never sets it. */
  readonly trustedCertificates?: readonly string[];
}

/** Timeouts in milliseconds (D5, Q7): constants, not configuration. */
const CONNECTION_TIMEOUT_MS = 5_000;
const GREETING_TIMEOUT_MS = 5_000;
const SOCKET_TIMEOUT_MS = 15_000;
const DNS_TIMEOUT_MS = 5_000;
/** The overall deadline of one send, after which the transport is closed (D5). */
const SEND_DEADLINE_MS = 20_000;

const MAX_HOST_LENGTH = 253;
const MAX_SECRET_BYTES = 512;
/** Dot-separated DNS labels of letters, digits and inner hyphens, at least two labels. */
const DNS_HOST_NAME =
  /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

type Env = Readonly<Record<string, string | undefined>>;

function required(env: Env, name: string): string {
  const value = env[name];
  if (value === undefined || value.trim().length === 0) {
    throw new Error(`${name} is required for the SMTP email provider.`);
  }
  return value;
}

function hostName(env: Env, name: string): string {
  const value = required(env, name);
  if (value.length > MAX_HOST_LENGTH || !DNS_HOST_NAME.test(value) || isIP(value) !== 0) {
    throw new Error(`${name} must be a DNS host name without scheme, port, path or IP literal.`);
  }
  return value;
}

function submissionPort(env: Env, name: string): SmtpPort {
  const value = required(env, name);
  if (value === '587') return 587;
  if (value === '465') return 465;
  throw new Error(`${name} must be 587 or 465.`);
}

/** A credential: at most 512 bytes and no CR, LF or NUL, which could split an SMTP command. */
function secret(env: Env, name: string): string {
  const value = required(env, name);
  if (
    Buffer.byteLength(value, 'utf8') > MAX_SECRET_BYTES ||
    value.includes('\r') ||
    value.includes('\n') ||
    value.includes('\0')
  ) {
    throw new Error(`${name} must be at most 512 bytes without line breaks or NUL.`);
  }
  return value;
}

function senderAddress(env: Env, name: string): string {
  const value = required(env, name);
  try {
    return validateRecipient(value);
  } catch {
    // No cause: the error names only the variable (D3).
    throw new Error(`${name} must be a single plain address.`);
  }
}

/** Reads the relay configuration from the environment (D3). Errors name only the variable. */
export function parseSmtpEmailConfig(env: Env): SmtpEmailConfig {
  return {
    host: hostName(env, 'SMTP_HOST'),
    port: submissionPort(env, 'SMTP_PORT'),
    username: secret(env, 'SMTP_USERNAME'),
    password: secret(env, 'SMTP_PASSWORD'),
    senderAddress: senderAddress(env, 'EMAIL_SENDER_ADDRESS'),
  };
}

/** The transport options of D4, D5 and Q19 for one send. */
function transportOptions(options: SmtpEmailSenderOptions): SMTPTransportOptions {
  const tlsPosture: SMTPTransportOptions =
    options.port === 587
      ? { secure: false, requireTLS: true, ignoreTLS: false, opportunisticTLS: false }
      : { secure: true };
  return {
    host: options.host,
    port: options.port,
    ...tlsPosture,
    auth: { user: options.username, pass: options.password },
    // The EHLO name is the sender domain, so the container host name is never disclosed (Q19).
    name: options.senderAddress.slice(options.senderAddress.lastIndexOf('@') + 1),
    tls: {
      minVersion: 'TLSv1.2',
      rejectUnauthorized: true,
      servername: options.host,
      ...(options.trustedCertificates === undefined
        ? {}
        : { ca: [...options.trustedCertificates] }),
    },
    connectionTimeout: CONNECTION_TIMEOUT_MS,
    greetingTimeout: GREETING_TIMEOUT_MS,
    socketTimeout: SOCKET_TIMEOUT_MS,
    dnsTimeout: DNS_TIMEOUT_MS,
    logger: false,
    debug: false,
    disableFileAccess: true,
    disableUrlAccess: true,
  };
}

/**
 * Node TLS certificate and protocol codes that `nodemailer` keeps as `originalCode` on an
 * `ESOCKET` error during an implicit-TLS handshake (D5); `ERR_TLS_*` and `ERR_SSL_*` also count.
 */
const TLS_ORIGINAL_CODES: ReadonlySet<string> = new Set([
  'CERT_CHAIN_TOO_LONG',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'CERT_REJECTED',
  'CERT_REVOKED',
  'CERT_SIGNATURE_FAILURE',
  'CERT_UNTRUSTED',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'EPROTO',
  'ERROR_IN_CERT_NOT_AFTER_FIELD',
  'ERROR_IN_CERT_NOT_BEFORE_FIELD',
  'HOSTNAME_MISMATCH',
  'INVALID_CA',
  'INVALID_PURPOSE',
  'PATH_LENGTH_EXCEEDED',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_DECODE_ISSUER_PUBLIC_KEY',
  'UNABLE_TO_DECRYPT_CERT_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
]);

function isTlsOriginalCode(code: string | undefined): boolean {
  return (
    code !== undefined &&
    (TLS_ORIGINAL_CODES.has(code) || code.startsWith('ERR_TLS_') || code.startsWith('ERR_SSL_'))
  );
}

function stringField(error: Error, name: string): string | undefined {
  const value: unknown = Reflect.get(error, name);
  return typeof value === 'string' ? value : undefined;
}

/**
 * Maps a `nodemailer` failure to a D5 class from `code`, `responseCode`, `originalCode` and
 * `command` only; the message and the reply text are never read.
 */
function classifySmtpFailure(error: unknown): EmailFailureClass {
  if (!(error instanceof Error)) return 'other';
  const code = stringField(error, 'code');
  const originalCode = stringField(error, 'originalCode');
  const command = stringField(error, 'command');
  const responseCode: unknown = Reflect.get(error, 'responseCode');

  if (code === 'EAUTH' || code === 'ENOAUTH') return 'authentication';
  // A refused STARTTLS carries the relay's reply code, but it is a TLS failure.
  if (code === 'ETLS') return 'tls';
  if (typeof responseCode === 'number') {
    const duringAuth = command?.toUpperCase().startsWith('AUTH') === true;
    if (duringAuth) return 'authentication';
    if (responseCode >= 400 && responseCode < 500) return 'transient_rejection';
    if (responseCode >= 500 && responseCode < 600) return 'permanent_rejection';
  }
  switch (code) {
    case 'ETIMEDOUT':
      return 'timeout';
    case 'ESOCKET':
      return isTlsOriginalCode(originalCode) ? 'tls' : 'connection';
    case 'ECONNECTION':
    case 'EDNS':
      return 'connection';
    case 'EENVELOPE':
      return 'permanent_rejection';
    default:
      return 'other';
  }
}

export function createSmtpEmailSender(options: SmtpEmailSenderOptions): EmailSender {
  const transportFactory: SmtpTransportFactory =
    options.transportFactory ?? ((transport) => createTransport(transport));
  const from = options.senderAddress;

  return {
    async send(to, template) {
      const recipient = validateRecipient(to);
      const rendered = renderEmail(template);
      // Aborting makes `nodemailer` close the SMTP connection of this send (D5 deadline).
      const abort = new AbortController();
      const message: SendMailOptions = {
        from,
        to: { address: recipient },
        envelope: { from, to: [recipient] },
        subject: rendered.subject,
        text: rendered.text,
        html: rendered.html,
        xMailer: false,
        signal: abort.signal,
      };
      const transport = transportFactory(transportOptions(options));
      let timer: ReturnType<typeof setTimeout> | undefined;
      // The global `setTimeout`, not `AbortSignal.timeout`, so fake timers can drive it.
      const deadline = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new EmailProviderError('timeout'));
          abort.abort();
        }, SEND_DEADLINE_MS);
      });
      const sending = transport.sendMail(message).then(
        () => undefined,
        (error: unknown) => {
          throw new EmailProviderError(classifySmtpFailure(error));
        },
      );
      try {
        await Promise.race([sending, deadline]);
      } catch (error) {
        // One point per failed send, with the template and class only (D5, Q9).
        if (error instanceof EmailProviderError) {
          recordIdentityMetric(PROVIDER_FAILURES, 1, {
            'tayzu.identity.email.template': emailTemplateName(template.kind),
            'tayzu.identity.email.failure_class': error.failureClass,
          });
        }
        throw error;
      } finally {
        clearTimeout(timer);
        transport.close();
      }
    },
  };
}
