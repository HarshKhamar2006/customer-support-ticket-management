import { FormEvent, useState } from 'react';
import { api } from '../services/api';
import { Bot, Send, User, Headphones, Sparkles } from 'lucide-react';

type Msg = { role: 'assistant' | 'user'; content: string; source?: 'rules' | 'database' | 'knowledge_base' | 'ticket' };
type TicketDraftStep = 'subject' | 'description' | null;

export default function Chat() {
  const [messages, setMessages] = useState<Msg[]>([{ role: 'assistant', content: 'Hello! I can answer common support questions, find your ticket status, or help create a support ticket. What do you need help with?', source: 'rules' }]);
  const [text, setText] = useState('');
  const [sessionId, setSessionId] = useState('');
  const [busy, setBusy] = useState(false);
  const [escalating, setEscalating] = useState(false);
  const [ticket, setTicket] = useState('');
  const [error, setError] = useState('');
  const [ticketStep, setTicketStep] = useState<TicketDraftStep>(null);
  const [ticketSubject, setTicketSubject] = useState('');

  async function send(event: FormEvent) {
    event.preventDefault();
    const question = text.trim();
    if (!question || busy) return;
    setText('');
    setError('');
    setMessages(current => [...current, { role: 'user', content: question }]);
    setBusy(true);
    try {
      if (ticketStep === 'subject') {
        setTicketSubject(question);
        setTicketStep('description');
        setMessages(current => [...current, { role: 'assistant', content: 'Please describe the problem. Include any error message you see, but do not include your password or payment details.' }]);
        return;
      }
      if (ticketStep === 'description') {
        const result = await api<{ ticket: { reference: string } }>('/tickets', { method: 'POST', body: JSON.stringify({ subject: ticketSubject, description: question }) });
        setTicket(result.ticket.reference);
        setTicketStep(null);
        setTicketSubject('');
        setMessages(current => [...current, { role: 'assistant', content: `Your support ticket ${result.ticket.reference} has been created. You can track its status from your Tickets page.`, source: 'ticket' }]);
        return;
      }
      if (/\b(create|open|submit|make)\b.*\b(ticket|request)\b/i.test(question)) {
        setTicketStep('subject');
        setMessages(current => [...current, { role: 'assistant', content: 'I can create a ticket for you. What should the ticket subject be?' }]);
        return;
      }
      const history = messages.slice(-8).map(item => ({ role: item.role, content: item.content }));
      const result = await api<{ sessionId: string; answer: string; needsHuman: boolean; source: Msg['source'] }>('/support/chat', { method: 'POST', body: JSON.stringify({ message: question, sessionId: sessionId || undefined, history }) });
      setSessionId(result.sessionId);
      setMessages(current => [...current, { role: 'assistant', content: result.answer, source: result.source }]);
    } catch (e: any) {
      setError(e.message || 'The support request could not be completed. Please retry.');
    } finally {
      setBusy(false);
    }
  }

  async function escalate() {
    if (escalating || ticket) return;
    setEscalating(true);
    setError('');
    try {
      const result = await api<{ ticket: { reference: string } }>('/support/escalate', { method: 'POST', body: JSON.stringify({ sessionId, subject: 'Human support requested from support assistant' }) });
      setTicket(result.ticket.reference);
    } catch (e: any) {
      setError(e.message || 'A support agent could not be requested. Please retry.');
    } finally {
      setEscalating(false);
    }
  }

  return <><div className="page-heading"><div><div className="eyebrow">HERE WHEN YOU NEED US</div><h1>Support Assistant</h1><p>Rule-based help, approved FAQs, and live ticket lookups.</p></div><span className="online-pill"><i/> Available</span></div><section className="chat-panel"><header className="chat-header"><div className="bot-avatar"><Bot/></div><div><b>Horizon Support Assistant</b><small><i/> Uses FAQs and your PostgreSQL tickets</small></div><button className="outline-button" onClick={escalate} disabled={escalating||!!ticket}><Headphones size={15}/> {escalating?'Creating request…':'Talk to a person'}</button></header><div className="chat-messages">{messages.map((item,index)=><div key={index} className={`chat-line ${item.role}`}><div className="chat-icon">{item.role==='assistant'?<Bot size={17}/>:<User size={17}/>}</div><div className="chat-bubble">{item.content}{item.source&&<small className="assistant-source">{item.source==='database'?'Ticket data':item.source==='knowledge_base'?'Approved help article':item.source==='ticket'?'Ticket created':'Support guide'}</small>}</div></div>)}{busy&&<div className="chat-line assistant"><div className="chat-icon"><Bot size={17}/></div><div className="chat-bubble typing">Checking support information<span>...</span></div></div>}{ticket&&<div className="ticket-created"><Sparkles size={17}/> Ticket <b>{ticket}</b> is available in your ticket history.</div>}{error&&<p className="error-text" role="alert">{error}</p>}</div><form className="chat-form" onSubmit={send}><input aria-label="Message support" value={text} onChange={event=>setText(event.target.value)} placeholder={ticketStep==='subject'?'Enter a short ticket subject...':ticketStep==='description'?'Describe the issue...':'Ask a support question or enter a ticket ID...'} disabled={busy}/><button className="primary-button" disabled={busy||!text.trim()}><Send size={16}/> Send</button></form><div className="chat-disclaimer">Responses come from predefined support rules, approved help articles, or your authorized ticket data. No external AI service is used.</div></section></>;
}
