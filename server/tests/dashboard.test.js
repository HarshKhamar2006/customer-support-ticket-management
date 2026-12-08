import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTicketStats, COMPLETED_STATUSES, WAITING_STATUS, dashboardActivitySql } from '../services/dashboard.js';

test('dashboard status totals use the schema statuses and count closed as completed', () => {
  const stats = buildTicketStats([
    { status: 'OPEN', rating: null },
    { status: WAITING_STATUS, rating: null },
    { status: 'RESOLVED', rating: 4 },
    { status: 'CLOSED', rating: 5 },
    { status: 'ESCALATED', rating: null }
  ]);
  assert.equal(stats.total, 5);
  assert.equal(stats.open, 2);
  assert.equal(stats.pending, 1);
  assert.equal(stats.resolved, 2);
  assert.equal(stats.satisfaction, 4.5);
  assert.equal(stats.feedbackCount, 2);
  assert.deepEqual([...COMPLETED_STATUSES], ['RESOLVED', 'CLOSED']);
});

test('dashboard with no customer ratings returns null and zero count', () => {
  assert.deepEqual(buildTicketStats([{ status: 'OPEN', rating: null }]), {
    total: 1, open: 1, pending: 0, resolved: 0, satisfaction: null, feedbackCount: 0
  });
});

test('activity SQL uses resolved_at, UTC dates, and a seven-day zero-filled calendar', () => {
  const sql = dashboardActivitySql('t.user_id = $1');
  assert.match(sql, /generate_series\(bounds\.today - 6, bounds\.today/);
  assert.match(sql, /t\.created_at AT TIME ZONE 'UTC'/);
  assert.match(sql, /t\.resolved_at AT TIME ZONE 'UTC'/);
  assert.match(sql, /COALESCE\(created\.count, 0\)/);
  assert.match(sql, /COALESCE\(resolved\.count, 0\)/);
  assert.match(sql, /t\.user_id = \$1/);
});
