import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { closeDatabase, withTransaction } from '../config/db.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const jsonDir = path.resolve(here, '../data');
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const makeId = value => uuidPattern.test(String(value || '')) ? value : randomUUID();
async function loadJson(name) {
  try {
    const value = JSON.parse(await readFile(path.join(jsonDir, name), 'utf8'));
    if (!Array.isArray(value)) throw new Error(`${name} must contain a JSON array.`);
    return value;
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}
const dateOrNow = value => value && !Number.isNaN(Date.parse(value)) ? new Date(value) : new Date();

try {
  const [users, tickets, messages, categories, articles] = await Promise.all([
    loadJson('users.json'), loadJson('tickets.json'), loadJson('messages.json'), loadJson('categories.json'), loadJson('knowledge.json')
  ]);
  await withTransaction(async client => {
    const userIds = new Map();
    for (const user of users) {
      if (!user.email || !user.name || !user.role) continue;
      const id = makeId(user.id);
      const password = user.password || user.passwordHash;
      if (!password) continue;
      await client.query(`INSERT INTO users (id,name,email,password,role,is_active,availability,expertise,created_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING`, [id, user.name, user.email.toLowerCase(), password, user.role, user.isActive !== false, user.availability !== false, Array.isArray(user.expertise) ? user.expertise : [], dateOrNow(user.createdAt)]);
      const found = await client.query('SELECT id FROM users WHERE id=$1 OR email=$2 ORDER BY (id=$1) DESC LIMIT 1', [id, user.email.toLowerCase()]);
      if (found.rows[0]) userIds.set(String(user.id), found.rows[0].id);
    }

    const categoryIds = new Map();
    for (const category of categories) {
      const name = typeof category === 'string' ? category : category.name;
      if (!name) continue;
      const id = makeId(typeof category === 'string' ? undefined : category.id);
      await client.query('INSERT INTO ticket_categories (id,name,description,is_active) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [id, name, category.description || '', category.isActive !== false]);
      const found = await client.query('SELECT id FROM ticket_categories WHERE name=$1', [name]);
      if (found.rows[0]) categoryIds.set(String(category.id || name), found.rows[0].id);
    }
    const ticketIds = new Map();
    for (const ticket of tickets) {
      const customerId = userIds.get(String(ticket.customerId || ticket.user_id));
      if (!customerId || !ticket.subject && !ticket.title) continue;
      const id = makeId(ticket.id);
      const reference = ticket.reference || `TKT-IMPORT-${id.slice(0, 8).toUpperCase()}`;
      const categoryName = typeof ticket.category === 'string' ? ticket.category : ticket.category?.name || 'General Inquiry';
      const assigned = userIds.get(String(ticket.agentId || ticket.assigned_agent || '')) || null;
      await client.query(`INSERT INTO tickets (id,reference,user_id,title,description,category,priority,status,assigned_agent,ai_summary,rating,feedback_comment,created_at,updated_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) ON CONFLICT DO NOTHING`, [id, reference, customerId, ticket.subject || ticket.title, ticket.description || '', categoryName, ['LOW','MEDIUM','HIGH','CRITICAL'].includes(ticket.priority) ? ticket.priority : 'MEDIUM', ['OPEN','IN_PROGRESS','WAITING_FOR_CUSTOMER','ESCALATED','RESOLVED','CLOSED'].includes(ticket.status) ? ticket.status : 'OPEN', assigned, ticket.aiSummary || null, ticket.rating || null, ticket.feedbackComment || null, dateOrNow(ticket.createdAt), dateOrNow(ticket.updatedAt)]);
      const found = await client.query('SELECT id FROM tickets WHERE id=$1 OR reference=$2 ORDER BY (id=$1) DESC LIMIT 1', [id, reference]);
      if (found.rows[0]) ticketIds.set(String(ticket.id), found.rows[0].id);
    }

    for (const message of messages) {
      const ticketId = ticketIds.get(String(message.ticketId || message.ticket_id));
      const senderId = userIds.get(String(message.authorId || message.sender_id));
      if (!ticketId || !senderId || !(message.body || message.message)) continue;
      await client.query(`INSERT INTO messages (id,ticket_id,sender_id,message,is_internal,created_at)
        VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`, [makeId(message.id), ticketId, senderId, message.body || message.message, message.isInternal === true || message.is_internal === true, dateOrNow(message.createdAt || message.created_at)]);
    }

    for (const article of articles) {
      if (!article.title || !article.content) continue;
      const categoryId = categoryIds.get(String(article.categoryId || '')) || null;
      await client.query(`INSERT INTO knowledge_articles (id,title,content,published,category_id,created_at,updated_at)
        VALUES ($1,$2,$3,$4,$5,$6,$6) ON CONFLICT DO NOTHING`, [makeId(article.id), article.title, article.content, article.published !== false, categoryId, dateOrNow(article.createdAt)]);
    }
  });
  console.log(`JSON import complete. Read ${users.length} users, ${tickets.length} tickets, ${messages.length} messages, ${categories.length} categories, ${articles.length} knowledge articles.`);
} catch (error) {
  console.error('JSON import failed; the database transaction was rolled back:', error.message);
  process.exitCode = 1;
} finally {
  await closeDatabase();
}
