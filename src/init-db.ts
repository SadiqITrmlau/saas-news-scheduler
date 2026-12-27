import { openDatabase } from './db.js';
const db = await openDatabase();
console.log('Database initialized. Sources:',(await db.query('SELECT name FROM sources ORDER BY id')).rows);
await db.close();

