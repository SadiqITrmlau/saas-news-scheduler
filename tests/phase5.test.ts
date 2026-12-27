import { describe, expect, it, vi } from 'vitest';
import { openDatabase } from '../src/db.js';
import { Collector, type fetchFeed } from '../src/collector.js';
import { NewsScheduler, slotAt } from '../src/scheduler.js';
import { createApp } from '../src/app.js';

describe('scheduler end-to-end', () => {
  it('collects, enriches and serves five ranked stories across two slots', async () => {
    const db = await openDatabase('memory://');
    const now = Date.now();
    const titles = [
      'Aster launches SaaS invoicing', 'Boreal launches SaaS scheduling',
      'Cobalt launches SaaS analytics', 'Delta launches SaaS billing',
      'Evergreen launches SaaS reporting', 'Fjord launches SaaS collaboration'
    ];
    const feed = titles.map((title, i) => ({
      title, link: 'https://example.com/news/' + i,
      pubDate: new Date(now - 3600000 - i * 1000).toISOString(),
      contentSnippet: title + ' for business customers.'
    }));
    vi.stubEnv('OPENAI_API_KEY', 'test-key');
    const ai = vi.fn(async () => Response.json({
      status: 'completed', output: [{ content: [{ type: 'output_text',
        text: JSON.stringify({ summary: 'A software provider introduced a new service.' })
      }] }]
    }));
    vi.stubGlobal('fetch', ai);
    const collector = new Collector(db, (async () => feed) as typeof fetchFeed,
      async a => ({ article: { ...a, checkedAt: new Date().toISOString(), dateBasis: 'page' }, reason: 'verified' }));
    const scheduler = new NewsScheduler(db, collector, null);
    const app = createApp(db, collector, false, scheduler);
    try {
      await scheduler.tick(now);
      const response = await app.inject({ method: 'GET', url: '/api/digest/current' });
      expect(response.statusCode).toBe(200);
      const first = response.json();
      expect(first.items).toHaveLength(5);
      expect(new Set(first.items.map((a: { id: number }) => a.id)).size).toBe(5);
      expect(first.items.every((a: { summary_method: string; url: string; summary: string }) =>
        a.summary_method === 'openai' && a.url.startsWith('https://example.com/news/') && !!a.summary)).toBe(true);
      expect(first.items.map((a: { score: number }) => a.score)).toEqual(
        first.items.map((a: { score: number }) => a.score).sort((a: number, b: number) => b - a));
      expect(ai).toHaveBeenCalledTimes(6);
      await scheduler.tick(now + 1000);
      expect((await db.query('SELECT id FROM runs')).rows).toHaveLength(1);
      await scheduler.tick(now + 7200000);
      expect((await db.query('SELECT id FROM runs')).rows).toHaveLength(2);
      expect((await db.query('SELECT id FROM articles')).rows).toHaveLength(6);
      expect((await db.query('SELECT scheduled_at FROM app_digests')).rows).toHaveLength(2);
      expect(ai).toHaveBeenCalledTimes(6);
      expect(slotAt(now + 7200000)).not.toBe(slotAt(now));
    } finally {
      await app.close(); await db.close();
      vi.unstubAllGlobals(); vi.unstubAllEnvs();
    }
  }, 60000);
});
