import test from 'node:test';
import assert from 'node:assert/strict';
import { handleSupportMessage } from '../services/support-chat.js';

const customer = { id: 'customer-id', role: 'CUSTOMER' };
const faqQuery = async sql => ({ rowCount: 0, rows: [] });

test('predefined login FAQ avoids sensitive password requests', async () => {
  const result = await handleSupportMessage({ message: 'I forgot my password and cannot login', user: customer, query: faqQuery });
  assert.equal(result.source, 'rules');
  assert.match(result.answer, /self-service password resets/);
  assert.match(result.answer, /Never share your password/);
});

test('ticket status comes from PostgreSQL and is scoped to the customer', async () => {
  let sqlText, parameters;
  const query = async (sql, values) => {
    sqlText = sql; parameters = values;
    return { rowCount: 1, rows: [{ reference: 'TKT-12345678', title: 'Cannot sign in', status: 'WAITING_FOR_CUSTOMER', category: 'Account Issues', priority: 'HIGH' }] };
  };
  const result = await handleSupportMessage({ message: 'What is the status of TKT-12345678?', user: customer, query });
  assert.match(sqlText, /t\.user_id=\$3/);
  assert.deepEqual(parameters, ['TKT-12345678', '', customer.id]);
  assert.match(result.answer, /currently waiting for customer/);
  assert.equal(result.source, 'database');
});

test('unavailable or unauthorized ticket references are never fabricated', async () => {
  const query = async () => ({ rowCount: 0, rows: [] });
  const result = await handleSupportMessage({ message: 'check TKT-UNKNOWN', user: customer, query });
  assert.match(result.answer, /could not find a ticket/);
  assert.doesNotMatch(result.answer, /OPEN|RESOLVED/);
});

test('recent ticket listing comes from scoped database results', async () => {
  let sqlText;
  const query = async sql => { sqlText = sql; return { rowCount: 1, rows: [{ reference: 'TKT-12345678', title: 'Example', status: 'OPEN' }] }; };
  const result = await handleSupportMessage({ message: 'show my tickets', user: customer, query });
  assert.match(sqlText, /t\.user_id=\$1/);
  assert.match(result.answer, /TKT-12345678/);
});

test('unknown requests suggest a human or ticket without inventing policy', async () => {
  const result = await handleSupportMessage({ message: 'What is your secret warranty policy?', user: customer, query: faqQuery });
  assert.match(result.answer, /do not have a matching answer/);
  assert.match(result.answer, /support ticket/);
});
