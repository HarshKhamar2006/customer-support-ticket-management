import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { randomBytes, randomUUID } from 'node:crypto';
import { checkDatabase, describeDatabaseError, query, withTransaction } from '../config/db.js';
import { createSearchRouter } from '../routes/search.js';
import { buildTicketStats, dashboardActivitySql } from '../services/dashboard.js';
import { handleSupportMessage } from '../services/support-chat.js';

const statuses = ['OPEN', 'IN_PROGRESS', 'WAITING_FOR_CUSTOMER', 'ESCALATED', 'RESOLVED', 'CLOSED'];
const priorities = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];
const app = express();
app.use(helmet());
app.use(cors({ origin: (process.env.CLIENT_URL || 'http://localhost:5173').split(',').map(x => x.trim()) }));
app.use(express.json({ limit: '1mb' }));
app.use('/api', rateLimit({ windowMs: 60_000, limit: 120 }));

const secret = process.env.JWT_SECRET;
function tokenFor(user) {
  if (!secret || secret.length < 32 || secret.startsWith('replace-with')) throw Object.assign(new Error('Set JWT_SECRET to a random value of at least 32 characters in server/.env.'), { status: 500 });
  return jwt.sign({ id: user.id }, secret, { expiresIn: '12h' });
}
function safeUser(row) {
  return { id: row.id, name: row.name, email: row.email, role: row.role, isActive: row.is_active, availability: row.availability, expertise: row.expertise || [], createdAt: row.created_at };
}
const publicUserColumns = `id, name, email, role, is_active, availability, expertise, created_at`;
function authorize(...allowedRoles) {
  return async (req, res, next) => {
    try {
      const token = req.headers.authorization?.replace(/^Bearer\s+/i, '');
      if (!token) return res.status(401).json({ error: 'Please sign in.' });
      if (!secret || secret.length < 32 || secret.startsWith('replace-with')) return res.status(500).json({ error: 'JWT_SECRET is not configured correctly.' });
      const decoded = jwt.verify(token, secret);
      const result = await query(`SELECT ${publicUserColumns} FROM users WHERE id = $1 AND is_active = TRUE`, [decoded.id]);
      if (!result.rowCount) return res.status(401).json({ error: 'Account not found or inactive.' });
      req.user = safeUser(result.rows[0]);
      if (!allowedRoles.includes(req.user.role)) return res.status(403).json({ error: 'You do not have permission to do that.' });
      next();
    } catch (error) { next(error); }
  };
}
function validateText(value, field, min = 1, max = 5000) {
  if (typeof value !== 'string' || value.trim().length < min || value.length > max) throw Object.assign(new Error(`${field} must be between ${min} and ${max} characters.`), { status: 400 });
  return value.trim();
}
function asyncRoute(fn) { return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next); }
function suggest(text) {
  const value = text.toLowerCase();
  const category = /bill|payment|refund|invoice|charge/.test(value) ? 'Billing' : /password|login|sign.?in|account/.test(value) ? 'Account Issues' : /bug|error|crash|install|technical|network/.test(value) ? 'Technical Support' : /feature|request|would like|please add/.test(value) ? 'Feature Request' : /product|device|app/.test(value) ? 'Product Issues' : 'General Inquiry';
  const priority = /urgent|critical|cannot access|down|security|every customer|data loss/.test(value) ? 'CRITICAL' : /asap|blocked|not working|cannot|can't|broken/.test(value) ? 'HIGH' : /when possible|question|how do i/.test(value) ? 'LOW' : 'MEDIUM';
  return { category, priority };
}
function scopeFor(user) {
  if (user.role === 'CUSTOMER') return { sql: 't.user_id = $1', values: [user.id] };
  if (user.role === 'AGENT') return { sql: 't.assigned_agent = $1', values: [user.id] };
  return { sql: 'TRUE', values: [] };
}
const ticketSelect = `
  SELECT t.id, t.reference, t.user_id AS "customerId", t.assigned_agent AS "agentId",
    t.title AS subject, t.description, t.category, t.priority, t.status,
    t.ai_summary AS "aiSummary", t.rating, t.feedback_comment AS "feedbackComment",
    t.created_at AS "createdAt", t.updated_at AS "updatedAt",
    cu.id AS "customerUserId", cu.name AS "customerName", cu.email AS "customerEmail", cu.role AS "customerRole",
    ag.id AS "agentUserId", ag.name AS "agentName", ag.email AS "agentEmail"
  FROM tickets t
  JOIN users cu ON cu.id = t.user_id
  LEFT JOIN users ag ON ag.id = t.assigned_agent`;
