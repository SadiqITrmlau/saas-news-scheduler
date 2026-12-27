import { openDatabase } from './db.js';
import { Collector } from './collector.js';
import { recoverDeliveries } from './email.js';
import { loadEmailConfig } from './email-settings.js';
import { NewsScheduler } from './scheduler.js';
const base='http://127.0.0.1:'+(process.env.PORT || 3000);
let appRunning=false;
try {
  const response=await fetch(base+'/api/scheduler/status',{signal:AbortSignal.timeout(2000)});
  if (response.ok) appRunning=(await response.json() as {service?:string}).service==='saas-news-scheduler';
} catch { /* The dashboard is not running. */ }
if (appRunning) {
  const response=await fetch(base+'/api/scheduler/tick',{method:'POST',signal:AbortSignal.timeout(3600000)});
  if (!response.ok) throw new Error('Dashboard scheduler returned HTTP '+response.status);
  console.log('Dashboard scheduler tick completed');
} else {
  const db=await openDatabase();
  try {
    await recoverDeliveries(db);
    const config=await loadEmailConfig();
    const result=await new NewsScheduler(db,new Collector(db),config).tick();
    console.log(JSON.stringify({emailConfigured:!!config,result:result??null}));
  } finally {await db.close();}
}
