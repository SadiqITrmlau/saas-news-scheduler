import { canonicalUrl, publicationTime, type Processed } from './process.js';
export type VerifiedArticle = Processed & {
  checkedAt: string;
  dateBasis: 'page' | 'feed';
};
export type Verification = { article: VerifiedArticle | null; reason: string };
function attributes(tag: string): Record<string,string> {
  const out: Record<string,string> = {};
  const re = /([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
  for (const m of tag.matchAll(re)) out[m[1].toLowerCase()] = (m[2] ?? m[3] ?? m[4]).replace(/&amp;/g,'&');
  return out;
}
export function pageMetadata(html: string): {published: string | null; canonical: string | null} {
  let published: string | null = null, canonical: string | null = null;
  for (const tag of html.match(/<(?:meta|link)\b[^>]*>/gi) ?? []) {
    const a = attributes(tag);
    const key = (a.property ?? a.name ?? a.itemprop ?? '').toLowerCase();
    if (['article:published_time','datepublished','pubdate','publishdate','parsely-pub-date'].includes(key) && a.content && !published) published=a.content;
    if ((a.rel ?? '').toLowerCase().split(/\s+/).includes('canonical') && a.href) canonical=a.href;
  }
  if (!published) {
    const findArticleDate=(value:unknown, depth=0):string|null=>{
      if (!value || typeof value!=='object' || depth>8) return null;
      if (Array.isArray(value)) {
        for (const entry of value) { const date=findArticleDate(entry,depth+1); if (date) return date; }
        return null;
      }
      const obj=value as Record<string,unknown>;
      const types=Array.isArray(obj['@type'])?obj['@type']:[obj['@type']];
      if (types.some(t=>typeof t==='string' && /^(?:NewsArticle|Article|BlogPosting|TechArticle)$/i.test(t)) && typeof obj.datePublished==='string') return obj.datePublished;
      for (const child of Object.values(obj)) { const date=findArticleDate(child,depth+1); if (date) return date; }
      return null;
    };
    for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
      if ((attributes(match[1]).type ?? '').toLowerCase()!=='application/ld+json') continue;
      try { published=findArticleDate(JSON.parse(match[2])); } catch { /* Ignore malformed structured data. */ }
      if (published) break;
    }
  }
  return {published,canonical};
}
async function readHead(response: Response): Promise<string> {
  if (!response.body) return '';
  const reader=response.body.getReader(), decoder=new TextDecoder();
  let html='', bytes=0;
  try {
    while (bytes<1048576) {
      const chunk=await reader.read();
      if (chunk.done) break;
      bytes+=chunk.value.byteLength;
      html+=decoder.decode(chunk.value,{stream:true});
      if (/<\/head\s*>/i.test(html)) break;
    }
  } finally { await reader.cancel().catch(()=>{}); }
  return html;
}
export async function verifyArticle(a: Processed, now: number): Promise<Verification> {
  try {
    const response=await fetch(a.url,{signal:AbortSignal.timeout(12000),headers:{'User-Agent':'SaaSNewsScheduler/1.0','Accept':'text/html,application/xhtml+xml'}});
    if (!response.ok) { await response.body?.cancel(); return {article:null,reason:'http_'+response.status}; }
    if (!/html/i.test(response.headers.get('content-type') ?? '')) {
      await response.body?.cancel(); return {article:null,reason:'not_html'};
    }
    const finalUrl=canonicalUrl(response.url);
    if (!finalUrl || new URL(finalUrl).pathname === '/' || /\/(?:feed|rss|index)(?:\/|$)/i.test(new URL(finalUrl).pathname)) {
      await response.body?.cancel(); return {article:null,reason:'not_article_url'};
    }
    const meta=pageMetadata(await readHead(response));
    let url=finalUrl;
    if (meta.canonical) {
      try {
        const candidate=canonicalUrl(new URL(meta.canonical,finalUrl).toString());
        if (candidate && new URL(candidate).hostname===new URL(finalUrl).hostname && new URL(candidate).pathname!=='/') url=candidate;
      } catch { /* Keep the resolved article URL. */ }
    }
    const pageTime=meta.published ? publicationTime(meta.published) : null;
    if (meta.published && pageTime===null) return {article:null,reason:'invalid_page_date'};
    const time=pageTime ?? Date.parse(a.publishedAt);
    if (!Number.isFinite(time) || time>now || time<=now-86400000) return {article:null,reason:'outside_window'};
    return {article:{...a,url,publishedAt:new Date(time).toISOString(),checkedAt:new Date().toISOString(),dateBasis:pageTime===null?'feed':'page'},reason:'verified'};
  } catch { return {article:null,reason:'fetch_failed'}; }
}
