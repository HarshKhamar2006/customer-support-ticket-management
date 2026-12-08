export const SUPPORT_FAQS = [
  { keywords: ['login', 'sign in', 'signin', 'cannot log in', "can't log in"], answer: 'For sign-in trouble, check that your email is spelled correctly and that Caps Lock is off. This project does not currently provide self-service password resets. If you still cannot sign in, ask a support agent for help. Never share your password in chat.' },
  { keywords: ['password', 'forgot password', 'reset password'], answer: 'This project does not currently provide self-service password resets. Please contact a support agent for account help, and never share your password in chat.' },
  { keywords: ['billing', 'payment', 'invoice', 'refund', 'charge'], answer: 'I do not have an approved billing policy answer in this support guide. I can help you create a ticket or connect you with a support agent.' },
  { keywords: ['account', 'profile', 'email'], answer: 'For account changes that are not available in your profile, create a support ticket with the details. Do not include your password or other sensitive credentials.' },
  { keywords: ['technical', 'error', 'bug', 'not working', 'broken', 'problem'], answer: 'Please try refreshing the page and note the exact error and what you were doing. If the issue continues, create a support ticket and include those details.' },
  { keywords: ['hours', 'business hours', 'response time'], answer: 'I do not have approved support-hours or response-time information. Please create a ticket and the support team can confirm.' }
];

const includesAny = (text, phrases) => phrases.some(phrase => text.includes(phrase));

export async function handleSupportMessage({ message, user, query }) {
  const text = message.trim().toLowerCase();
  const ref = text.match(/\bTKT-[A-Z0-9-]+\b/i)?.[0].toUpperCase();
  const uuid = text.match(/\b[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/i)?.[0];
  if (ref || uuid) {
    const scope = user.role === 'CUSTOMER' ? 'AND t.user_id=$3' : user.role === 'AGENT' ? 'AND t.assigned_agent=$3' : '';
    const values = [ref || '', uuid || '', ...(scope ? [user.id] : [])];
    const result = await query(`SELECT t.reference,t.title,t.status,t.category,t.priority
      FROM tickets t WHERE (upper(t.reference)=upper($1) OR t.id::text=$2) ${scope} LIMIT 1`, values);
    if (!result.rowCount) return { answer: 'I could not find a ticket with that reference that you are allowed to view. Check the reference and try again.', source: 'rules', needsHuman: true };
    const ticket = result.rows[0];
    return { answer: `Ticket ${ticket.reference}: “${ticket.title}” is currently ${ticket.status.replaceAll('_', ' ').toLowerCase()}. Category: ${ticket.category}. Priority: ${ticket.priority.toLowerCase()}.`, source: 'database', needsHuman: false };
  }

  if (includesAny(text, ['my tickets', 'my ticket', 'ticket history', 'recent tickets'])) {
    const scope = user.role === 'CUSTOMER' ? 't.user_id=$1' : user.role === 'AGENT' ? 't.assigned_agent=$1' : 'TRUE';
    const result = await query(`SELECT t.reference,t.title,t.status FROM tickets t WHERE ${scope} ORDER BY t.created_at DESC LIMIT 5`, user.role === 'ADMIN' ? [] : [user.id]);
    if (!result.rowCount) return { answer: 'There are no tickets available in your account yet.', source: 'database', needsHuman: false };
    return { answer: `Here are your recent tickets:\n${result.rows.map(t => `${t.reference} — ${t.title} (${t.status.replaceAll('_', ' ').toLowerCase()})`).join('\n')}`, source: 'database', needsHuman: false };
  }
  if (includesAny(text, ['ticket status', 'status of', 'check ticket', 'track ticket']) || (text.includes('status') && text.includes('ticket'))) {
    return { answer: 'Please send the ticket reference (for example, TKT-12345678) and I will check its current status.', source: 'rules', needsHuman: false };
  }

  const greeting = /^(hi|hello|hey|good morning|good afternoon|good evening)[!.\s]*$/i.test(text);
  if (greeting) return { answer: 'Hello! I can answer basic support FAQs, look up your ticket status, list your recent tickets, or help you create a support ticket. What do you need help with?', source: 'rules', needsHuman: false };

  const articles = await query(`SELECT title,content FROM knowledge_articles
    WHERE published=TRUE AND (position(lower($1) in lower(title))>0 OR position(lower($1) in lower(content))>0
      OR to_tsvector('english',coalesce(title,'') || ' ' || coalesce(content,'')) @@ websearch_to_tsquery('english',$1))
    ORDER BY ts_rank(to_tsvector('english',coalesce(title,'') || ' ' || coalesce(content,'')),websearch_to_tsquery('english',$1)) DESC, updated_at DESC LIMIT 1`, [message]);
  if (articles.rowCount) return { answer: `From the approved help article “${articles.rows[0].title}”: ${articles.rows[0].content}`, source: 'knowledge_base', needsHuman: false };

  const faq = SUPPORT_FAQS.find(item => includesAny(text, item.keywords));
  if (faq) return { answer: faq.answer, source: 'rules', needsHuman: false };
  return { answer: 'I do not have a matching answer in the approved help articles or support FAQs. I can help you create a support ticket or you can ask for a human support agent.', source: 'rules', needsHuman: true };
}
