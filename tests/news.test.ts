import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { canonicalUrl, nextBoundary, processArticle } from '../src/process.js';
import { openDatabase } from '../src/db.js';
import { Collector, fetchFeed } from '../src/collector.js';
import { createApp } from '../src/app.js';
import { pageMetadata, verifyArticle } from '../src/verify.js';

class TestCollector extends Collector {
  constructor(db:PGlite, fetcher:typeof fetchFeed) {
    super(db,fetcher,async a=>({article:{...a,checkedAt:new Date().toISOString(),dateBasis:'feed'},reason:'verified'}));
  }
}

const now = Date.parse('2026-12-27T12:00:00Z');
const item = {title:'New SaaS platform launches',link:'https://example.com/news?utm_source=rss',
  pubDate:'Sun, 27 Dec 2026 10:00:00 GMT',contentSnippet:'A new business software platform.'};
describe('article processing', () => {
  it('removes tracking parameters and fragments', () => {
    expect(canonicalUrl('https://example.com/a?utm_source=x&b=2#top')).toBe('https://example.com/a?b=2');
  });
  it('rejects invalid URLs', () => expect(canonicalUrl('file:///a')).toBeNull());
  it('classifies and preserves publication time', () => {
    expect(processArticle(item,now)).toMatchObject({category:'SaaS',publishedAt:'2026-12-27T10:00:00.000Z'});
  });
  it('rejects old articles at the 24-hour boundary', () => {
    expect(processArticle({...item,pubDate:'2026-12-26T12:00:00Z'},now)).toBeNull();
  });
  it('accepts articles just inside the window', () => {
    expect(processArticle({...item,pubDate:'2026-12-26T12:00:00.001Z'},now)).not.toBeNull();
  });
  it('rejects future dates', () => expect(processArticle({...item,pubDate:'2026-12-27T12:01:00Z'},now)).toBeNull());
  it('rejects missing and timezone-free dates', () => {
    expect(processArticle({...item,pubDate:''},now)).toBeNull();
    expect(processArticle({...item,pubDate:'2026-12-27T10:00:00'},now)).toBeNull();
  });
  it('rejects unrelated content', () => {
    expect(processArticle({...item,title:'Weekend football',contentSnippet:'Match results'},now)).toBeNull();
  });
  it('cleans markup from summaries', () => {
    expect(processArticle({...item,contentSnippet:'<p>Cloud &amp; tools</p>'},now)?.summary).toBe('Cloud & tools');
  });
  it('aligns the next run to a two-hour UTC boundary', () => {
    expect(new Date(nextBoundary(now)).toISOString()).toBe('2026-12-27T14:00:00.000Z');
    expect(new Date(nextBoundary(now+1)).toISOString()).toBe('2026-12-27T14:00:00.000Z');
  });
  it('parses a real RSS document', async () => {
    const xml = '<rss version="2.0"><channel><title>Test</title><item><title>SaaS launch</title><link>https://example.com/a</link><pubDate>Sun, 27 Dec 2026 10:00:00 GMT</pubDate></item></channel></rss>';
    vi.stubGlobal('fetch',vi.fn(async()=>new Response(xml)));
    try { expect((await fetchFeed('https://example.com/feed'))[0].title).toBe('SaaS launch'); }
    finally { vi.unstubAllGlobals(); }
  });
  it('uses Atom published rather than updated', async () => {
    const xml = '<feed xmlns="http://www.w3.org/2005/Atom"><title>Test</title><entry><title>SaaS launch</title><link href="https://example.com/a"/><published>2026-12-25T10:00:00Z</published><updated>2026-12-27T10:00:00Z</updated></entry></feed>';
    vi.stubGlobal('fetch',vi.fn(async()=>new Response(xml)));
    try { expect(processArticle((await fetchFeed('https://example.com/feed'))[0],now)).toBeNull(); }
    finally { vi.unstubAllGlobals(); }
  });
  it('rejects Atom entries with only an updated timestamp', async () => {
    const xml = '<feed xmlns="http://www.w3.org/2005/Atom"><title>Test</title><entry><title>SaaS launch</title><link href="https://example.com/a"/><updated>2026-12-27T10:00:00Z</updated></entry></feed>';
    vi.stubGlobal('fetch',vi.fn(async()=>new Response(xml)));
    try { expect(processArticle((await fetchFeed('https://example.com/feed'))[0],now)).toBeNull(); }
    finally { vi.unstubAllGlobals(); }
  });
  it('extracts publication and canonical metadata in either attribute order', () => {
    expect(pageMetadata('<meta content="2026-12-27T10:00:00Z" property="article:published_time"><link href="/a" rel="canonical">'))
      .toEqual({published:'2026-12-27T10:00:00Z',canonical:'/a'});
  });
  it('reads an article publication date from JSON-LD', () => {
    const html='<script type="application/ld+json">{"@graph":[{"@type":"NewsArticle","datePublished":"2026-12-27T09:00:00Z","dateModified":"2026-12-27T11:00:00Z"}]}</script>';
    expect(pageMetadata(html).published).toBe('2026-12-27T09:00:00Z');
  });
  it('checks the resolved article and prefers its publication time', async () => {
    const response=new Response('<html><head><meta property="article:published_time" content="2026-12-27T09:00:00Z"></head></html>',{headers:{'content-type':'text/html'}});
    Object.defineProperty(response,'url',{value:'https://example.com/actual'});
    vi.stubGlobal('fetch',vi.fn(async()=>response));
    try {
      const result=await verifyArticle(processArticle(item,now)!,now);
      expect(result.article).toMatchObject({url:'https://example.com/actual',dateBasis:'page',publishedAt:'2026-12-27T09:00:00.000Z'});
    } finally { vi.unstubAllGlobals(); }
  });
  it('rejects stale page dates even when the feed says fresh', async () => {
    const response=new Response('<head><meta itemprop="datePublished" content="2026-12-24T10:00:00Z"></head>',{headers:{'content-type':'text/html'}});
    Object.defineProperty(response,'url',{value:'https://example.com/a'});
    vi.stubGlobal('fetch',vi.fn(async()=>response));
    try { expect((await verifyArticle(processArticle(item,now)!,now)).reason).toBe('outside_window'); }
    finally { vi.unstubAllGlobals(); }
  });
  it('rejects failed page responses', async () => {
    vi.stubGlobal('fetch',vi.fn(async()=>new Response('',{status:404})));
    try { expect((await verifyArticle(processArticle(item,now)!,now)).reason).toBe('http_404'); }
    finally { vi.unstubAllGlobals(); }
  });
  it('labels feed-only date evidence', async () => {
    const response=new Response('<head></head>',{headers:{'content-type':'text/html'}});
    Object.defineProperty(response,'url',{value:'https://example.com/a'});
    vi.stubGlobal('fetch',vi.fn(async()=>response));
    try { expect((await verifyArticle(processArticle(item,now)!,now)).article?.dateBasis).toBe('feed'); }
    finally { vi.unstubAllGlobals(); }
  });
});

