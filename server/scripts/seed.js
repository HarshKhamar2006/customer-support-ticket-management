import bcrypt from 'bcryptjs';
import { randomBytes } from 'node:crypto';
import { closeDatabase, describeDatabaseError, query, withTransaction } from '../config/db.js';

const defaults = [
  ['admin@horizonsupport.com', 'Horizon Support Admin', 'ADMIN'],
  ['agent@local.test', 'Sample Agent', 'AGENT'],
  ['customer@local.test', 'Sample Customer', 'CUSTOMER']
];
const categories = ['Technical Support', 'Billing', 'Account Issues', 'Product Issues', 'General Inquiry', 'Feature Request'];
let createdCredentials = [];
try {
  await withTransaction(async client => {
    for (const name of categories) await client.query('INSERT INTO ticket_categories (name) VALUES ($1) ON CONFLICT (name) DO NOTHING', [name]);
    const users = {};
    createdCredentials = [];
    for (const [emailValue, name, role] of defaults) {
      const email = role === 'ADMIN' ? (process.env.ADMIN_EMAIL || emailValue).toLowerCase() : emailValue;
      const password = role === 'ADMIN' ? (process.env.ADMIN_PASSWORD || randomBytes(18).toString('base64url')) : randomBytes(18).toString('base64url');
      const hash = await bcrypt.hash(password, 10);
      const inserted = await client.query(`INSERT INTO users (name,email,password,role,expertise)
        VALUES ($1,$2,$3,$4,$5) ON CONFLICT (email) DO NOTHING RETURNING id`, [name, email, hash, role, role === 'AGENT' ? ['Technical Support', 'Billing'] : []]);
      const found = inserted.rows[0] || (await client.query('SELECT id FROM users WHERE email=$1', [email])).rows[0];
      users[role] = found.id;
      if (inserted.rowCount) createdCredentials.push({ role, email, password });
    }
    const existingTicket = await client.query('SELECT id FROM tickets WHERE reference=$1', ['TKT-DEMO-0001']);
    let ticketId = existingTicket.rows[0]?.id;
    if (!ticketId) {
      const inserted = await client.query(`INSERT INTO tickets (reference,user_id,title,description,category,priority,status,assigned_agent)
        VALUES ('TKT-DEMO-0001',$1,'Sample account access question','A seeded ticket that demonstrates the customer, agent, and admin workflows.','Account Issues','MEDIUM','OPEN',$2) RETURNING id`, [users.CUSTOMER, users.AGENT]);
      ticketId = inserted.rows[0].id;
    }
    const hasMessage = await client.query('SELECT 1 FROM messages WHERE ticket_id=$1 LIMIT 1', [ticketId]);
    if (!hasMessage.rowCount) await client.query('INSERT INTO messages (ticket_id,sender_id,message) VALUES ($1,$2,$3)', [ticketId, users.CUSTOMER, 'I need help signing in to my account.']);
  });
  console.log('Seed data is ready. Newly created demo accounts (copy these credentials now):');
  for (const account of createdCredentials) console.log(`${account.role}: ${account.email} / ${account.password}`);
  if (!createdCredentials.length) console.log('All demo accounts already existed; existing passwords were not changed.');
} catch (error) {
  console.error('Could not seed the database:', describeDatabaseError(error));
  process.exitCode = 1;
} finally {
  await closeDatabase();
}
