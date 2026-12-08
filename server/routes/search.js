import { Router } from 'express';

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

export function createSearchRouter({ query, authorize }) {
  const router = Router();

  router.get('/', authorize('ADMIN', 'AGENT', 'CUSTOMER'), asyncRoute(async (req, res) => {
    const term = String(req.query.q || '').trim();
    if (term.length < 2 || term.length > 120) {
      return res.status(400).json({ error: 'Search must be between 2 and 120 characters.' });
    }

    const scope = req.user.role === 'CUSTOMER'
      ? { sql: 'AND t.user_id = $2', values: [req.user.id] }
      : req.user.role === 'AGENT'
        ? { sql: 'AND t.assigned_agent = $2', values: [req.user.id] }
        : { sql: '', values: [] };

    const tickets = await query(`SELECT t.id, t.reference, t.title, t.status, t.category, t.priority
      FROM tickets t
      WHERE position(lower($1) in lower(concat_ws(' ', t.title, t.description, t.reference, t.status, t.category, t.id::text))) > 0
      ${scope.sql}
      ORDER BY t.updated_at DESC
      LIMIT 10`, [term, ...scope.values]);

    const articles = await query(`SELECT id, title, content
      FROM knowledge_articles
      WHERE position(lower($1) in lower(concat_ws(' ', title, content))) > 0
        AND (published = TRUE OR $2::boolean = TRUE)
      ORDER BY updated_at DESC
      LIMIT 5`, [term, req.user.role === 'ADMIN']);

    const results = [
      ...tickets.rows.map(ticket => ({
        type: 'ticket', id: ticket.id, reference: ticket.reference, title: ticket.title,
        status: ticket.status, category: ticket.category, priority: ticket.priority
      })),
      ...articles.rows.map(article => ({
        type: 'article', id: article.id, title: article.title,
        excerpt: article.content.length > 180 ? `${article.content.slice(0, 177)}...` : article.content
      }))
    ];
    res.json({ query: term, results });
  }));

  return router;
}
