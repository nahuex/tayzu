import { readFileSync } from 'node:fs';
import { connect as netConnect, type Socket } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import { afterEach, describe, expect, it } from 'vitest';
import { smtpTestCerts, startSmtpTestRelay, type SmtpTestRelay } from './smtp-test-relay.js';

/** Reads complete SMTP replies (a final `NNN ` line) from a socket. */
function replyReader(socket: Socket): () => Promise<string> {
  let buffer = '';
  let waiter: (() => void) | undefined;
  socket.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8');
    waiter?.();
  });
  return () =>
    new Promise<string>((resolve, reject) => {
      const check = (): void => {
        const match = /^\d{3} .*\r\n/m.exec(buffer);
        if (match === null) return;
        const end = match.index + match[0].length;
        const reply = buffer.slice(0, end);
        buffer = buffer.slice(end);
        waiter = undefined;
        socket.off('error', reject);
        resolve(reply);
      };
      waiter = check;
      socket.once('error', reject);
      check();
    });
}

async function command(socket: Socket, read: () => Promise<string>, line: string): Promise<string> {
  socket.write(`${line}\r\n`);
  return read();
}

describe('smtp test relay', () => {
  let relay: SmtpTestRelay | undefined;

  afterEach(async () => {
    await relay?.close();
    relay = undefined;
  });

  it('a raw TLS client upgrades and the relay records one message', async () => {
    relay = await startSmtpTestRelay({ mode: 'starttls' });
    const certs = smtpTestCerts();

    const plain = netConnect(relay.port, relay.host);
    const readPlain = replyReader(plain);
    expect(await readPlain()).toMatch(/^220 /);
    const ehlo = await command(plain, readPlain, 'EHLO client.test');
    expect(ehlo).toMatch(/^250[- ]STARTTLS\r$/m);
    expect(await command(plain, readPlain, 'STARTTLS')).toMatch(/^220 /);
    plain.removeAllListeners('data');

    const secure = tlsConnect({
      socket: plain,
      servername: 'localhost',
      ca: readFileSync(certs.caCert),
      rejectUnauthorized: true,
      minVersion: 'TLSv1.2',
    });
    await new Promise<void>((resolve, reject) => {
      secure.once('secureConnect', resolve);
      secure.once('error', reject);
    });
    expect(secure.authorized).toBe(true);

    const read = replyReader(secure);
    expect(await command(secure, read, 'EHLO client.test')).toMatch(/^250 /m);
    expect(await command(secure, read, 'MAIL FROM:<sender@mail.example.test>')).toMatch(/^250 /);
    expect(await command(secure, read, 'RCPT TO:<recipient@example.test>')).toMatch(/^250 /);
    expect(await command(secure, read, 'DATA')).toMatch(/^354 /);
    const accepted = await command(
      secure,
      read,
      'Subject: relay self-test\r\n\r\nHello from the self-test.\r\n.',
    );
    expect(accepted).toMatch(/^250 /);
    await command(secure, read, 'QUIT');
    secure.end();

    expect(relay.messages).toHaveLength(1);
    expect(relay.messages[0]?.mailFrom).toBe('sender@mail.example.test');
    expect(relay.messages[0]?.rcptTo).toEqual(['recipient@example.test']);
    expect(relay.messages[0]?.raw).toContain('Hello from the self-test.');
    expect(relay.commands.map((line) => line.split(' ')[0]?.toUpperCase())).toEqual([
      'EHLO',
      'STARTTLS',
      'EHLO',
      'MAIL',
      'RCPT',
      'DATA',
      'QUIT',
    ]);
  });

  it('a silent relay accepts the connection and never greets', async () => {
    relay = await startSmtpTestRelay({ mode: 'silent' });
    const socket = netConnect(relay.port, relay.host);
    const received: string[] = [];
    socket.on('data', (chunk: Buffer) => received.push(chunk.toString('utf8')));
    await new Promise<void>((resolve) => socket.once('connect', resolve));
    await new Promise<void>((resolve) => setTimeout(resolve, 200));
    socket.destroy();

    expect(relay.connections).toBe(1);
    expect(received).toEqual([]);
  });
});
