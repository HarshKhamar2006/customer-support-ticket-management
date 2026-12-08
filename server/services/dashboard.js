export const COMPLETED_STATUSES = new Set(['RESOLVED', 'CLOSED']);
export const WAITING_STATUS = 'WAITING_FOR_CUSTOMER';

export function buildTicketStats(tickets) {
  const rated = tickets.filter(ticket => ticket.rating !== null && ticket.rating !== undefined);
  return {
    total: tickets.length,
    open: tickets.filter(ticket => ['OPEN', 'IN_PROGRESS', 'ESCALATED'].includes(ticket.status)).length,
    pending: tickets.filter(ticket => ticket.status === WAITING_STATUS).length,
    resolved: tickets.filter(ticket => COMPLETED_STATUSES.has(ticket.status)).length,
    satisfaction: rated.length ? Math.round(rated.reduce((sum, ticket) => sum + Number(ticket.rating), 0) / rated.length * 10) / 10 : null,
    feedbackCount: rated.length
  };
}

export const dashboardActivitySql = scope => `
  WITH bounds AS (
    SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date AS today
  ), days AS (
    SELECT generate_series(bounds.today - 6, bounds.today, INTERVAL '1 day')::date AS day
    FROM bounds
  ), created AS (
    SELECT (t.created_at AT TIME ZONE 'UTC')::date AS day, COUNT(*)::int AS count
    FROM tickets t CROSS JOIN bounds
    WHERE ${scope}
      AND t.created_at >= ((bounds.today - 6)::timestamp AT TIME ZONE 'UTC')
      AND t.created_at < ((bounds.today + 1)::timestamp AT TIME ZONE 'UTC')
    GROUP BY 1
  ), resolved AS (
    SELECT (t.resolved_at AT TIME ZONE 'UTC')::date AS day, COUNT(*)::int AS count
    FROM tickets t CROSS JOIN bounds
    WHERE ${scope}
      AND t.resolved_at >= ((bounds.today - 6)::timestamp AT TIME ZONE 'UTC')
      AND t.resolved_at < ((bounds.today + 1)::timestamp AT TIME ZONE 'UTC')
    GROUP BY 1
  )
  SELECT to_char(days.day, 'Mon DD') AS day,
    COALESCE(created.count, 0)::int AS created,
    COALESCE(resolved.count, 0)::int AS resolved
  FROM days
  LEFT JOIN created USING (day)
  LEFT JOIN resolved USING (day)
  ORDER BY days.day`;
