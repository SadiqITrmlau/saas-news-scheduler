import { openDatabase } from './db.js';
import { verifyArticle } from './verify.js';
import type { Processed } from './process.js';
const db=await openDatabase();
let checked=0, updated=0, rejected=0;
try {
  const rows=(await db.query<{id:number;url:string;title:string;summary:string;published_at:string;category:string;score:number;title_key:string}>(
    "SELECT id,url,title,summary,published_at,category,score,title_key FROM articles WHERE date_basis='feed' AND published_at > now() - interval '24 hours'")).rows;
  for (const row of rows) {
    const article:Processed={url:row.url,title:row.title,summary:row.summary,publishedAt:new Date(row.published_at).toISOString(),
      category:row.category,score:row.score,titleKey:row.title_key};
    const result=await verifyArticle(article,Date.now()); checked++;
    if (!result.article) {
      await db.query('UPDATE articles SET link_checked_at=NULL,date_basis=NULL WHERE id=$1',[row.id]);
      rejected++; continue;
    }
    const a=result.article;
    await db.query('UPDATE articles SET published_at=$1,date_basis=$2,link_checked_at=$3 WHERE id=$4',
      [a.publishedAt,a.dateBasis,a.checkedAt,row.id]); updated++;
  }
  console.log(JSON.stringify({checked,updated,rejected}));
} finally { await db.close(); }
