import dotenv from 'dotenv';
import pg from 'pg';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { Pool } = pg;
const here = path.dirname(fileURLToPath(import.meta.url));
export const envPath = path.resolve(here, '../.env');
dotenv.config({ path: envPath, override: true });

const poolOptions = {
  max: 10,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
  application_name: 'ai-support-local'
};
let connectionOptions;
let configError;
let target = { host: process.env.PGHOST || 'localhost', port: Number(process.env.PGPORT || 5432), database: process.env.PGDATABASE || 'ai_support', user: process.env.PGUSER || '(not configured)' };

if (process.env.DATABASE_URL?.trim()) {
  try {
    const parsed = new URL(process.env.DATABASE_URL.trim());
    if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) throw new Error('DATABASE_URL must use the postgresql:// scheme.');
    target = {
      host: parsed.hostname || '(missing host)',
      port: Number(parsed.port || 5432),
      database: decodeURIComponent(parsed.pathname.slice(1)) || '(missing database)',
      user: decodeURIComponent(parsed.username) || '(missing username)'
    };
    try { decodeURIComponent(parsed.password); }
    catch { throw new Error('DATABASE_URL has invalid percent-encoding in the username or password. URL-encode reserved characters before connecting.'); }
    if (!parsed.hostname) throw new Error('DATABASE_URL is missing the host name.');
    if (!parsed.username) throw new Error('DATABASE_URL is missing the PostgreSQL username.');
    if (!parsed.password) throw new Error('DATABASE_URL is missing the password.');
    if (!parsed.pathname || parsed.pathname === '/') throw new Error('DATABASE_URL is missing the database name.');
    if (/YOUR_POSTGRES_PASSWORD|replace[-_ ]?me|your_password/i.test(decodeURIComponent(parsed.password))) {
      throw new Error('DATABASE_URL still contains the example password placeholder. Replace it with your actual PostgreSQL password.');
    }
    connectionOptions = { ...poolOptions, connectionString: process.env.DATABASE_URL.trim() };
  } catch (error) {
    configError = Object.assign(new Error(error.message.startsWith('Invalid URL') ? 'DATABASE_URL is malformed. Check URL-encoding of the username and password.' : error.message), { code: 'DB_CONFIG' });
  }
} else if (process.env.PGUSER && process.env.PGPASSWORD) {
  connectionOptions = {
    ...poolOptions,
    host: process.env.PGHOST || 'localhost',
    port: Number(process.env.PGPORT || 5432),
    database: process.env.PGDATABASE || 'ai_support',
    user: process.env.PGUSER,
    password: process.env.PGPASSWORD
  };
  target = { host: connectionOptions.host, port: connectionOptions.port, database: connectionOptions.database, user: connectionOptions.user };
} else {
  configError = Object.assign(new Error(`DATABASE_URL is missing from ${envPath}. Set it to postgresql://USERNAME:PASSWORD@localhost:5432/ai_support. No password is supplied by the application.`), { code: 'DB_CONFIG' });
}

// A pool object lets the API start and report a useful health response even when .env is incomplete.
const pool = new Pool(connectionOptions || poolOptions);
pool.on('error', error => console.error('Unexpected PostgreSQL pool error:', describeDatabaseError(error)));

function ensureConfigured() {
  if (configError) throw configError;
}

export function getDatabaseTarget() {
  return { ...target };
}

export function describeDatabaseError(error) {
  const location = `${target.host}:${target.port}/${target.database}`;
  if (error.code === 'DB_CONFIG' || error.code === 'ERR_INVALID_URL') return error.message;
  if (error.code === '28P01' || /password authentication failed/i.test(error.message || '')) {
    return `PostgreSQL at ${location} rejected the credentials for user "${target.user}". PostgreSQL cannot distinguish an incorrect username from an incorrect password. Check both values in server/.env and URL-encode reserved password characters such as @, #, /, ?, and :.`;
  }
  if (error.code === '3D000') return `PostgreSQL is reachable at ${target.host}:${target.port}, but database "${target.database}" does not exist. Create it in pgAdmin or correct DATABASE_URL.`;
  if (error.code === 'ECONNREFUSED') return `Connection to ${target.host}:${target.port} was refused. Check that the PostgreSQL Windows service is running and that the host and port are correct.`;
  if (error.code === 'ENOTFOUND') return `PostgreSQL host "${target.host}" could not be found. Check the host in server/.env.`;
  if (error.code === 'ETIMEDOUT' || error.code === 'ECONNRESET') return `Connection to PostgreSQL at ${location} timed out or was reset. Check the host, port, and PostgreSQL service.`;
  if (/client password must be a string|client password must be a non-empty string/i.test(error.message || '')) return `No PostgreSQL password was provided. Add DATABASE_URL with a password to ${envPath}.`;
  return `PostgreSQL request failed at ${location}: ${error.message}`;
}

export async function query(text, params = []) {
  ensureConfigured();
  return pool.query(text, params);
}

export async function withTransaction(work) {
  ensureConfigured();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function checkDatabase() {
  ensureConfigured();
  await pool.query('SELECT 1 AS database_connected');
  return true;
}

export async function closeDatabase() {
  await pool.end();
}

export default pool;