async function attachMessages(rows, viewer) {
  if (!rows.length) return [];
  const ids = rows.map(row => row.id);
  const messages = await query(`SELECT m.id, m.ticket_id AS "ticketId", m.sender_id AS "authorId", m.message AS body,
      m.is_internal AS "isInternal", m.created_at AS "createdAt", u.name AS "authorName", u.role AS "authorRole"
    FROM messages m JOIN users u ON u.id = m.sender_id
    WHERE m.ticket_id = ANY($1::uuid[]) ${viewer.role === 'CUSTOMER' ? 'AND m.is_internal = FALSE' : ''}
    ORDER BY m.created_at ASC`, [ids]);
  const grouped = new Map(ids.map(ticketId => [ticketId, []]));
  for (const message of messages.rows) {
    grouped.get(message.ticketId)?.push({ id: message.id, ticketId: message.ticketId, authorId: message.authorId, body: message.body, isInternal: message.isInternal, createdAt: message.createdAt, author: { id: message.authorId, name: message.authorName, role: message.authorRole } });
  }
  return rows.map(row => ({
    id: row.id, reference: row.reference, customerId: row.customerId, agentId: row.agentId,
    subject: row.subject, description: row.description, category: { name: row.category }, priority: row.priority, status: row.status,
    aiSummary: row.aiSummary, rating: row.rating,
    feedback: row.rating ? { rating: row.rating, comment: row.feedbackComment || '' } : null,
    createdAt: row.createdAt, updatedAt: row.updatedAt,
    customer: { user: { id: row.customerUserId, name: row.customerName, email: row.customerEmail, role: row.customerRole } },
    assignments: row.agentUserId ? [{ agent: { id: row.agentUserId, user: { id: row.agentUserId, name: row.agentName, email: row.agentEmail } } }] : [],
    messages: grouped.get(row.id) || []
  }));
}
async function getTicket(ticketId, user) {
  const scope = scopeFor(user);
  const values = [ticketId, ...scope.values];
  const whereScope = scope.sql === 'TRUE' ? 'TRUE' : scope.sql.replace('$1', '$2');
  const result = await query(`${ticketSelect} WHERE t.id = $1 AND ${whereScope}`, values);
  return (await attachMessages(result.rows, user))[0] || null;
}

app.get('/api/health', asyncRoute(async (_req, res) => {
  try {
    await checkDatabase();
    res.json({ ok: true, status: 'ok', database: 'connected' });
  } catch (error) {
    console.error('Database health check failed:', describeDatabaseError(error));
    res.status(503).json({ ok: false, status: 'degraded', database: 'disconnected' });
  }
}));
app.use('/api/search', createSearchRouter({ query, authorize }));

app.post('/api/auth/register', asyncRoute(async (req, res) => {
  const name = validateText(req.body.name, 'Name', 2, 100);
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = req.body.password;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Enter a valid email address.' });
  if (typeof password !== 'string' || password.length < 8 || password.length > 100) return res.status(400).json({ error: 'Password must be at least 8 characters.' });
  const passwordHash = await bcrypt.hash(password, 10);
  const result = await query(`INSERT INTO users (name, email, password, role) VALUES ($1, $2, $3, 'CUSTOMER') RETURNING ${publicUserColumns}`, [name, email, passwordHash]);
  const user = safeUser(result.rows[0]);
  res.status(201).json({ token: tokenFor(user), user });
}));
app.post('/api/auth/login', asyncRoute(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const result = await query(`SELECT ${publicUserColumns}, password FROM users WHERE email = $1`, [email]);
  const row = result.rows[0];
  if (!row || !row.is_active || !(await bcrypt.compare(String(req.body.password || ''), row.password))) return res.status(401).json({ error: 'Email or password is incorrect.' });
  const user = safeUser(row);
  res.json({ token: tokenFor(user), user });
}));
app.get('/api/auth/me', authorize('ADMIN', 'AGENT', 'CUSTOMER'), (req, res) => res.json({ user: req.user }));

