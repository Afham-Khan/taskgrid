// Local PostgreSQL for development (no Docker, no system install).
// First run: creates ./.pgdata, a random password, the dev + test databases,
// and writes the DB_* values into api/.env. Later runs just start the server.
import EmbeddedPostgres from 'embedded-postgres';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const dataDir = resolve(root, '.pgdata');
const envPath = resolve(root, 'api/.env');
const port = 5438;
const user = 'taskgrid';
const databases = ['taskgrid', 'taskgrid_test'];

const readEnv = () => (existsSync(envPath) ? readFileSync(envPath, 'utf8') : '');

function setEnv(text, key, value) {
  const line = `${key}=${value}`;
  const re = new RegExp(`^#?\\s*${key}=.*$`, 'm');
  return re.test(text) ? text.replace(re, line) : `${text.trimEnd()}\n${line}\n`;
}

const firstRun = !existsSync(dataDir);
let password = readEnv().match(/^DB_PASSWORD=(.*)$/m)?.[1]?.trim();

if (firstRun) {
  password = randomBytes(18).toString('hex');
  let env = readEnv();
  for (const [k, v] of Object.entries({
    DB_HOST: '127.0.0.1',
    DB_PORT: port,
    DB_NAME: databases[0],
    DB_TEST_NAME: databases[1],
    DB_USER: user,
    DB_PASSWORD: password,
  })) env = setEnv(env, k, v);
  writeFileSync(envPath, env.trimStart());
} else if (!password) {
  console.error('api/.env has no DB_PASSWORD but .pgdata exists. Restore api/.env (it holds the only password).');
  process.exit(1);
}

const pg = new EmbeddedPostgres({ databaseDir: dataDir, user, password, port, persistent: true, onLog: () => {} });

if (firstRun) await pg.initialise();
await pg.start();

const client = pg.getPgClient();
await client.connect();
for (const name of databases) {
  const { rowCount } = await client.query('select 1 from pg_database where datname = $1', [name]);
  if (!rowCount) await pg.createDatabase(name);
}
await client.end();

console.log(`PostgreSQL ready on 127.0.0.1:${port} (user ${user}, databases: ${databases.join(', ')}). Ctrl+C stops it.`);

const stop = async () => {
  await pg.stop();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
