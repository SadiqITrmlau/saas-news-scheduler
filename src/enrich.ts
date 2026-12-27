import type { PGlite } from '@electric-sql/pglite';
import { createHash } from 'node:crypto';
import { relevance, sameStory } from './ranking.js';
import { summarize, type Evidence } from './summarize.js';
type Row={id:number;title:string;summary:string;url:string;category:string;published_at:string;score:number;story_id:number|null};
const iso=(v:string)=>new Date(v).toISOString();
export async function enrichStories(db:PGlite, now=Date.now()) {
  let assigned=0, grouped=0, ai=0, extractive=0;
  const pending=(await db.query<Row>('SELECT id,title,summary,url,category,published_at,score,story_id FROM articles WHERE story_id IS NULL AND link_checked_at IS NOT NULL ORDER BY published_at,id')).rows;
  for (const a of pending) {
    const publishedAt=iso(a.published_at);
    const rank=relevance(a.title,a.summary,a.category,publishedAt,now);
    const matches=(await db.query<Row>(
      "SELECT id,title,summary,url,category,published_at,score,story_id FROM articles WHERE story_id IS NOT NULL AND published_at BETWEEN $1::timestamptz - interval '48 hours' AND $1::timestamptz + interval '48 hours' ORDER BY score DESC,id",
      [publishedAt])).rows;
    const match=matches.find(b=>sameStory({title:a.title,publishedAt},{title:b.title,publishedAt:iso(b.published_at)}));
    let storyId=match?.story_id;
    if (storyId) {
      grouped++;
      await db.query('UPDATE stories SET published_at=GREATEST(published_at,$1),updated_at=now() WHERE id=$2',[publishedAt,storyId]);
      await db.query('UPDATE stories SET title=$1,category=$2,score=$3,ranking_details=$4 WHERE id=$5 AND score < $3',
        [a.title,a.category,rank.score,JSON.stringify(rank.components),storyId]);
    } else {
      storyId=(await db.query<{id:number}>('INSERT INTO stories(title,category,published_at,score,ranking_details) VALUES ($1,$2,$3,$4,$5) RETURNING id',
        [a.title,a.category,publishedAt,rank.score,JSON.stringify(rank.components)])).rows[0].id;
    }
    await db.query('UPDATE articles SET story_id=$1,score=$2 WHERE id=$3',[storyId,rank.score,a.id]);
    assigned++;
  }
  const stories=(await db.query<{id:number;summary_method:string;summary_fingerprint:string|null}>(
    "SELECT id,summary_method,summary_fingerprint FROM stories WHERE published_at > $1::timestamptz - interval '24 hours' AND published_at <= $1 ORDER BY score DESC,id",
    [new Date(now).toISOString()])).rows;
  const relevant=new Set<number>();
  for (const story of stories) {
    const a=(await db.query<Row>('SELECT id,title,summary,url,category,published_at,score,story_id FROM articles WHERE story_id=$1 AND link_checked_at IS NOT NULL ORDER BY score DESC,published_at DESC LIMIT 1',[story.id])).rows[0];
    if (!a) continue;
    const rank=relevance(a.title,a.summary,a.category,iso(a.published_at),now);
    if (rank.accepted) relevant.add(story.id);
    await db.query('UPDATE stories SET title=$1,category=$2,score=$3,ranking_details=$4,is_relevant=$5 WHERE id=$6',
      [a.title,a.category,rank.score,JSON.stringify(rank.components),rank.accepted,story.id]);
  }
  let cursor=0, aiAttempts=0;
  await Promise.all(Array.from({length:Math.min(3,stories.length)},async()=>{
    while (cursor<stories.length) {
      const story=stories[cursor++];
      if (!relevant.has(story.id)) continue;
      const rows=(await db.query<Evidence>('SELECT title,summary,url FROM articles WHERE story_id=$1 AND link_checked_at IS NOT NULL ORDER BY score DESC,url LIMIT 5',[story.id])).rows;
      if (!rows.length) continue;
      const fingerprint=createHash('sha256').update('v2:').update(JSON.stringify(rows)).digest('hex');
      if (fingerprint===story.summary_fingerprint && (story.summary_method==='openai' || !process.env.OPENAI_API_KEY)) continue;
      // Limit paid requests per collection. Remaining stories retain local summaries.
      const useAI=!!process.env.OPENAI_API_KEY && aiAttempts<20;
      if (useAI) aiAttempts++;
      const result=await summarize(rows,useAI?{}:{apiKey:''});
      if (!useAI && process.env.OPENAI_API_KEY) result.note='AI request budget reached';
      if (result.method==='openai') ai++; else extractive++;
      await db.query('UPDATE stories SET summary=$1,summary_method=$2,summary_model=$3,summary_note=$4,summary_fingerprint=$5,updated_at=now() WHERE id=$6',
        [result.summary,result.method,result.model,result.note,fingerprint,story.id]);
    }
  }));
  return {assigned,grouped,aiSummaries:ai,extractiveSummaries:extractive};
}