app.get('/api/tickets/categories', asyncRoute(async (_req, res) => {
  const result = await query('SELECT id, name, is_active AS "isActive" FROM ticket_categories WHERE is_active = TRUE ORDER BY name');
  res.json({ categories: result.rows });
}));
app.get('/api/tickets', authorize('ADMIN', 'AGENT', 'CUSTOMER'), asyncRoute(async (req, res) => {
  const scope = scopeFor(req.user);
  const rows = await query(`${ticketSelect} WHERE ${scope.sql} ORDER BY t.created_at DESC`, scope.values);
  res.json({ tickets: await attachMessages(rows.rows, req.user) });
}));
app.post('/api/tickets', authorize('CUSTOMER'), asyncRoute(async (req, res) => {
  const subject = validateText(req.body.subject, 'Subject', 3, 180);
  const description = validateText(req.body.description, 'Description', 5, 5000);
  const ruleSuggestion = suggest(`${subject} ${description}`);
  const categoryResult = req.body.category
    ? await query('SELECT name FROM ticket_categories WHERE name = $1 AND is_active = TRUE', [req.body.category])
    : await query('SELECT name FROM ticket_categories WHERE name = $1 AND is_active = TRUE', [ruleSuggestion.category]);
  const category = categoryResult.rows[0]?.name || (await query('SELECT name FROM ticket_categories WHERE is_active = TRUE ORDER BY name LIMIT 1')).rows[0]?.name;
  if (!category) return res.status(400).json({ error: 'No active ticket categories are available.' });
  const priority = priorities.includes(req.body.priority) ? req.body.priority : ruleSuggestion.priority;
  const reference = `TKT-${Date.now().toString().slice(-8)}-${randomBytes(2).toString('hex').toUpperCase()}`;
  const ticket = await withTransaction(async client => {
    const inserted = await client.query(`INSERT INTO tickets (reference, user_id, title, description, category, priority, status, ai_summary)
      VALUES ($1, $2, $3, $4, $5, $6, 'OPEN', $7) RETURNING id`, [reference, req.user.id, subject, description, category, priority, description.slice(0, 180)]);
    const id = inserted.rows[0].id;
    await client.query('INSERT INTO messages (ticket_id, sender_id, message) VALUES ($1, $2, $3)', [id, req.user.id, description]);
    return id;
  });
  res.status(201).json({ ticket: await getTicket(ticket, req.user), suggestion: ruleSuggestion });
}));
app.get('/api/tickets/:id', authorize('ADMIN', 'AGENT', 'CUSTOMER'), asyncRoute(async (req, res) => {
  const ticket = await getTicket(req.params.id, req.user);
  if (!ticket) return res.status(404).json({ error: 'Ticket not found.' });
  res.json({ ticket });
}));
app.post('/api/tickets/:id/messages', authorize('ADMIN', 'AGENT', 'CUSTOMER'), asyncRoute(async (req, res) => {
  const ticket = await getTicket(req.params.id, req.user);
  if (!ticket) return res.status(404).json({ error: 'Ticket not found.' });
  const body = validateText(req.body.body, 'Message', 1, 5000);
  const isInternal = req.user.role !== 'CUSTOMER' && req.body.isInternal === true;
  const result = await withTransaction(async client => {
    const inserted = await client.query(`INSERT INTO messages (ticket_id, sender_id, message, is_internal)
      VALUES ($1, $2, $3, $4) RETURNING id, ticket_id AS "ticketId", sender_id AS "authorId", message AS body, is_internal AS "isInternal", created_at AS "createdAt"`, [ticket.id, req.user.id, body, isInternal]);
    await client.query('UPDATE tickets SET updated_at = NOW() WHERE id = $1', [ticket.id]);
    return inserted.rows[0];
  });
  res.status(201).json({ message: { ...result, author: { id: req.user.id, name: req.user.name, role: req.user.role } } });
}));
app.patch('/api/tickets/:id/status', authorize('ADMIN', 'AGENT'), asyncRoute(async (req, res) => {
  if (!statuses.includes(req.body.status)) return res.status(400).json({ error: 'Invalid ticket status.' });
  const ticket = await getTicket(req.params.id, req.user);
  if (!ticket) return res.status(404).json({ error: 'Ticket not found.' });
  await withTransaction(async client => {
    const current = await client.query('SELECT status, user_id FROM tickets WHERE id=$1 FOR UPDATE', [ticket.id]);
    if (!current.rowCount) return;
    await client.query(`UPDATE tickets SET status = $1,
      resolved_at = CASE WHEN $1::VARCHAR(30) IN ('RESOLVED', 'CLOSED') THEN COALESCE(resolved_at, NOW()) ELSE NULL END,
      updated_at = NOW() WHERE id = $2`, [req.body.status, ticket.id]);
    if (req.body.status === 'RESOLVED' && current.rows[0].status !== 'RESOLVED') {
      const message = `Your support ticket #${ticket.reference} has been resolved. Please check your ticket and let us know if your issue is solved.`;
      await client.query(`INSERT INTO notifications (user_id, ticket_id, type, title, body)
        VALUES ($1, $2, 'TICKET_RESOLVED', 'Ticket resolved', $3)`, [current.rows[0].user_id, ticket.id, message]);
    }
  });
  res.json({ ticket: await getTicket(ticket.id, req.user) });
}));
app.patch('/api/tickets/:id/priority', authorize('ADMIN', 'AGENT'), asyncRoute(async (req, res) => {
  if (!priorities.includes(req.body.priority)) return res.status(400).json({ error: 'Invalid ticket priority.' });
  const ticket = await getTicket(req.params.id, req.user);
  if (!ticket) return res.status(404).json({ error: 'Ticket not found.' });
  await query('UPDATE tickets SET priority = $1, updated_at = NOW() WHERE id = $2', [req.body.priority, ticket.id]);
  res.json({ ticket: await getTicket(ticket.id, req.user) });
}));
app.post('/api/tickets/:id/assign', authorize('ADMIN'), asyncRoute(async (req, res) => {
  const ticket = await getTicket(req.params.id, req.user);
  if (!ticket) return res.status(404).json({ error: 'Ticket not found.' });
  const agentResult = await query(`SELECT ${publicUserColumns} FROM users WHERE id = $1 AND role = 'AGENT' AND is_active = TRUE`, [req.body.agentId]);
  if (!agentResult.rowCount) return res.status(404).json({ error: 'Active agent not found.' });
  await query('UPDATE tickets SET assigned_agent = $1, updated_at = NOW() WHERE id = $2', [req.body.agentId, ticket.id]);
  res.json({ ticket: await getTicket(ticket.id, req.user) });
}));
app.get('/api/tickets/:id/recommend-agent', authorize('ADMIN'), asyncRoute(async (req, res) => {
  const ticket = await getTicket(req.params.id, req.user);
  if (!ticket) return res.status(404).json({ error: 'Ticket not found.' });
  const result = await query(`SELECT u.id, u.name, u.expertise, COUNT(t.id) FILTER (WHERE t.status NOT IN ('RESOLVED','CLOSED'))::int AS open_tickets
    FROM users u LEFT JOIN tickets t ON t.assigned_agent = u.id
    WHERE u.role = 'AGENT' AND u.is_active = TRUE AND u.availability = TRUE GROUP BY u.id ORDER BY open_tickets ASC`);
  const row = result.rows[0];
  res.json({ recommendation: row ? { id: row.id, name: row.name, openTickets: row.open_tickets, expertise: row.expertise || [], expertiseMatch: (row.expertise || []).some(x => ticket.category.name.toLowerCase().includes(x.toLowerCase())) } : null });
}));
app.get('/api/tickets/:id/duplicates', authorize('ADMIN', 'AGENT', 'CUSTOMER'), asyncRoute(async (req, res) => {
  const ticket = await getTicket(req.params.id, req.user);
  if (!ticket) return res.status(404).json({ error: 'Ticket not found.' });
  const result = await query(`SELECT id, reference, title AS subject, status, description FROM tickets
    WHERE user_id = $1 AND id <> $2 ORDER BY created_at DESC LIMIT 100`, [ticket.customerId, ticket.id]);
  const words = text => new Set(text.toLowerCase().split(/\W+/).filter(word => word.length > 3));
  const base = words(`${ticket.subject} ${ticket.description}`);
  const duplicates = result.rows.map(row => {
    const other = words(`${row.subject} ${row.description}`);
    const similarity = [...base].filter(word => other.has(word)).length / Math.max(1, new Set([...base, ...other]).size);
    return { id: row.id, reference: row.reference, subject: row.subject, status: row.status, similarity };
  }).filter(row => row.similarity > 0.25).sort((a, b) => b.similarity - a.similarity).slice(0, 3);
  res.json({ duplicates });
}));

