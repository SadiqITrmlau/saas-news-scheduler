import { PGlite } from '@electric-sql/pglite';
import { mkdir } from 'node:fs/promises';
import { open, readFile, unlink } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
async function databaseLock(path:string) {
  const lock=resolve(path+'.lock'), token=process.pid+':'+randomUUID();
  await mkdir(dirname(lock),{recursive:true});
  for (let attempt=0; attempt<3; attempt++) {
    try {
      const file=await open(lock,'wx');
      await file.writeFile(token); await file.close();
      return async()=>{
        if (await readFile(lock,'utf8').catch(()=>'')===token) await unlink(lock).catch(()=>{});
      };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code!=='EEXIST') throw e;
      const owner=await readFile(lock,'utf8').catch(()=>'');
      const pid=Number(owner.split(':')[0]);
      if (!pid) { await new Promise(r=>setTimeout(r,100)); continue; }
      let alive=true;
      try { process.kill(pid,0); } catch (err) { if ((err as NodeJS.ErrnoException).code==='ESRCH') alive=false; }
      if (alive) throw new Error('Database is already open in another process');
      await unlink(lock).catch(()=>{});
    }
  }
  throw new Error('Database lock could not be acquired');
}
export const defaultSources = [
  ['TechCrunch Enterprise', 'https://techcrunch.com/category/enterprise/feed/'],
  ['AWS News Blog', 'https://aws.amazon.com/blogs/aws/feed/'],
  ['GitHub Changelog', 'https://github.blog/changelog/feed/'],
  ['The Verge', 'https://www.theverge.com/rss/index.xml'],
  ['SaaStr', 'https://www.saastr.com/feed/'],
  ['InfoQ', 'https://feed.infoq.com/'],
  ['The New Stack', 'https://thenewstack.io/feed/']
];
export async function openDatabase(path = 'data/news-db') {
  const release=path==='memory://'?null:await databaseLock(path);
  const db = new PGlite(path === 'memory://' ? undefined : path);
  if (release) {
    const close=db.close.bind(db);
    db.close=async()=>{try {await close();} finally {await release();}};
  }
  await db.exec(`
    CREATE TABLE IF NOT EXISTS sources (
      id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      name text NOT NULL, url text NOT NULL UNIQUE, enabled boolean NOT NULL DEFAULT true
    );
    CREATE TABLE IF NOT EXISTS runs (
      id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      scheduled_at timestamptz UNIQUE, started_at timestamptz NOT NULL DEFAULT now(),
      finished_at timestamptz, status text NOT NULL CHECK(status IN ('running','success','partial','failed')),
      errors jsonb NOT NULL DEFAULT '[]', article_count integer NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS articles (
      id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      url text NOT NULL UNIQUE, title text NOT NULL, summary text NOT NULL,
      source_id integer NOT NULL REFERENCES sources(id), published_at timestamptz NOT NULL,
      fetched_at timestamptz NOT NULL DEFAULT now(), category text NOT NULL, score integer NOT NULL,
      title_key text NOT NULL
    );
    CREATE INDEX IF NOT EXISTS articles_published ON articles(published_at DESC);
    ALTER TABLE articles ADD COLUMN IF NOT EXISTS link_checked_at timestamptz;
    ALTER TABLE articles ADD COLUMN IF NOT EXISTS date_basis text;
    ALTER TABLE runs ADD COLUMN IF NOT EXISTS source_stats jsonb NOT NULL DEFAULT '{}';
    CREATE TABLE IF NOT EXISTS stories (
      id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      title text NOT NULL, category text NOT NULL, published_at timestamptz NOT NULL,
      score integer NOT NULL, ranking_details jsonb NOT NULL DEFAULT '{}',
      summary text NOT NULL DEFAULT '', summary_method text NOT NULL DEFAULT 'extractive',
      summary_model text, summary_note text, summary_fingerprint text,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE stories ADD COLUMN IF NOT EXISTS is_relevant boolean NOT NULL DEFAULT true;
    ALTER TABLE articles ADD COLUMN IF NOT EXISTS story_id integer REFERENCES stories(id);
    CREATE INDEX IF NOT EXISTS articles_story ON articles(story_id);
    CREATE INDEX IF NOT EXISTS stories_published ON stories(published_at DESC);
    CREATE TABLE IF NOT EXISTS email_deliveries (
      id text PRIMARY KEY, scheduled_at timestamptz NOT NULL UNIQUE, recipient text NOT NULL,
      payload jsonb NOT NULL, status text NOT NULL CHECK(status IN ('pending','sending','sent','failed','empty')),
      attempts integer NOT NULL DEFAULT 0, next_attempt_at timestamptz NOT NULL DEFAULT now(),
      created_at timestamptz NOT NULL DEFAULT now(), sent_at timestamptz, last_error text,
      message_id text
    );
    CREATE TABLE IF NOT EXISTS emailed_stories (
      story_id integer PRIMARY KEY REFERENCES stories(id), delivery_id text NOT NULL REFERENCES email_deliveries(id)
    );
    CREATE TABLE IF NOT EXISTS app_digests (
      scheduled_at timestamptz PRIMARY KEY, payload jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS run_articles (
      run_id integer NOT NULL REFERENCES runs(id), article_id integer NOT NULL UNIQUE REFERENCES articles(id),
      PRIMARY KEY(run_id, article_id)
    );
  `);
  for (const [name,url] of defaultSources) {
    await db.query('INSERT INTO sources(name,url) VALUES ($1,$2) ON CONFLICT(url) DO NOTHING',[name,url]);
  }
  return db;
}

