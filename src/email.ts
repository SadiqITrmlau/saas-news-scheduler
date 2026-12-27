import type { PGlite } from '@electric-sql/pglite';
import nodemailer from 'nodemailer';
import type Mail from 'nodemailer/lib/mailer/index.js';
import { randomUUID } from 'node:crypto';
export type EmailConfig={host:string;port:number;secure:boolean;user?:string;pass?:string;from:string;to:string};
export type DigestItem={id:number;title:string;summary:string;url:string;source:string;category:string;score:number;published_at:string;summary_method:string};
export type Sender=(message:Mail.Options)=>Promise<{messageId:string;accepted:unknown[];rejected?:unknown[]}>;
export function emailConfig(env:NodeJS.ProcessEnv=process.env):EmailConfig|null {
  const {SMTP_HOST,SMTP_USER,SMTP_PASS,NEWS_EMAIL_FROM,NEWS_EMAIL_TO}=env;
  const port=Number(env.SMTP_PORT || 587);
  if (!SMTP_HOST || !NEWS_EMAIL_FROM || !NEWS_EMAIL_TO || !Number.isInteger(port) || port<1 || port>65535 || (!!SMTP_USER !== !!SMTP_PASS)) return null;
  return {host:SMTP_HOST,port,secure:env.SMTP_SECURE ? env.SMTP_SECURE==='true' : port===465,
    user:SMTP_USER,pass:SMTP_PASS,from:NEWS_EMAIL_FROM,to:NEWS_EMAIL_TO};
}
export function smtpSender(c:EmailConfig):Sender {
  const transport=nodemailer.createTransport({host:c.host,port:c.port,secure:c.secure,
    ...(c.user?{auth:{user:c.user,pass:c.pass}}:{}),connectionTimeout:15000,socketTimeout:30000});
  return async message=>{
    const info=await transport.sendMail(message);
    return {messageId:info.messageId,accepted:info.accepted ?? [],rejected:info.rejected ?? []};
  };
}
const escapeHtml=(s:string)=>s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
export function formatDigest(items:DigestItem[],from:string,to:string,id:string,scheduledAt:string):Mail.Options {
  const stamp=new Date(scheduledAt).toISOString();
  const subject='SaaS & Software News — '+stamp.slice(0,16).replace('T',' ')+' UTC';
  const text=['SaaS & Software News',stamp+' · Last 24 hours','',
    ...items.map((a,i)=>(i+1)+'. '+a.title+'\n'+a.summary+'\n'+a.url+'\n'+a.category+' · '+a.score+'/100\n')].join('\n');
  const html='<h1>SaaS &amp; Software News</h1><p>'+escapeHtml(stamp)+' · Last 24 hours</p><ol>'+
    items.map(a=>'<li><h2><a href="'+escapeHtml(a.url)+'">'+escapeHtml(a.title)+'</a></h2><p>'+escapeHtml(a.summary)+'</p><p>'+
      escapeHtml(a.category)+' · '+a.score+'/100</p></li>').join('')+'</ol>';
  return {from,to,subject,text,html,messageId:'<news-'+id+'@local.news>'};
}
export async function selectDigest(db:PGlite,now=Date.now(),options:{includeDelivered?:boolean;allowExtractive?:boolean}={}):Promise<DigestItem[]> {
  return (await db.query<DigestItem>(`
    SELECT st.id,st.title,st.summary,st.category,st.score,st.published_at,st.summary_method,a.url,a.source
    FROM stories st JOIN LATERAL (
      SELECT x.url,s.name AS source FROM articles x JOIN sources s ON s.id=x.source_id WHERE x.story_id=st.id AND x.link_checked_at IS NOT NULL
        AND x.published_at > $1::timestamptz - interval '24 hours' AND x.published_at <= $1
      ORDER BY x.score DESC,x.published_at DESC,x.url LIMIT 1
    ) a ON true
    WHERE st.is_relevant AND (st.summary_method IN ('openai','codex') OR $3::boolean) AND st.summary<>''
      AND st.published_at > $1::timestamptz - interval '24 hours' AND st.published_at <= $1
      AND ($2::boolean OR NOT EXISTS (SELECT 1 FROM emailed_stories e WHERE e.story_id=st.id))
    ORDER BY st.score DESC,st.published_at DESC,st.id LIMIT 5
  `,[new Date(now).toISOString(),!!options.includeDelivered,!!options.allowExtractive])).rows;
}
export async function storeAppDigest(db:PGlite,slot:string,now=Date.now(),refresh=false) {
  const exists=(await db.query('SELECT scheduled_at FROM app_digests WHERE scheduled_at=$1',[slot])).rows.length;
  if (exists && !refresh) return;
  const items=await selectDigest(db,now,{includeDelivered:true,allowExtractive:true});
  await db.query('INSERT INTO app_digests(scheduled_at,payload) VALUES ($1,$2) ON CONFLICT(scheduled_at) DO UPDATE SET payload=EXCLUDED.payload,created_at=now()',[slot,JSON.stringify(items)]);
}
export async function enqueueDigest(db:PGlite,config:EmailConfig,slot:string,now=Date.now()) {
  return db.transaction(async tx=>{
    const prior=(await tx.query<{id:string;status:string}>('SELECT id,status FROM email_deliveries WHERE scheduled_at=$1',[slot])).rows[0];
    if (prior) return {id:prior.id,status:prior.status,existing:true};
    // Selection and reservation occur within the same transaction.
    const items=await selectDigest(tx as unknown as PGlite,now,{includeDelivered:true});
    const id=randomUUID(), status=items.length?'pending':'empty';
    await tx.query('INSERT INTO email_deliveries(id,scheduled_at,recipient,payload,status,next_attempt_at) VALUES ($1,$2,$3,$4,$5,$6)',
      [id,slot,config.to,JSON.stringify(items),status,new Date(now).toISOString()]);
    for (const item of items) await tx.query('INSERT INTO emailed_stories(story_id,delivery_id) VALUES ($1,$2) ON CONFLICT(story_id) DO NOTHING',[item.id,id]);
    return {id,status,existing:false};
  });
}
export async function sendDue(db:PGlite,config:EmailConfig,sender:Sender=smtpSender(config),now=Date.now()) {
  const due=(await db.query<{id:string;recipient:string;scheduled_at:string;payload:DigestItem[];attempts:number}>(
    "SELECT id,recipient,scheduled_at,payload,attempts FROM email_deliveries WHERE status='pending' AND next_attempt_at <= $1 ORDER BY scheduled_at",
    [new Date(now).toISOString()])).rows;
  let sent=0,failed=0;
  for (const d of due) {
    const claim=await db.query("UPDATE email_deliveries SET status='sending',attempts=attempts+1 WHERE id=$1 AND status='pending' RETURNING id",[d.id]);
    if (!claim.rows.length) continue;
    try {
      const info=await sender(formatDigest(d.payload,config.from,d.recipient,d.id,new Date(d.scheduled_at).toISOString()));
      if (!info.accepted.length || info.rejected?.length) throw Object.assign(new Error('Recipient not accepted'),{code:'RECIPIENT_REJECTED'});
      await db.query("UPDATE email_deliveries SET status='sent',sent_at=$1,message_id=$2,last_error=NULL WHERE id=$3",
        [new Date(now).toISOString(),info.messageId,d.id]); sent++;
    } catch (e) {
      const attempts=d.attempts+1;
      const code=typeof e==='object' && e!==null && 'code' in e ? String(e.code).slice(0,80) : 'SEND_FAILED';
      const delay=[60000,300000,900000][Math.min(attempts-1,2)];
      await db.query('UPDATE email_deliveries SET status=$1,next_attempt_at=$2,last_error=$3 WHERE id=$4',
        [attempts>=3?'failed':'pending',new Date(now+delay).toISOString(),code,d.id]); failed++;
    }
  }
  return {sent,failed};
}
export async function recoverDeliveries(db:PGlite) {
  // An interrupted SMTP transaction may already have been accepted. Require review before retrying.
  await db.query("UPDATE email_deliveries SET status='failed',last_error='Delivery outcome unknown; review before retry' WHERE status='sending'");
}

