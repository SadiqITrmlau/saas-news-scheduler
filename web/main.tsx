import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';
import { EmailSettings } from './EmailSettings.js';
type Article = {id:number;title:string;url:string;summary:string;source:string;published_at:string;category:string;
  score:number;summary_method?:string;related_sources?:{source:string;url:string}[]};
type Run = {id:number;status:string;started_at:string;article_count:number};
type Brief = {run:Run|null;articles:Article[]};
type Digest = {scheduledAt:string|null;items:Article[]};
function App() {
  const [brief,setBrief] = useState<Brief>({run:null,articles:[]});
  const [digest,setDigest] = useState<Digest|null>(null);
  const [next,setNext] = useState('');
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const [filter,setFilter] = useState('All');
  const [history,setHistory] = useState<Run[]>([]);
  async function refresh() {
    try {
      const get = async (url:string) => { const r=await fetch(url); if(!r.ok) throw new Error('Request failed'); return r.json(); };
      const [b,s,h,d] = await Promise.all([get('/api/briefings/latest'),get('/api/scheduler/status'),get('/api/runs'),get('/api/digest/current')]);
      setBrief(b); setDigest(d); setNext(s.nextRun); setBusy(s.running); setHistory(h); setError('');
    } catch { setError('Unable to reach the news service.'); }
  }
  useEffect(()=>{void refresh(); const t=setInterval(()=>void refresh(),30000); return ()=>clearInterval(t);},[]);
  async function collect() {
    setBusy(true); setError('');
    try {const r=await fetch('/api/runs',{method:'POST'}); if(!r.ok) throw new Error('Collection could not start');}
    catch(e) {setError(String(e));}
    finally {await refresh();}
  }
  const fmt = (s:string) => new Date(s).toLocaleString();
  const displayed=digest?.scheduledAt?digest.items:brief.articles.slice(0,5);
  const categories = ['All',...new Set(displayed.map(a=>a.category))];
  return <main>
    <header><div><small>NEWS INTELLIGENCE</small><h1>SaaS & Software Briefing</h1>
      <p>Fresh articles from the past 24 hours, collected every two hours.</p></div>
      <button disabled={busy} onClick={()=>void collect()}>{busy?'Collecting…':'Collect now'}</button></header>
    {error&&<aside>{error}</aside>}
    <section className="stats"><div><small>Briefing run</small><strong>{brief.run?fmt(brief.run.started_at):'Waiting'}</strong></div>
      <div><small>Next scheduled run</small><strong>{next?fmt(next):'—'}</strong></div>
      <div><small>Articles in briefing</small><strong>{displayed.length}</strong></div>
      <div><small>Status</small><strong>{brief.run?.status??'Waiting'}</strong></div></section>
    <h2>Top 5 news digest</h2>
    {digest?.scheduledAt&&<p>Updated {fmt(digest.scheduledAt)}</p>}
    <nav>{categories.map(c=><button key={c} className={filter===c?'active':''} onClick={()=>setFilter(c)}>{c}</button>)}</nav>
    <section className="cards">{displayed.filter(a=>filter==='All'||a.category===filter).map(a=>
      <article key={a.id}><small>{a.category} · {a.source} · Relevance {a.score}/100</small><h3><a href={a.url} target="_blank" rel="noreferrer">{a.title}</a></h3>
      <p>{a.summary}</p><footer>{a.summary_method==='openai'?'AI summary':a.summary_method==='codex'?'Codex summary':'Local extract'} · {fmt(a.published_at)} · <a href={a.url} target="_blank" rel="noreferrer">Read original ↗</a>
      {(a.related_sources?.length??0)>1&&<details><summary>Related coverage</summary>{a.related_sources?.map(s=>
        <div key={s.url}><a href={s.url} target="_blank" rel="noreferrer">{s.source} ↗</a></div>)}</details>}</footer></article>)}</section>
    {!displayed.length&&<p>No qualifying stories in the current digest. Check run history for source failures.</p>}
    <h2>Delivery settings</h2><EmailSettings/>
    <h2>Run history</h2><section className="history">{history.slice(0,10).map(r=>
      <p key={r.id}>#{r.id} · {fmt(r.started_at)} · {r.status} · {r.article_count} articles</p>)}</section>
  </main>;
}
createRoot(document.getElementById('root')!).render(<App/>);