describe('database, collection and API', () => {
  let db: PGlite;
  beforeAll(async()=> { db=await openDatabase('memory://'); });
  afterAll(async()=> { await db.close(); });
  const fresh = () => [{title:'SaaS workflow launch',link:'https://example.com/launch',
    pubDate:new Date(Date.now()-60000).toUTCString(),contentSnippet:'A new workflow product.'}];
  it('seeds seven sources', async()=> {
    expect((await db.query('SELECT * FROM sources')).rows).toHaveLength(7);
  });
  it('persists articles and suppresses repeat delivery', async()=> {
    const c=new TestCollector(db,async()=>fresh());
    expect((await c.run()).count).toBe(1);
    expect((await c.run()).count).toBe(0);
    expect((await db.query('SELECT * FROM articles')).rows).toHaveLength(1);
    expect((await db.query<{date_basis:string}>('SELECT date_basis FROM articles')).rows[0].date_basis).toBe('feed');
  });
  it('does not repeat a scheduled slot', async()=> {
    const c=new TestCollector(db,async()=>[]);
    const slot='2026-12-27T12:00:00Z';
    await c.run(slot);
    expect(await c.run(slot)).toEqual({skipped:true});
  });
  it('records partial source failure', async()=> {
    const c=new TestCollector(db,async url=>{if(url.includes('github')) throw new Error('offline'); return [];});
    const result=await c.run();
    expect(result.errors).toHaveLength(1);
    const row=(await db.query<{status:string}>('SELECT status FROM runs WHERE id=$1',[result.id])).rows[0];
    expect(row.status).toBe('partial');
  });
  it('keeps the last nonempty fresh briefing after an empty run', async()=> {
    await new TestCollector(db,async()=>[]).run();
    const app=createApp(db,new TestCollector(db,async()=>[]));
    try {
      const result=await app.inject({method:'GET',url:'/api/briefings/latest'});
      expect(result.json().articles).toHaveLength(1);
    } finally { await app.close(); }
  });
  it('records total source failure', async()=> {
    const c=new TestCollector(db,async()=>{throw new Error('offline');});
    const result=await c.run();
    expect((await db.query<{status:string}>('SELECT status FROM runs WHERE id=$1',[result.id])).rows[0].status).toBe('failed');
  });
  it('prevents overlapping collections', async()=> {
    let release!:()=>void;
    const gate=new Promise<void>(r=>{release=r;});
    const c=new TestCollector(db,async()=>{await gate; return [];});
    const first=c.run();
    await expect(c.run()).rejects.toThrow('already running');
    release(); await first;
  });
  it('serves briefing, status, sources and history through HTTP', async()=> {
    const app=createApp(db,new TestCollector(db,async()=>[]));
    try {
      for(const url of ['/api/briefings/latest','/api/scheduler/status','/api/sources','/api/runs','/api/articles']) {
        expect((await app.inject({method:'GET',url})).statusCode).toBe(200);
      }
      expect((await app.inject({method:'POST',url:'/api/runs'})).statusCode).toBe(201);
    } finally { await app.close(); }
  });
});

