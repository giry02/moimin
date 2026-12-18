import Database from 'libsql';

const startupPragmas = 'PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000; PRAGMA secure_delete=ON';
const tokens = /'(?:''|[^'])*'|"(?:\"\"|[^"])*"|\x60(?:\x60\x60|[^\x60])*\x60|\[[^\]]*\]|--[^\r\n]*|\/\*[\s\S]*?\*\/|[:@$][A-Za-z_][A-Za-z0-9_]*|\?\d*|[^'"\x60\[\-\/:@$?]+|./g;

/** SQLite named and numbered placeholders are converted to positional binds.
 * libsql 0.5.29 sends named parameters incorrectly to its remote Hrana server. */
function bindStatement(sql) {
  const names = new Map();
  const slots = [];
  let parameterCount = 0;
  const normalized = sql.replace(tokens, token => {
    if (/^[:@$][A-Za-z_]\w*$/.test(token)) {
      if (!names.has(token)) names.set(token, ++parameterCount);
      slots.push(names.get(token));
      return '?';
    }
    if (/^\?\d+$/.test(token)) {
      const index = Number(token.slice(1));
      if (!Number.isSafeInteger(index) || index < 1 || index > 32766) throw new Error('Invalid SQLite parameter index.');
      parameterCount = Math.max(parameterCount, index);
      slots.push(index);
      return '?';
    }
    if (token === '?') slots.push(++parameterCount);
    return token;
  });
  function parameters(args) {
    const values = new Array(parameterCount).fill(undefined);
    const first = args[0];
    const named = first && (Object.getPrototypeOf(first) === Object.prototype || Object.getPrototypeOf(first) === null);
    if (named) {
      for (const [name, value] of Object.entries(first)) {
        const candidates = names.has(name) ? [name] : [...names.keys()].filter(key => key.slice(1) === name);
        if (candidates.length !== 1) throw new Error('Unknown or ambiguous SQLite named parameter.');
        values[names.get(candidates[0]) - 1] = value;
      }
    }
    const positional = named ? args.slice(1) : args;
    let index = 0;
    for (let slot = 0; slot < values.length && index < positional.length; slot++) {
      if (values[slot] === undefined) values[slot] = positional[index++];
    }
    if (index !== positional.length || slots.some(slot => values[slot - 1] === undefined)) throw new Error('SQLite parameter count mismatch.');
    return slots.map(slot => {
      const value = values[slot - 1];
      return ArrayBuffer.isView(value) ? Buffer.from(value.buffer, value.byteOffset, value.byteLength)
        : value instanceof ArrayBuffer ? Buffer.from(value) : value;
    });
  }
  return { normalized, parameters };
}

function normalizeRow(row) {
  if (!row) return undefined;
  const result = Object.create(null);
  for (const [key, value] of Object.entries(row)) {
    if (key === '_metadata') continue;
    result[key] = value instanceof ArrayBuffer ? Buffer.from(value) : value;
  }
  return result;
}

/** Keep the small synchronous Node SQLite API used by the existing backend. */
export function compatibleLibsqlDatabase(connection, { remote = false } = {}) {
  return {
    exec(sql) {
      // WAL, busy timeout and secure-delete are server settings on remote libSQL.
      connection.exec(remote && sql.trim().replace(/;$/, '') === startupPragmas
        ? 'PRAGMA foreign_keys=ON' : sql);
    },
    prepare(sql) {
      const { normalized, parameters } = bindStatement(sql);
      // A remote prepared statement captures the Hrana stream at prepare time.
      // Prepare at execution time so BEGIN/COMMIT and every query use the current transaction.
      let bigInts=false;
      const statement = () => connection.prepare(normalized).safeIntegers(bigInts);
      const wrapper = {
        get(...args) { return normalizeRow(statement().get(parameters(args))); },
        all(...args) { return statement().all(parameters(args)).map(normalizeRow); },
        run(...args) {
          const { changes, lastInsertRowid } = statement().run(parameters(args));
          return { changes, lastInsertRowid };
        },
        *iterate(...args) {
          for (const row of statement().iterate(parameters(args))) yield normalizeRow(row);
        },
        setReadBigInts(enabled) {
          bigInts=enabled;
          return wrapper;
        },
      };
      return wrapper;
    },
    close() { connection.close(); },
  };
}

export function createCloudDatabase({
  url = process.env.TURSO_DATABASE_URL,
  authToken = process.env.TURSO_AUTH_TOKEN,
  allowLocal = false,
} = {}) {
  let target;
  try { target = new URL(url); }
  catch { throw new Error('Configure TURSO_DATABASE_URL.'); }
  const local = allowLocal && ['localhost', '127.0.0.1', '[::1]'].includes(target.hostname);
  if ((!['libsql:', 'https:'].includes(target.protocol) && !(local && target.protocol === 'http:'))
    || target.username || target.password || target.search || target.hash
    || (!local && (typeof authToken !== 'string' || !authToken.trim()))) {
    throw new Error('Configure an authenticated Turso database URL and token.');
  }
  const db = compatibleLibsqlDatabase(new Database(target.href, { authToken }), { remote: true });
  try {
    db.exec('PRAGMA foreign_keys=ON');
    if (db.prepare('PRAGMA foreign_keys').get()?.foreign_keys !== 1) throw new Error('Foreign keys are not enabled.');
    return db;
  } catch {
    db.close();
    throw new Error('Cannot connect to the configured Turso database with foreign keys enabled.');
  }
}
