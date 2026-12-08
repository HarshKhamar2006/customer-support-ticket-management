import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createSearchRouter } from '../routes/search.js';

async function runSearch(role, queryText = 'billing') {
  const calls = [];
  const query = async (sql, values) => {
    calls.push({ sql, values });
    if (sql.includes('FROM tickets')) return { rows: [{ id: 't-1', reference: 'TKT-1', title: 'Billing help', status: 'OPEN', category: 'Billing', priority: 'MEDIUM' }] };
    return { rows: [{ id: 'a-1', title: 'Billing guide', content: 'Approved billing instructions.' }] };
  };
  const app = express();
  app.use('/search', createSearchRouter({ query, authorize: () => (req, _res, next) => { req.user = { id: 'user-1', role }; next(); } }));
  const server = await new Promise(resolve => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/search?q=${encodeURIComponent(queryText)}`);
    return { response, calls };
  } finally { await new Promise(resolve => server.close(resolve)); }
}

test('customer ticket search is scoped to their own tickets and only published articles', async () => {
  const { response, calls } = await runSearch('CUSTOMER');
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).results.map(x => x.type), ['ticket', 'article']);
  assert.match(calls[0].sql, /t\.user_id = \$2/);
  assert.deepEqual(calls[0].values, ['billing', 'user-1']);
  assert.match(calls[1].sql, /published = TRUE OR \$2::boolean = TRUE/);
  assert.equal(calls[1].values[1], false);
});

test('agent search scopes tickets to assignments', async () => {
  const { calls } = await runSearch('AGENT');
  assert.match(calls[0].sql, /t\.assigned_agent = \$2/);
});

test('admin search can include unpublished articles without ticket scope', async () => {
  const { calls } = await runSearch('ADMIN');
  assert.doesNotMatch(calls[0].sql, /assigned_agent|user_id = \$2/);
  assert.equal(calls[1].values[1], true);
});

test('search validates query length', async () => {
  const { response, calls } = await runSearch('CUSTOMER', 'x');
  assert.equal(response.status, 400);
  assert.equal(calls.length, 0);
});
