import bcrypt from 'bcryptjs';
import { randomBytes } from 'node:crypto';
import { closeDatabase, describeDatabaseError, query, withTransaction } from '../config/db.js';

try {
  const targetEmail = (process.env.ADMIN_EMAIL || 'admin@horizonsupport.com').trim().toLowerCase();
  const collision = await query('SELECT id, role FROM users WHERE lower(email)=$1', [targetEmail]);
  if (collision.rowCount && collision.rows[0].role !== 'ADMIN') throw new Error('The requested admin email is already used by a non-admin account. No account was changed.');
  let admin = collision.rows[0] || null;
  if (!admin) {
    const existing = await query("SELECT id FROM users WHERE role='ADMIN' ORDER BY created_at LIMIT 1");
    admin = existing.rows[0] || null;
  }
  const password = randomBytes(24).toString('base64url');
  const passwordHash = await bcrypt.hash(password, 12);
  await withTransaction(async client => {
    if (admin) {
      const updated = await client.query(`UPDATE users SET email=$1, password=$2, is_active=TRUE
        WHERE id=$3 AND role='ADMIN' RETURNING id`, [targetEmail, passwordHash, admin.id]);
      if (updated.rowCount !== 1) throw new Error('The selected admin could not be updated.');
    } else {
      const created = await client.query(`INSERT INTO users (name,email,password,role)
        VALUES ('Horizon Support Admin',$1,$2,'ADMIN') RETURNING id`, [targetEmail,passwordHash]);
      admin = created.rows[0];
    }
  });

  console.log(`Admin account ready for ${targetEmail}.`);
  console.log(`Temporary password (copy now; it is not saved in plain text): ${password}`);
} catch (error) {
  console.error('Could not set the admin password:', error.code ? describeDatabaseError(error) : error.message);
  process.exitCode = 1;
} finally {
  await closeDatabase();
}
