import { openDatabase } from './db.js';
import { Collector } from './collector.js';
import { storeAppDigest } from './email.js';
import { slotAt } from './scheduler.js';
const db=await openDatabase();
try {
  const result=await new Collector(db).run();
  const now=Date.now();
  await storeAppDigest(db,slotAt(now),now,true);
  console.log(JSON.stringify(result,null,2));
}
finally { await db.close(); }
