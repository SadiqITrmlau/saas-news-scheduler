import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { relevance, sameStory } from '../src/ranking.js';
import { extractive, summarize, type Evidence } from '../src/summarize.js';
import { openDatabase } from '../src/db.js';
import { enrichStories } from '../src/enrich.js';
import { Collector } from '../src/collector.js';
import { createApp } from '../src/app.js';
const now=Date.parse('2026-12-27T12:00:00Z');
const date='2026-12-27T10:00:00Z';
const evidence:Evidence[]=[{title:'Microsoft launches Copilot Studio',summary:'Microsoft released new Copilot Studio features for developers.',url:'https://example.com/a'}];
describe('ranking and story matching',()=>{
  it('ranks concrete software announcements above generic coverage',()=>{
    const strong=relevance('Microsoft launches Copilot Studio for developers','A $10 million investment in software','AI software',date,now);
    const weak=relevance('AI opinion','General commentary','AI software',date,now);
    expect(strong.accepted).toBe(true); expect(strong.score).toBeGreaterThan(weak.score); expect(weak.accepted).toBe(false);
  });
  it('rewards freshness and bounds scores',()=>{
    const a=relevance('SaaS launch','Business software','SaaS',date,now);
    const b=relevance('SaaS launch','Business software','SaaS','2026-12-26T16:00:00Z',now);
    expect(a.score).toBeGreaterThan(b.score); expect(a.score).toBeLessThanOrEqual(100);
  });
  it('penalizes sponsored and opinion titles',()=>{
    expect(relevance('Sponsored SaaS launch','CRM software','SaaS',date,now).score)
      .toBeLessThan(relevance('SaaS launch','CRM software','SaaS',date,now).score);
  });
  it('groups paraphrases of the same announcement',()=>{
    expect(sameStory({title:'Microsoft launches Copilot Studio',publishedAt:date},
      {title:'Microsoft releases new Copilot Studio features',publishedAt:date})).toBe(true);
  });
  it('keeps different products from the same company separate',()=>{
    expect(sameStory({title:'Microsoft launches Copilot Studio',publishedAt:date},
      {title:'Microsoft launches Azure Database',publishedAt:date})).toBe(false);
  });
  it('does not merge old and new announcements',()=>{
    expect(sameStory({title:'Microsoft launches Copilot Studio',publishedAt:date},
      {title:'Microsoft launches Copilot Studio',publishedAt:'2026-12-24T10:00:00Z'})).toBe(false);
  });
  it('groups identical short titles',()=>{
    expect(sameStory({title:'Acme CRM',publishedAt:date},{title:'Acme CRM',publishedAt:date})).toBe(true);
  });
});
describe('summarization',()=>{
  it('labels local fallback when no key is configured',async()=>{
    const r=await summarize(evidence,{apiKey:''});
    expect(r.method).toBe('extractive'); expect(r.note).toContain('not configured');
    expect(r.summary).toBe(extractive(evidence));
  });
  it('sends evidence and parses a structured provider response',async()=>{
    const fetcher=vi.fn(async()=>Response.json({status:'completed',output:[{content:[{type:'output_text',text:JSON.stringify({summary:'Microsoft released Copilot Studio features.'})}]}]}));
    const r=await summarize(evidence,{apiKey:'test-key',model:'test-model',fetcher});
    expect(r).toMatchObject({method:'openai',model:'test-model',summary:'Microsoft released Copilot Studio features.'});
    const request=fetcher.mock.calls as unknown as [string,RequestInit][];
    expect(request[0][0]).toContain('/v1/responses');
    expect(JSON.parse(String(request[0][1].body)).input).toContain('Copilot Studio');
  });
  it('falls back on provider errors and malformed responses',async()=>{
    for (const response of [new Response('',{status:429}),Response.json({output:[]}),Response.json({status:'incomplete'})]) {
      const r=await summarize(evidence,{apiKey:'test',fetcher:async()=>response});
      expect(r.method).toBe('extractive'); expect(r.note).toBeTruthy();
    }
  });
  it('falls back on network failure and limits local length',async()=>{
    const r=await summarize([{...evidence[0],summary:'Long text '.repeat(100)}],{apiKey:'test',fetcher:async()=>{throw Error('offline')}});
    expect(r.method).toBe('extractive'); expect(r.summary.length).toBeLessThanOrEqual(420);
  });
  it('handles empty evidence',async()=>expect((await summarize([],{apiKey:'test'})).summary).toBe(''));
});
describe('story persistence and briefing',()=>{
  let db:PGlite;
  beforeAll(async()=>{vi.stubEnv('OPENAI_API_KEY','');db=await openDatabase('memory://');});
  afterAll(async()=>{await db.close();vi.unstubAllEnvs();});
  it('groups different URLs into one story and preserves both sources',async()=>{
    const published=new Date(Date.now()-60000).toISOString();
    const fetcher=async(url:string)=>url.includes('saastr')
      ? [{title:'Microsoft releases new Copilot Studio features',link:'https://example.com/b',pubDate:published,contentSnippet:'Copilot Studio adds developer features.'}]
      : [{title:'Microsoft launches Copilot Studio',link:'https://example.com/a',pubDate:published,contentSnippet:'Microsoft launched a developer tool for AI software.'}];
    const verifier=async(a:import('../src/process.js').Processed)=>({article:{...a,checkedAt:new Date().toISOString(),dateBasis:'feed' as const},reason:'verified'});
    const c=new Collector(db,fetcher,verifier);
    const result=await c.run();
    expect(result.count).toBe(2);
    expect((await db.query('SELECT * FROM stories')).rows).toHaveLength(1);
    expect((await db.query('SELECT * FROM articles WHERE story_id IS NOT NULL')).rows).toHaveLength(2);
    expect((await enrichStories(db)).assigned).toBe(0);
    const app=createApp(db,c);
    try {
      const body=(await app.inject({method:'GET',url:'/api/stories'})).json();
      expect(body).toHaveLength(1);
      expect(body[0].related_sources).toHaveLength(2);
      expect(body[0].summary_method).toBe('extractive');
      const briefing=(await app.inject({method:'GET',url:'/api/briefings/latest'})).json();
      expect(briefing.articles).toHaveLength(1);
    } finally {await app.close();}
  });
  it('persists a provider summary and reuses it on the next pass',async()=>{
    vi.stubEnv('OPENAI_API_KEY','test-key');
    const provider=vi.fn(async()=>Response.json({status:'completed',output:[{content:[{
      type:'output_text',text:JSON.stringify({summary:'Microsoft introduced Copilot Studio developer features.'})
    }]}]}));
    vi.stubGlobal('fetch',provider);
    try {
      expect((await enrichStories(db)).aiSummaries).toBe(1);
      expect((await db.query<{summary_method:string}>('SELECT summary_method FROM stories')).rows[0].summary_method).toBe('openai');
      expect((await enrichStories(db)).aiSummaries).toBe(0);
      expect(provider).toHaveBeenCalledTimes(1);
    } finally {vi.unstubAllGlobals();vi.stubEnv('OPENAI_API_KEY','');}
  });
});

