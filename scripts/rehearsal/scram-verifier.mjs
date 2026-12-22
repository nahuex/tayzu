/**
 * Prints the SCRAM-SHA-256 verifier of a password (049 design D11, Q29; RFC 5802, RFC 7677).
 *
 *   node scripts/rehearsal/scram-verifier.mjs <VARIABLE>
 *
 * The argument is the name of the environment variable that holds the password, never the
 * password. PostgreSQL stores the verifier as it is, so the server never receives the password
 * in clear. Give it a random password: a weak one can be guessed from its verifier.
 */
import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';

/** PostgreSQL's own defaults. */
const ITERATIONS = 4096;
const SALT_BYTES = 16;

function fail(message) {
  console.error(`scram-verifier: ${message}`);
  process.exit(1);
}

const [variable = '', ...others] = process.argv.slice(2);
// The argument is not repeated: it could be a password pasted by mistake.
if (others.length > 0 || !/^[A-Z][A-Z0-9_]*$/.test(variable)) {
  fail('give the name of one environment variable, in capital letters');
}
const password = process.env[variable] ?? '';
if (password === '') fail(`${variable} is missing or empty`);
// PostgreSQL normalizes other characters (SASLprep), so their verifier would not match.
if (!/^[ -~]+$/.test(password)) fail(`${variable} must hold printable ASCII characters only`);

const salt = randomBytes(SALT_BYTES);
const salted = pbkdf2Sync(password, salt, ITERATIONS, 32, 'sha256');
const hmac = (label) => createHmac('sha256', salted).update(label).digest();
const storedKey = createHash('sha256').update(hmac('Client Key')).digest('base64');
const serverKey = hmac('Server Key').toString('base64');

console.log(`SCRAM-SHA-256$${ITERATIONS}:${salt.toString('base64')}$${storedKey}:${serverKey}`);