app.get('/api/admin/agents', authorize('ADMIN'), asyncRoute(async (_req, res) => {
  const result = await query(`SELECT u.id, u.name, u.email, u.role, u.is_active AS "isActive", u.availability, u.expertise,
    COUNT(t.id) FILTER (WHERE t.status NOT IN ('RESOLVED','CLOSED'))::int AS "openTickets"
    FROM users u LEFT JOIN tickets t ON t.assigned_agent = u.id WHERE u.role = 'AGENT'
    GROUP BY u.id ORDER BY u.name`);
  res.json({ agents: result.rows });
}));
app.post('/api/admin/agents', authorize('ADMIN'), asyncRoute(async (req, res) => {
  const name = validateText(req.body.name, 'Name', 2, 100);
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = req.body.password;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || typeof password !== 'string' || password.length < 8 || password.length > 100) return res.status(400).json({ error: 'Enter a valid email and password of at least 8 characters.' });
  const hashed = await bcrypt.hash(password, 10);
  const result = await query(`INSERT INTO users (name, email, password, role, expertise) VALUES ($1, $2, $3, 'AGENT', $4)
    RETURNING ${publicUserColumns}`, [name, email, hashed, Array.isArray(req.body.expertise) ? req.body.expertise : []]);
  res.status(201).json({ agent: safeUser(result.rows[0]) });
}));
app.patch('/api/admin/agents/:id', authorize('ADMIN'), asyncRoute(async (req, res) => {
  const result = await query(`UPDATE users SET availability = COALESCE($1, availability), is_active = COALESCE($2, is_active),
    expertise = COALESCE($3, expertise) WHERE id = $4 AND role = 'AGENT' RETURNING ${publicUserColumns}`,
    [typeof req.body.availability === 'boolean' ? req.body.availability : null, typeof req.body.isActive === 'boolean' ? req.body.isActive : null, Array.isArray(req.body.expertise) ? req.body.expertise : null, req.params.id]);
  if (!result.rowCount) return res.status(404).json({ error: 'Agent not found.' });
  res.json({ agent: safeUser(result.rows[0]) });
}));
app.get('/api/admin/customers', authorize('ADMIN'), asyncRoute(async (_req, res) => {
  const result = await query(`SELECT u.id, u.name, u.email, u.role, u.is_active AS "isActive", COUNT(t.id)::int AS "ticketCount"
    FROM users u LEFT JOIN tickets t ON t.user_id = u.id WHERE u.role = 'CUSTOMER' GROUP BY u.id ORDER BY u.created_at DESC`);
  res.json({ customers: result.rows });
}));
app.patch('/api/admin/customers/:id', authorize('ADMIN'), asyncRoute(async (req, res) => {
  const result = await query(`UPDATE users SET is_active = $1 WHERE id = $2 AND role = 'CUSTOMER'
    RETURNING id, name, email, role, is_active AS "isActive"`, [Boolean(req.body.isActive), req.params.id]);
  if (!result.rowCount) return res.status(404).json({ error: 'Customer not found.' });
  res.json({ customer: result.rows[0] });
}));
app.get('/api/admin/categories', authorize('ADMIN'), asyncRoute(async (_req, res) => {
  const result = await query(`SELECT c.id, c.name, c.description, c.is_active AS "isActive",
    COUNT(DISTINCT t.id)::int AS tickets, COUNT(DISTINCT k.id)::int AS articles
    FROM ticket_categories c LEFT JOIN tickets t ON t.category = c.name LEFT JOIN knowledge_articles k ON k.category_id = c.id
    GROUP BY c.id ORDER BY c.name`);
  res.json({ categories: result.rows.map(row => ({ id: row.id, name: row.name, description: row.description, isActive: row.isActive, _count: { tickets: row.tickets, articles: row.articles } })) });
}));
app.post('/api/admin/categories', authorize('ADMIN'), asyncRoute(async (req, res) => {
  const name = validateText(req.body.name, 'Category name', 3, 80);
  const result = await query('INSERT INTO ticket_categories (name, description) VALUES ($1, $2) RETURNING id, name, description, is_active AS "isActive"', [name, String(req.body.description || '')]);
  res.status(201).json({ category: result.rows[0] });
}));
app.patch('/api/admin/categories/:id', authorize('ADMIN'), asyncRoute(async (req, res) => {
  const result = await query('UPDATE ticket_categories SET is_active = $1 WHERE id = $2 RETURNING id, name, description, is_active AS "isActive"', [Boolean(req.body.isActive), req.params.id]);
  if (!result.rowCount) return res.status(404).json({ error: 'Category not found.' });
  res.json({ category: result.rows[0] });
}));
app.delete('/api/admin/categories/:id', authorize('ADMIN'), asyncRoute(async (req, res) => {
  const result = await withTransaction(async client => {
    const category = await client.query('SELECT id, name FROM ticket_categories WHERE id=$1', [req.params.id]);
    if (!category.rowCount) return false;
    const fallback = await client.query("SELECT name FROM ticket_categories WHERE id<>$1 AND is_active=TRUE ORDER BY (name='General Inquiry') DESC, name LIMIT 1", [req.params.id]);
    if (fallback.rows[0]) await client.query('UPDATE tickets SET category=$1 WHERE category=$2', [fallback.rows[0].name, category.rows[0].name]);
    else await client.query('UPDATE tickets SET category=$1 WHERE category=$2', ['General Inquiry', category.rows[0].name]);
    await client.query('DELETE FROM ticket_categories WHERE id=$1', [req.params.id]);
    return true;
  });
  if (!result) return res.status(404).json({ error: 'Category not found.' });
  res.status(204).end();
}));

