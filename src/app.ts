import Fastify from 'fastify';
import type { PGlite } from '@electric-sql/pglite';
import { Collector } from './collector.js';
import { nextBoundary } from './process.js';
import { selectDigest, smtpSender, storeAppDigest } from './email.js';
import { readSettings, publicSettings, saveSettings, configFromSettings, type EmailSettings } from './email-settings.js';
import { slotAt, type NewsScheduler } from './scheduler.js';
export function createApp(db: PGlite, collector: Collector, emailConfigured=false, scheduler?:NewsScheduler) {
  const app = Fastify({logger:false});
  async function storiesForRun(runId:number|null) {
    const rows=(await db.query<Record<string,unknown>>(`
      SELECT a.*,s.name AS source,st.summary AS story_summary,st.summary_method,st.summary_model,
        st.score AS story_score,st.ranking_details,
        COALESCE((SELECT json_agg(json_build_object('source',ss.name,'url',x.url) ORDER BY ss.name)
          FROM articles x JOIN sources ss ON ss.id=x.source_id
          WHERE x.story_id=a.story_id AND x.link_checked_at IS NOT NULL
            AND x.published_at > now() - interval '24 hours' AND x.published_at <= now()), '[]'::json) AS related_sources
      FROM articles a JOIN sources s ON s.id=a.source_id LEFT JOIN stories st ON st.id=a.story_id
      WHERE st.is_relevant IS TRUE AND a.link_checked_at IS NOT NULL AND a.published_at > now() - interval '24 hours' AND a.published_at <= now()
        AND ($1::int IS NULL OR EXISTS (SELECT 1 FROM run_articles ra WHERE ra.article_id=a.id AND ra.run_id=$1))
      ORDER BY COALESCE(st.score,a.score) DESC,a.published_at DESC LIMIT 1000
    `,[runId])).rows;
    const seen=new Set<unknown>();
    return rows.filter(row=>{
      const key=row.story_id ?? 'article-'+row.id;
      if (seen.has(key)) return false;
      seen.add(key); return true;
    }).map(row=>({...row,summary:row.story_summary || row.summary,score:row.story_score ?? row.score}));
  }
  app.get('/api/scheduler/status', async () => ({service:'saas-news-scheduler',running:collector.running, nextRun:new Date(nextBoundary(Date.now())).toISOString(), intervalMinutes:120,emailConfigured:scheduler?.emailConfigured ?? emailConfigured}));
  app.get('/api/digest/current',async()=>{
    const row=(await db.query<{scheduled_at:string;payload:{published_at:string}[]}>('SELECT scheduled_at,payload FROM app_digests ORDER BY scheduled_at DESC LIMIT 1')).rows[0];
    if (!row) return {scheduledAt:null,items:[]};
    const now=Date.now();
    return {scheduledAt:row.scheduled_at,items:row.payload.filter(a=>Date.parse(a.published_at)>now-86400000 && Date.parse(a.published_at)<=now)};
  });
  app.get('/api/email/settings',async()=>publicSettings(await readSettings()));
  app.put<{Body:Partial<EmailSettings>}>('/api/email/settings',async(req,reply)=>{
    try {
      const settings=await saveSettings(req.body ?? {});
      scheduler?.setEmailConfig(configFromSettings(settings));
      return publicSettings(settings);
    } catch { return reply.code(400).send({error:'Could not save email settings. Check the addresses and port.'}); }
  });
  app.post('/api/email/test',async(_req,reply)=>{
    const {loadEmailConfig}=await import('./email-settings.js');
    const config=await loadEmailConfig();
    if (!config) return reply.code(409).send({error:'Email is not configured'});
    try {
      const result=await smtpSender(config)({from:config.from,to:config.to,subject:'SaaS News Scheduler — test email',text:'Your news digest email configuration is working.'});
      if (!result.accepted.length || result.rejected?.length) throw new Error('Not accepted');
      return {accepted:true};
    } catch { return reply.code(502).send({error:'SMTP test failed. Check your provider settings.'}); }
  });
  app.post('/api/scheduler/tick',async(_req,reply)=>{
    if (!scheduler) return reply.code(409).send({error:'Scheduler unavailable'});
    return {result:await scheduler.tick() ?? null};
  });
  app.get('/api/digest/preview',async()=>({items:await selectDigest(db,Date.now(),{includeDelivered:true})}));
  app.get('/api/deliveries',async()=>(await db.query(
    'SELECT id,scheduled_at,status,attempts,sent_at,last_error FROM email_deliveries ORDER BY scheduled_at DESC LIMIT 50')).rows);
  app.post<{Params:{id:string}}>('/api/deliveries/:id/retry',async(req,reply)=>{
    if (!emailConfigured) return reply.code(409).send({error:'Email is not configured'});
    const result=await db.query("UPDATE email_deliveries SET status='pending',attempts=0,next_attempt_at=now(),last_error=NULL WHERE id=$1 AND status='failed' RETURNING id",[req.params.id]);
    return result.rows.length?{queued:true}:reply.code(404).send({error:'Failed delivery not found'});
  });
  app.get('/api/articles', async () => (await db.query(`SELECT a.*,s.name AS source FROM articles a JOIN sources s ON s.id=a.source_id
    JOIN stories st ON st.id=a.story_id WHERE st.is_relevant IS TRUE AND a.link_checked_at IS NOT NULL AND a.published_at > now() - interval '24 hours' AND a.published_at <= now()
    ORDER BY published_at DESC LIMIT 200`)).rows);
  app.get('/api/stories', async () => storiesForRun(null));
  app.get('/api/briefings/latest', async () => {
    const run = (await db.query<{id:number}>(`SELECT r.* FROM runs r WHERE EXISTS (
      SELECT 1 FROM run_articles ra JOIN articles a ON a.id=ra.article_id JOIN stories st ON st.id=a.story_id
      WHERE ra.run_id=r.id AND st.is_relevant IS TRUE AND a.link_checked_at IS NOT NULL AND a.published_at > now() - interval '24 hours' AND a.published_at <= now()
    ) ORDER BY r.id DESC LIMIT 1`)).rows[0]
      ?? (await db.query<{id:number}>('SELECT * FROM runs ORDER BY id DESC LIMIT 1')).rows[0];
    if (!run) return {run:null,articles:[]};
    const articles = await storiesForRun(run.id);
    return {run,articles};
  });
  app.get('/api/runs', async () => (await db.query('SELECT * FROM runs ORDER BY id DESC LIMIT 100')).rows);
  app.get('/api/sources', async () => (await db.query('SELECT * FROM sources ORDER BY id')).rows);
  app.post('/api/runs', async (_req, reply) => {
    if (collector.running) return reply.code(409).send({error:'Collection already running'});
    const result = await collector.run();
    const now=Date.now();
    await storeAppDigest(db,slotAt(now),now,true);
    return reply.code(201).send(result);
  });
  return app;
}

