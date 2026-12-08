import bcrypt from 'bcryptjs';
import { closeDatabase, describeDatabaseError, query } from '../config/db.js';

try {
  const email = (process.env.ADMIN_EMAIL || 'admin@horizonsupport.com').trim().toLowerCase();
  const password = process.env.ADMIN_NEW_PASSWORD;
  if (typeof password !== 'string' || password.length < 12 || password.length > 128) {
    throw new Error('Enter a new password between 12 and 128 characters using the secure PowerShell prompt.');
  }
  const passwordHash = await bcrypt.hash(password, 12);
  const updated = await query(`UPDATE users SET password=$1
    WHERE lower(email)=$2 AND role='ADMIN' AND is_active=TRUE RETURNING email`, [passwordHash, email]);
  if (!updated.rowCount) throw new Error(`No active ADMIN account exists for ${email}. Run npm.cmd run admin:set-password first.`);
  console.log(`Password updated for ${updated.rows[0].email}. Only its bcrypt hash was stored.`);
} catch (error) {
  console.error('Could not update the admin password:', error.code ? describeDatabaseError(error) : error.message);
  process.exitCode = 1;
} finally {
  await closeDatabase();
}
