import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createAuth } from './auth.mjs';

// Explicit operator-only CLI. Never register this as an HTTP route or ship a default password.
const { MOIMIN_QA_EMAIL: email, MOIMIN_QA_PASSWORD: password, MOIMIN_QA_NAME: displayName } = process.env;
delete process.env.MOIMIN_QA_PASSWORD;
if (!email || !password || !displayName || !email.toLowerCase().endsWith('.test')) {
  throw new Error('Set MOIMIN_QA_EMAIL (a .test address), MOIMIN_QA_PASSWORD and MOIMIN_QA_NAME in this process.');
}
const dir = resolve(process.env.MOIMIN_DATA_DIR || '.local/moimin');
mkdirSync(dir, { recursive: true, mode: 0o700 });
const db = new DatabaseSync(resolve(dir, 'moimin.sqlite'));
try {
  const { id } = await createAuth(db).provision({ email, password, displayName });
  console.log('Local QA account created:', id);
} finally { db.close(); }
