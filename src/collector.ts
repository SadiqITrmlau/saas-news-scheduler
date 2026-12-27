import Parser from 'rss-parser';
import type { PGlite } from '@electric-sql/pglite';
import { processArticle, type Processed, type ArticleInput } from './process.js';
import { verifyArticle, type Verification } from './verify.js';
import { enrichStories } from './enrich.js';
const parser = new Parser({customFields:{item:['published','updated','dc:date']}});
type Source = { id: number; name: string; url: string };
export async function fetchFeed(url: string): Promise<ArticleInput[]> {
  let last: unknown;
  for (let attempt=0; attempt<3; attempt++) {
    try {
      const response=await fetch(url,{signal:AbortSignal.timeout(15000),headers:{'User-Agent':'SaaSNewsScheduler/1.0'}});
      if (!response.ok) throw new Error('HTTP '+response.status);
      const xml=await response.text();
      const atom=/<(?:\w+:)?feed(?:\s|>)/i.test(xml.slice(0,3000));
      const items=(await parser.parseString(xml)).items;
      return items.map(item=>{
        let link=item.link;
        try { if (link) link=new URL(link,response.url || url).toString(); } catch { link=undefined; }
        // Atom's updated timestamp is not necessarily the publication time.
        if (atom) return {...item,link,pubDate:typeof item.published==='string'?item.published:'',isoDate:undefined};
        return {...item,link,pubDate:item.pubDate ?? item['dc:date']};
      });
    } catch (error) {
      last=error;
      if (attempt<2) await new Promise(resolve=>setTimeout(resolve,500*2**attempt));
    }
  }
  throw last;
}
export class Collector {
  private busy=false;
  constructor(private db:PGlite, private fetcher:typeof fetchFeed=fetchFeed,
    private verifier:(a:Processed,now:number)=>Promise<Verification>=verifyArticle) {}
  get running() { return this.busy; }
  async run(scheduledAt:string|null=null) {
    if (this.busy) throw new Error('Collection already running');
    this.busy=true;
    let id:number|undefined;
    try {
      const inserted=await this.db.query<{id:number}>("INSERT INTO runs(scheduled_at,status) VALUES ($1,'running') ON CONFLICT(scheduled_at) DO NOTHING RETURNING id",[scheduledAt]);
      id=inserted.rows[0]?.id;
      if (!id) return {skipped:true};
      const sources=(await this.db.query<Source>('SELECT id,name,url FROM sources WHERE enabled ORDER BY id')).rows;
      const results=await Promise.all(sources.map(async source=>{
        try { return {source,items:await this.fetcher(source.url),error:null}; }
        catch(e) { return {source,items:[],error:String(e)}; }
      }));
      const now=Date.now();
      const errors=results.filter(r=>r.error).map(r=>({source:r.source.name,error:r.error}));
      const stats:Record<string,{fetched:number;eligible:number;verified:number;saved:number;upgraded:number;rejected:Record<string,number>}>={};
      const candidates:{source:Source;article:Processed}[]=[];
      for (const result of results) {
        const stat=stats[result.source.name]={fetched:result.items.length,eligible:0,verified:0,saved:0,upgraded:0,rejected:{}};
        for (const item of result.items) {
          const article=processArticle(item,now);
          if (article) { stat.eligible++; candidates.push({source:result.source,article}); }
        }
      }
      candidates.sort((a,b)=>b.article.score-a.article.score);
      const seenUrls=new Set<string>();
      const existing=(await this.db.query<{url:string}>('SELECT url FROM articles WHERE link_checked_at IS NOT NULL')).rows;
      for (const row of existing) seenUrls.add(row.url);
      const unique=candidates.filter(({article:a,source})=>{
        if (seenUrls.has(a.url)) {
          const r=stats[source.name].rejected; r.duplicate=(r.duplicate??0)+1; return false;
        }
        seenUrls.add(a.url); return true;
      });
      const verified:{source:Source;article:NonNullable<Verification['article']>}[]=[];
      let cursor=0, count=0;
      await Promise.all(Array.from({length:Math.min(6,unique.length)},async()=>{
        while (cursor<unique.length) {
          const {source,article}=unique[cursor++];
          const result=await this.verifier(article,now);
          const stat=stats[source.name];
          if (result.article) { stat.verified++; verified.push({source,article:result.article}); }
          else stat.rejected[result.reason]=(stat.rejected[result.reason]??0)+1;
        }
      }));
      verified.sort((a,b)=>b.article.score-a.article.score || a.article.url.localeCompare(b.article.url));
      await this.db.transaction(async tx=>{
        for (const {source,article:a} of verified) {
          const duplicate=await tx.query<{id:number;link_checked_at:string|null}>(
            'SELECT id,link_checked_at FROM articles WHERE url=$1 LIMIT 1',[a.url]);
          if (duplicate.rows[0]) {
            const old=duplicate.rows[0];
            if (!old.link_checked_at) {
              await tx.query('UPDATE articles SET link_checked_at=$1,date_basis=$2,published_at=$3 WHERE id=$4',
                [a.checkedAt,a.dateBasis,a.publishedAt,old.id]);
              stats[source.name].upgraded++;
            } else { const r=stats[source.name].rejected; r.duplicate=(r.duplicate??0)+1; }
            continue;
          }
          const row=await tx.query<{id:number}>('INSERT INTO articles(url,title,summary,source_id,published_at,category,score,title_key,link_checked_at,date_basis) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT(url) DO NOTHING RETURNING id',
            [a.url,a.title,a.summary,source.id,a.publishedAt,a.category,a.score,a.titleKey,a.checkedAt,a.dateBasis]);
          if (!row.rows[0]) continue;
          await tx.query('INSERT INTO run_articles(run_id,article_id) VALUES ($1,$2)',[id,row.rows[0].id]);
          stats[source.name].saved++; count++;
        }
        const status=errors.length && errors.length===sources.length?'failed':errors.length?'partial':'success';
        await tx.query('UPDATE runs SET status=$1,finished_at=now(),errors=$2,article_count=$3,source_stats=$4 WHERE id=$5',
          [status,JSON.stringify(errors),count,JSON.stringify(stats),id]);
      });
      const intelligence=await enrichStories(this.db,now);
      return {id,count,errors,stats,intelligence};
    } catch(error) {
      if (id) await this.db.query("UPDATE runs SET status='failed',finished_at=now(),errors=$1 WHERE id=$2",
        [JSON.stringify([{error:String(error)}]),id]);
      throw error;
    } finally { this.busy=false; }
  }
}

