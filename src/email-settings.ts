import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { emailConfig, type EmailConfig } from './email.js';
export type EmailSettings={to:string;from:string;host:string;port:number;secure:boolean;user:string;pass:string};
const defaultPath='data/email-settings.json';
export async function readSettings(path=defaultPath):Promise<EmailSettings> {
  let stored:Partial<EmailSettings>={};
  try { stored=JSON.parse(await readFile(path,'utf8')) as Partial<EmailSettings>; }
  catch(e) { if ((e as NodeJS.ErrnoException).code!=='ENOENT') throw e; }
  return {
    to:stored.to ?? process.env.NEWS_EMAIL_TO ?? '',
    from:stored.from ?? process.env.NEWS_EMAIL_FROM ?? '',
    host:stored.host ?? process.env.SMTP_HOST ?? '',
    port:stored.port ?? Number(process.env.SMTP_PORT || 587),
    secure:stored.secure ?? (process.env.SMTP_SECURE==='true' || process.env.SMTP_PORT==='465'),
    user:stored.user ?? process.env.SMTP_USER ?? '',
    pass:stored.pass ?? process.env.SMTP_PASS ?? ''
  };
}
export function publicSettings(s:EmailSettings) {
  return {to:s.to,from:s.from,host:s.host,port:s.port,secure:s.secure,user:s.user,hasPassword:!!s.pass};
}
export function configFromSettings(s:EmailSettings):EmailConfig|null {
  return emailConfig({NEWS_EMAIL_TO:s.to,NEWS_EMAIL_FROM:s.from,SMTP_HOST:s.host,SMTP_PORT:String(s.port),
    SMTP_SECURE:String(s.secure),SMTP_USER:s.user,SMTP_PASS:s.pass});
}
export async function loadEmailConfig() { return configFromSettings(await readSettings()); }
export async function saveSettings(input:Partial<EmailSettings>,path=defaultPath) {
  const old=await readSettings(path);
  const s:EmailSettings={
    to:typeof input.to==='string'?input.to.trim():old.to,
    from:typeof input.from==='string'?input.from.trim():old.from,
    host:typeof input.host==='string'?input.host.trim():old.host,
    port:typeof input.port==='number'?input.port:old.port,
    secure:typeof input.secure==='boolean'?input.secure:old.secure,
    user:typeof input.user==='string'?input.user.trim():old.user,
    pass:typeof input.pass==='string' && input.pass?input.pass:old.pass
  };
  const address=/^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if ((s.to && !address.test(s.to)) || (s.from && !address.test(s.from)) ||
      !Number.isInteger(s.port) || s.port<1 || s.port>65535 || /[\r\n]/.test(s.host+s.user)) throw new Error('Invalid email settings');
  await mkdir('data',{recursive:true});
  const temp=path+'.'+randomUUID()+'.tmp';
  await writeFile(temp,JSON.stringify(s,null,2),{mode:0o600});
  await rename(temp,path);
  return s;
}

