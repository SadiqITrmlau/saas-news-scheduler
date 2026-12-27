import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import nodemailer from 'nodemailer';
import { mkdtemp, unlink, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/db.js';
import { emailConfig, enqueueDigest, formatDigest, recoverDeliveries, selectDigest, sendDue, storeAppDigest, type EmailConfig, type Sender } from '../src/email.js';
import { readSettings, saveSettings, publicSettings } from '../src/email-settings.js';
import { NewsScheduler, slotAt } from '../src/scheduler.js';
import type { Collector } from '../src/collector.js';
import { createApp } from '../src/app.js';
const config:EmailConfig={host:'smtp.example.com',port:587,secure:false,from:'sender@example.com',to:'reader@example.com',user:'reader',pass:'test'};
const now=Date.now(), slot=slotAt(now);
describe('email configuration and formatting',()=>{
  it('requires sender, recipient and SMTP host',()=>{
    expect(emailConfig({})).toBeNull();
    expect(emailConfig({SMTP_HOST:'smtp.example.com',NEWS_EMAIL_FROM:'a@example.com',NEWS_EMAIL_TO:'b@example.com'})).toMatchObject({port:587,secure:false});
    expect(emailConfig({SMTP_HOST:'smtp.example.com',NEWS_EMAIL_FROM:'a@example.com',NEWS_EMAIL_TO:'b@example.com',SMTP_USER:'a'})).toBeNull();
  });
  it('saves local settings without returning the password',async()=>{
    const dir=await mkdtemp(join(tmpdir(),'news-settings-')),path=join(dir,'settings.json');
    try {
      await saveSettings({to:config.to,from:config.from,host:config.host,user:'reader',pass:'test',port:587},path);
      const s=await saveSettings({pass:'',to:'other@example.com'},path);
      expect(s.pass).toBe('test'); expect((await readSettings(path)).to).toBe('other@example.com');
      expect(publicSettings(s)).not.toHaveProperty('pass');
      await expect(saveSettings({port:0},path)).rejects.toThrow();
    } finally {await unlink(path).catch(()=>{});await rmdir(dir);}
  });
  it('formats escaped HTML and direct URLs in text and HTML',async()=>{
    const mail=formatDigest([{id:1,title:'SaaS <launch>',summary:'A & B',url:'https://example.com/a?x=1&y=2',
      source:'Example',category:'SaaS',score:80,published_at:new Date(now).toISOString(),summary_method:'openai'}],
      config.from,config.to,'test-id',slot);
    expect(mail.html).toContain('&lt;launch&gt;'); expect(mail.html).toContain('x=1&amp;y=2');
    expect(mail.text).toContain('https://example.com/a?x=1&y=2');
    const transport=nodemailer.createTransport({streamTransport:true,buffer:true});
    const info=await transport.sendMail(mail);
    expect(info.message.toString()).toContain('Message-ID: <news-test-id@local.news>');
  });
  it('aligns two-hour UTC slots',()=>{
    expect(slotAt(Date.parse('2026-12-27T13:59:59Z'))).toBe('2026-12-27T12:00:00.000Z');
    expect(slotAt(Date.parse('2026-12-27T14:00:00Z'))).toBe('2026-12-27T14:00:00.000Z');
  });
});
describe('digest queue and scheduler',()=>{
  let db:PGlite;
  beforeAll(async()=>{
    db=await openDatabase('memory://');
    const source=(await db.query<{id:number}>('SELECT id FROM sources ORDER BY id LIMIT 1')).rows[0].id;
    for(let i=0;i<9;i++){
      const published=new Date(now-(i===7?25:1)*3600000-i*1000).toISOString();
      const story=(await db.query<{id:number}>('INSERT INTO stories(title,category,published_at,score,summary,summary_method) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
        ['SaaS launch '+i,'SaaS',published,95-i,'Summary '+i,i===8?'extractive':'openai'])).rows[0].id;
      await db.query('INSERT INTO articles(url,title,summary,source_id,published_at,category,score,title_key,link_checked_at,story_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,now(),$9)',
        ['https://example.com/'+i,'SaaS launch '+i,'Summary '+i,source,published,'SaaS',95-i,'title '+i,story]);
    }
  });
  afterAll(async()=>{await db.close();});
  it('selects five ranked fresh AI stories, excluding stale and local extracts',async()=>{
    const items=await selectDigest(db,now);
    expect(items).toHaveLength(5); expect(items.map(x=>x.score)).toEqual([95,94,93,92,91]);
    expect(items.every(x=>x.summary_method==='openai')).toBe(true);
  });
  it('reserves stories once per slot and stores in-app digests independently',async()=>{
    const first=await enqueueDigest(db,config,slot,now);
    const second=await enqueueDigest(db,config,slot,now);
    expect(second.id).toBe(first.id); expect(second.existing).toBe(true);
    await storeAppDigest(db,slot,now); await storeAppDigest(db,slot,now);
    expect((await db.query('SELECT * FROM app_digests')).rows).toHaveLength(1);
    expect((await db.query('SELECT * FROM emailed_stories')).rows).toHaveLength(5);
  });
  it('retries a failed send and does not send twice after acceptance',async()=>{
    const failure:Sender=async()=>{throw Object.assign(Error('temporary'),{code:'TEMP'});};
    expect(await sendDue(db,config,failure,now)).toEqual({sent:0,failed:1});
    const sender=vi.fn(async()=>({messageId:'accepted',accepted:['reader@example.com']}));
    expect(await sendDue(db,config,sender,now+60000)).toEqual({sent:1,failed:0});
    expect(await sendDue(db,config,sender,now+60000)).toEqual({sent:0,failed:0});
    expect(sender).toHaveBeenCalledTimes(1);
  });
  it('marks interrupted sends for manual review',async()=>{
    await db.query("UPDATE email_deliveries SET status='sending'");
    await recoverDeliveries(db);
    expect((await db.query<{status:string}>('SELECT status FROM email_deliveries')).rows[0].status).toBe('failed');
  });
  it('runs each slot once and exposes the in-app digest',async()=>{
    const run=vi.fn(async()=>({count:0}));
    const collector={running:false,run} as unknown as Collector;
    const scheduler=new NewsScheduler(db,collector,null);
    await scheduler.tick(now); await scheduler.tick(now+1000);
    expect(run).toHaveBeenCalledTimes(1);
    const app=createApp(db,collector,false,scheduler);
    try {
      const r=await app.inject({method:'GET',url:'/api/digest/current'});
      expect(r.statusCode).toBe(200); expect(r.json().items).toHaveLength(5);
      expect((await app.inject({method:'GET',url:'/api/scheduler/status'})).json().emailConfigured).toBe(false);
      expect((await app.inject({method:'POST',url:'/api/email/test'})).statusCode).toBe(409);
    } finally {await app.close();}
  });
  it('sends a five-story digest once per new slot with a configured sender',async()=>{
    const run=vi.fn(async()=>({count:0}));
    const collector={running:false,run} as unknown as Collector;
    const sender=vi.fn(async()=>({messageId:'test-message',accepted:[config.to]}));
    const scheduler=new NewsScheduler(db,collector,config,sender);
    const later=now+7200000;
    expect(await scheduler.tick(later)).toEqual({sent:1,failed:0});
    expect(await scheduler.tick(later+1000)).toEqual({sent:0,failed:0});
    expect(sender).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledTimes(1);
    const delivery=(await db.query<{payload:unknown[]}>('SELECT payload FROM email_deliveries WHERE scheduled_at=$1',[slotAt(later)])).rows[0];
    expect(delivery.payload).toHaveLength(5);
  });
});

