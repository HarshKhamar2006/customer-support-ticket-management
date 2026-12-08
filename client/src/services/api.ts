const API = import.meta.env.VITE_API_URL
  ? `${import.meta.env.VITE_API_URL.replace(/\/+$/, '')}/api`
  : import.meta.env.PROD
    ? `${window.location.origin}/api`
    : '/api';
export function setToken(token:string|null) { if (token) localStorage.setItem('support_token',token); else localStorage.removeItem('support_token'); }
export async function api<T>(path:string, init:RequestInit = {}):Promise<T> {
  const response = await fetch(`${API}${path}`, { ...init, headers: { 'Content-Type':'application/json', ...(localStorage.getItem('support_token') ? { Authorization:`Bearer ${localStorage.getItem('support_token')}` } : {}), ...init.headers } });
  if (!response.ok) { const data = await response.json().catch(()=>({})); throw new Error(data.error || `Request failed (${response.status})`); }
  return response.status === 204 ? undefined as T : response.json();
}


