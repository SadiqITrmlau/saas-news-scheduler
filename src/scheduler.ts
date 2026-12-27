import type { PGlite } from '@electric-sql/pglite';
import type { Collector } from './collector.js';
import { enrichStories } from './enrich.js';
import { enqueueDigest, sendDue, storeAppDigest, type EmailConfig, type Sender } from './email.js';
export function slotAt(now:number):string {
  return new Date(Math.floor(now/7200000)*7200000).toISOString();
}
export class NewsScheduler {
  private busy=false;
  private lastSlot='';
  constructor(private db:PGlite,private collector:Collector,private config:EmailConfig|null,private sender?:Sender) {}
  get running() { return this.busy; }
  get emailConfigured() { return !!this.config; }
  setEmailConfig(config:EmailConfig|null) { this.config=config; }
  async tick(at?:number) {
    if (this.busy || this.collector.running) return;
    this.busy=true;
    try {
      const now=at ?? Date.now();
      const slot=slotAt(now);
      if (slot!==this.lastSlot) {
        const result=await this.collector.run(slot);
        const processedAt=at ?? Date.now();
        if ('skipped' in result) await enrichStories(this.db,processedAt);
        await storeAppDigest(this.db,slot,processedAt);
        if (this.config) await enqueueDigest(this.db,this.config,slot,processedAt);
        this.lastSlot=slot;
      }
      if (this.config) return await sendDue(this.db,this.config,this.sender,at ?? Date.now());
    } finally { this.busy=false; }
  }
}