app.get('/api/analytics', authorize('ADMIN', 'AGENT', 'CUSTOMER'), asyncRoute(async (req, res) => {
  const scope = scopeFor(req.user);
  const isAdmin = req.user.role === 'ADMIN';
  const [ticketRows, people, categoryRows, activityRows] = await Promise.all([
    query(`SELECT t.*, t.user_id AS "customerId", t.assigned_agent AS "agentId", t.created_at AS "createdAt", t.updated_at AS "updatedAt", t.resolved_at AS "resolvedAt" FROM tickets t WHERE ${scope.sql}`, scope.values),
    isAdmin || req.user.role === 'AGENT'
      ? query(`SELECT id, name, role, is_active FROM users WHERE role IN ('CUSTOMER','AGENT')`)
      : Promise.resolve({ rows: [] }),
    isAdmin
      ? query(`SELECT name, COUNT(t.id)::int AS count FROM ticket_categories c LEFT JOIN tickets t ON t.category = c.name GROUP BY c.id ORDER BY c.name`)
      : Promise.resolve({ rows: [] }),
    query(dashboardActivitySql(scope.sql), scope.values)
  ]);
  const tickets = ticketRows.rows;
  const closed = ticket => ['RESOLVED', 'CLOSED'].includes(ticket.status);
  const baseStats = buildTicketStats(tickets);
  const byDay = activityRows.rows;
  res.json({ stats: {
    ...baseStats,
    customers: people.rows.filter(u => u.role === 'CUSTOMER').length,
    agents: people.rows.filter(u => u.role === 'AGENT' && u.is_active).length,
    avgResponseMinutes: null
  }, byDay, byCategory: categoryRows.rows,
  byPriority: priorities.map(name => ({ name, count: tickets.filter(t => t.priority === name).length })).filter(x => x.count),
  agentPerformance: isAdmin ? people.rows.filter(u => u.role === 'AGENT').map(agent => ({ name: agent.name, assigned: tickets.filter(t => t.agentId === agent.id).length, resolved: tickets.filter(t => t.agentId === agent.id && closed(t)).length })) : [],
  satisfactionTrend: byDay.map(item => ({ day: item.day, average: null, count: 0 })) });
}));

