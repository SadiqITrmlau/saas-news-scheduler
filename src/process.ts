import { relevance } from './ranking.js';
export type ArticleInput = { title?: string; link?: string; contentSnippet?: string; isoDate?: string; pubDate?: string };
export type Processed = { title: string; url: string; summary: string; publishedAt: string; category: string; score: number; titleKey: string };
export function publicationTime(raw: string): number | null {
  if (!/(?:Z|[+-]\d{2}:?\d{2}|GMT|UTC|[ECMP][SD]T)$/i.test(raw.trim())) return null;
  const time = Date.parse(raw);
  return Number.isFinite(time) ? time : null;
}
const categories: [string, RegExp][] = [
  ['Funding', /\b(funding|fundrais\w*|acquisition|acquires?|series [abc]|seed round|merger)\b/i],
  ['AI software', /\b(ai|llm|chatbot|copilot|agentic|ai agents?)\b/i],
  ['SaaS', /\b(saas|software as a service|subscription software)\b/i],
  ['Enterprise', /\b(enterprise software|crm|erp|business software|workflow|automation)\b/i],
  ['Developer tools', /\b(developer tools?|framework|programming|code editor|sdk|changelog)\b/i],
  ['Cloud', /\b(cloud|aws|azure|google cloud|kubernetes)\b/i]
];
export function canonicalUrl(raw: string): string | null {
  try {
    const u = new URL(raw);
    if (!['https:','http:'].includes(u.protocol)) return null;
    u.hash = '';
    for (const key of [...u.searchParams.keys()]) if (/^(utm_|fbclid$|gclid$|mc_cid$|mc_eid$)/i.test(key)) u.searchParams.delete(key);
    u.searchParams.sort();
    return u.toString();
  } catch { return null; }
}
export function cleanText(s: string): string {
  return s.replace(/<[^>]*>/g,' ').replace(/&amp;/g,'&').replace(/&quot;/g,'"')
    .replace(/&#39;|&apos;/g,"'").replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&nbsp;/g,' ').replace(/\s+/g,' ').trim();
}
export function processArticle(item: ArticleInput, now: number): Processed | null {
  const url = canonicalUrl(item.link ?? '');
  const title = cleanText(item.title ?? '');
  // Require an explicit timezone in the feed's original date.
  const rawDate = item.pubDate ?? item.isoDate ?? '';
  const time = publicationTime(rawDate);
  if (!url || !title || time === null || time > now || time <= now - 86400000) return null;
  const category = categories.find(([,pattern]) => pattern.test(title))?.[0]
    ?? categories.find(([,pattern]) => pattern.test(cleanText(item.contentSnippet ?? '')))?.[0];
  if (!category) return null;
  const snippet = cleanText(item.contentSnippet ?? '');
  const summary = snippet ? snippet.slice(0,360) : title;
  const ranking=relevance(title,snippet,category,new Date(time).toISOString(),now);
  if (!ranking.accepted) return null;
  const score=ranking.score;
  return {title,url,summary,publishedAt:new Date(time).toISOString(),category,score,
    titleKey:title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim()};
}
export function nextBoundary(now: number): number {
  const interval = 2 * 3600000;
  return (Math.floor(now / interval) + 1) * interval;
}

