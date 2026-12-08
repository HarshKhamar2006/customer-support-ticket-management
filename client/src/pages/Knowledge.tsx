import { FormEvent, useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { BookOpen, Plus, Search, Trash2 } from 'lucide-react';
import { api } from '../services/api';
import { useAuth } from '../context/Auth';

type Article = { id: string; title: string; content: string; published: boolean; createdAt: string };

export default function Knowledge() {
  const { user } = useAuth();
  const location = useLocation();
  const isAdmin = user?.role === 'ADMIN';
  const [articles, setArticles] = useState<Article[]>([]);
  const [term, setTerm] = useState('');
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function load() { try { const result = await api<{ articles: Article[] }>('/knowledge'); setArticles(result.articles); setError(''); } catch (e: any) { setError(e.message); } }
  useEffect(() => { void load(); }, []);
  useEffect(() => { if (location.hash && articles.length) requestAnimationFrame(() => document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView({ behavior: 'smooth', block: 'center' })); }, [location.hash, articles]);
  async function create(event: FormEvent) { event.preventDefault(); setBusy(true); try { await api('/knowledge', { method: 'POST', body: JSON.stringify({ title, content, published: true }) }); setTitle(''); setContent(''); await load(); } catch (e: any) { setError(e.message); } finally { setBusy(false); } }
  async function toggle(article: Article) { try { await api(`/knowledge/${article.id}`, { method: 'PATCH', body: JSON.stringify({ published: !article.published }) }); await load(); } catch (e: any) { setError(e.message); } }
  async function remove(article: Article) { if (!window.confirm(`Delete “${article.title}”?`)) return; try { await api(`/knowledge/${article.id}`, { method: 'DELETE' }); await load(); } catch (e: any) { setError(e.message); } }
  const visible = articles.filter(a => `${a.title} ${a.content}`.toLowerCase().includes(term.toLowerCase()));
  return <><div className="page-heading"><div><div className="eyebrow">HELP CENTER</div><h1>Knowledge base</h1><p>Approved articles used by the support assistant.</p></div></div>{error && <div className="error-text admin-error">{error}</div>}
    {isAdmin && <form className="panel knowledge-create" onSubmit={create}><h2><Plus size={16}/> Create article</h2><input required minLength={3} maxLength={180} value={title} onChange={e => setTitle(e.target.value)} placeholder="Article title"/><textarea required minLength={10} maxLength={8000} value={content} onChange={e => setContent(e.target.value)} placeholder="Write approved help content..."/><button className="primary-button" disabled={busy || !title.trim() || !content.trim()}>{busy ? 'Saving…' : 'Publish article'}</button></form>}
    <section className="panel knowledge-panel"><div className="knowledge-toolbar"><div><h2>Help articles</h2><p>{articles.length} {articles.length === 1 ? 'article' : 'articles'}</p></div><label className="knowledge-search"><Search size={15}/><input value={term} onChange={e => setTerm(e.target.value)} placeholder="Search articles"/></label></div>{visible.length ? <div className="knowledge-list">{visible.map(article => <article className="knowledge-article" id={`article-${article.id}`} key={article.id}><div className="knowledge-article-heading"><span className="knowledge-icon"><BookOpen size={17}/></span><div><h3>{article.title}</h3><small>{new Date(article.createdAt).toLocaleDateString()}</small></div>{isAdmin && <div className="article-actions"><button className="outline-button" onClick={() => toggle(article)}>{article.published ? 'Unpublish' : 'Publish'}</button><button className="icon-button" aria-label="Delete article" onClick={() => remove(article)}><Trash2 size={15}/></button></div>}</div><p>{article.content}</p></article>)}</div> : <div className="empty-state"><BookOpen size={24}/><b>{term ? 'No matching articles' : 'No published help articles yet'}</b><span>{term ? 'Try a different search term.' : 'Check back later or contact the support team for help.'}</span></div>}</section></>;
}