app.post('/api/support/chat', authorize('ADMIN', 'AGENT', 'CUSTOMER'), asyncRoute(async (req, res) => {
  const message = validateText(req.body.message, 'Message', 1, 2000);
  const result = await handleSupportMessage({ message, user: req.user, query });
  res.json({ sessionId: req.body.sessionId || randomUUID(), ...result });
}));
app.post('/api/support/escalate', authorize('CUSTOMER'), asyncRoute(async (req, res) => {
  const category = await query("SELECT name FROM ticket_categories WHERE name = 'General Inquiry' AND is_active = TRUE LIMIT 1");
  const reference = `TKT-${Date.now().toString().slice(-8)}-${randomBytes(2).toString('hex').toUpperCase()}`;
  const ticketId = await withTransaction(async client => {
    const inserted = await client.query(`INSERT INTO tickets (reference, user_id, title, description, category, priority, status, ai_summary)
      VALUES ($1,$2,$3,$4,$5,'MEDIUM','OPEN',$3) RETURNING id`, [reference, req.user.id, String(req.body.subject || 'Help requested from the support assistant').slice(0, 180), 'Customer requested a human support agent through the support assistant.', category.rows[0]?.name || 'General Inquiry']);
    await client.query('INSERT INTO messages (ticket_id, sender_id, message) VALUES ($1,$2,$3)', [inserted.rows[0].id, req.user.id, 'Customer requested a human support agent through the support assistant.']);
    return inserted.rows[0].id;
  });
  res.status(201).json({ ticket: { reference, id: ticketId } });
}));
app.post('/api/support/suggest-reply', authorize('ADMIN', 'AGENT'), asyncRoute(async (req, res) => {
  const ticket = await getTicket(req.body.ticketId, req.user);
  if (!ticket) return res.status(404).json({ error: 'Ticket not found.' });
  res.json({ suggestion: `Hi, thank you for contacting support about "${ticket.subject}". We are looking into this and will follow up with the next steps shortly.` });
}));

