import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import fastifyStatic from '@fastify/static';
import { openDatabase } from './db.js';
import { Collector } from './collector.js';
import { createApp } from './app.js';
import { recoverDeliveries } from './email.js';
import { loadEmailConfig } from './email-settings.js';
import { NewsScheduler } from './scheduler.js';
const db = await openDatabase();
await db.query("UPDATE runs SET status='failed',finished_at=now(),errors='[{\"error\":\"Process stopped during collection\"}]'::jsonb WHERE status='running'");
const collector = new Collector(db);
const config=await loadEmailConfig();
await recoverDeliveries(db);
const scheduler=new NewsScheduler(db,collector,config);
const app = createApp(db,collector,!!config,scheduler);
if (existsSync(resolve('dist'))) await app.register(fastifyStatic,{root:resolve('dist'),prefix:'/'});
async function tick() {
  try { await scheduler.tick(); }
  catch (e) { console.error('Scheduled processing:',e instanceof Error?e.name:'Error'); }
}
await app.listen({host:'127.0.0.1',port:Number(process.env.PORT ?? 3000)});
console.log('News dashboard API listening on http://127.0.0.1:'+(process.env.PORT ?? 3000));
console.log(config?'Email delivery configured':'Email delivery not configured');
void tick();
const timer = setInterval(() => void tick(),60000);
async function shutdown() {
  clearInterval(timer);
  await app.close();
  while (collector.running || scheduler.running) await new Promise(r => setTimeout(r,100));
  await db.close();
}
process.once('SIGINT', () => { void shutdown().then(()=>process.exit(0)); });
process.once('SIGTERM', () => { void shutdown().then(()=>process.exit(0)); });

