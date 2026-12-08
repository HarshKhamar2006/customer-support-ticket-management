import { checkDatabase, closeDatabase, describeDatabaseError, getDatabaseTarget } from '../config/db.js';

const target = getDatabaseTarget();
console.log(`Testing PostgreSQL at ${target.host}:${target.port}, database "${target.database}", user "${target.user}".`);
try {
  await checkDatabase();
  console.log('Database connection verified (SELECT 1 succeeded).');
} catch (error) {
  console.error('Database connection test failed:', describeDatabaseError(error));
  process.exitCode = 1;
} finally {
  await closeDatabase();
}