app.get('/api/knowledge', authorize('ADMIN', 'AGENT', 'CUSTOMER'), asyncRoute(async (req, res) => {
  const result = await query(`SELECT id, title, content, published, category_id AS "categoryId", created_at AS "createdAt"
    FROM knowledge_articles ${req.user.role === 'ADMIN' ? '' : 'WHERE published = TRUE'} ORDER BY updated_at DESC`);
  res.json({ articles: result.rows });
}));
app.post('/api/knowledge', authorize('ADMIN'), asyncRoute(async (req, res) => {
  const result = await query(`INSERT INTO knowledge_articles (title, content, published) VALUES ($1,$2,$3)
    RETURNING id, title, content, published, category_id AS "categoryId", created_at AS "createdAt"`, [validateText(req.body.title, 'Title', 3, 180), validateText(req.body.content, 'Content', 10, 8000), req.body.published !== false]);
  res.status(201).json({ article: result.rows[0] });
}));
app.patch('/api/knowledge/:id', authorize('ADMIN'), asyncRoute(async (req, res) => {
  const old = await query('SELECT title, content, published FROM knowledge_articles WHERE id = $1', [req.params.id]);
  if (!old.rowCount) return res.status(404).json({ error: 'Article not found.' });
  const result = await query(`UPDATE knowledge_articles SET title=$1, content=$2, published=$3, updated_at=NOW() WHERE id=$4
    RETURNING id, title, content, published, category_id AS "categoryId", created_at AS "createdAt"`, [req.body.title === undefined ? old.rows[0].title : validateText(req.body.title, 'Title', 3, 180), req.body.content === undefined ? old.rows[0].content : validateText(req.body.content, 'Content', 10, 8000), typeof req.body.published === 'boolean' ? req.body.published : old.rows[0].published, req.params.id]);
  res.json({ article: result.rows[0] });
}));
app.delete('/api/knowledge/:id', authorize('ADMIN'), asyncRoute(async (req, res) => { await query('DELETE FROM knowledge_articles WHERE id=$1', [req.params.id]); res.status(204).end(); }));

