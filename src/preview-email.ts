import { openDatabase } from './db.js';
import { formatDigest, selectDigest } from './email.js';
import { slotAt } from './scheduler.js';
const db=await openDatabase();
try {
  const items=await selectDigest(db,Date.now(),{includeDelivered:true});
  console.log(items.length ? formatDigest(items,'','','preview',slotAt(Date.now())).text : 'No unsent AI-summarized stories qualify.');
} finally {await db.close();}
