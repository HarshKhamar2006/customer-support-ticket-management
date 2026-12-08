import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { closeDatabase, describeDatabaseError, query } from '../config/db.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const schemaPath = path.resolve(here, '../../database/schema.sql');
try {
  const schema = await readFile(schemaPath, 'utf8');
  await query(schema);
  console.log('PostgreSQL tables and indexes are ready.');
} catch (error) {
  console.error('Could not create the schema:', describeDatabaseError(error));
  process.exitCode = 1;
} finally {
  await closeDatabase();
}