app.get('/api/notifications', authorize('ADMIN', 'AGENT', 'CUSTOMER'), asyncRoute(async (req, res) => {
  const result = await query(`SELECT id, user_id AS "userId", ticket_id AS "ticketId", type, title, body,
      read_at AS "readAt", created_at AS "createdAt"
    FROM notifications WHERE user_id=$1 ORDER BY created_at DESC LIMIT 50`, [req.user.id]);
  const unread = await query('SELECT COUNT(*)::int AS count FROM notifications WHERE user_id=$1 AND read_at IS NULL', [req.user.id]);
  res.json({ notifications: result.rows, unread: unread.rows[0].count });
}));
app.patch('/api/notifications/:id/read', authorize('ADMIN', 'AGENT', 'CUSTOMER'), asyncRoute(async (req, res) => {
  const result = await query(`UPDATE notifications SET read_at=COALESCE(read_at,NOW())
    WHERE id=$1 AND user_id=$2 RETURNING id, user_id AS "userId", ticket_id AS "ticketId", type, title, body,
      read_at AS "readAt", created_at AS "createdAt"`, [req.params.id, req.user.id]);
  if (!result.rowCount) return res.status(404).json({ error: 'Notification not found.' });
  res.json({ notification: result.rows[0] });
}));
app.post('/api/notifications/read-all', authorize('ADMIN', 'AGENT', 'CUSTOMER'), asyncRoute(async (req, res) => {
  const result = await query('UPDATE notifications SET read_at=NOW() WHERE user_id=$1 AND read_at IS NULL', [req.user.id]);
  res.json({ ok: true, updated: result.rowCount });
}));
app.post('/api/tickets/:id/feedback', authorize('CUSTOMER'), asyncRoute(async (req, res) => {
  const rating = Number(req.body.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return res.status(400).json({ error: 'Rating must be from 1 to 5.' });
  const result = await query(`UPDATE tickets SET rating=$1, feedback_comment=$2, updated_at=NOW()
    WHERE id=$3 AND user_id=$4 AND status IN ('RESOLVED','CLOSED') RETURNING id`, [rating, String(req.body.comment || '').slice(0, 1000), req.params.id, req.user.id]);
  if (!result.rowCount) return res.status(404).json({ error: 'Resolved ticket not found.' });
  res.json({ ok: true });
}));

app.use((error, _req, res, _next) => {
  if (error.code === '23505') return res.status(409).json({ error: 'That email, category, or ticket reference already exists.' });
  if (error.code === '22P02') return res.status(400).json({ error: 'Invalid identifier or value.' });
  if (error.code === '23503' || error.code === '23514') return res.status(400).json({ error: 'The supplied data does not satisfy a database relationship or allowed value.' });
  if (error.code === 'DB_CONFIG' || ['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'ECONNRESET', '28P01', '3D000', '08001', '08006'].includes(error.code)) return res.status(503).json({ error: describeDatabaseError(error) });
  if (error.code === '42P01' || error.code === '42703') return res.status(503).json({ error: 'The database schema is missing or outdated. Run npm run db:setup and restart the API.' });
  if (process.env.NODE_ENV !== 'production') console.error('API error:', { code: error.code || null, message: error.message || 'Unknown error' });
  res.status(error.status || 500).json({ error: error.status ? error.message : 'An unexpected server error occurred.' });
});

const port = Number(process.env.PORT || 5000);
app.listen(port, 'localhost', () => console.log(`Support API listening at http://localhost:${port}`));

