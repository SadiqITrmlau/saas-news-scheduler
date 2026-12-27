import { openDatabase } from './db.js';
import { enrichStories } from './enrich.js';
const db=await openDatabase();
try { console.log(JSON.stringify(await enrichStories(db),null,2)); }
finally { await db.close(); }
