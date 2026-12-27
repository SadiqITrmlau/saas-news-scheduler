const stop = new Set('a an the and or to of in on for with by at from is are its it as this that new more into how what why your our will now has have using about says said ai software platform cloud tech technology company companies tool tools launch launches launched release releases released introduce introduces introduced announce announces announced acquisition acquires acquired funding raises raised update updates features product products'.split(' '));
export function terms(text:string):Set<string> {
  return new Set((text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter(w=>w.length>2 && !stop.has(w)).map(w=>w.replace(/(?:ing|ed|s)$/,'')).filter(w=>w.length>2));
}
const eventPatterns:[string,RegExp][]=[
  ['funding',/\b(rais(?:e[sd]?|ing)|funding|series [abc]|seed round|investment)\b/i],
  ['acquisition',/\b(acquir\w*|acquisition|merger|merg\w*|buys?|purchase[sd]?)\b/i],
  ['launch',/\b(launch\w*|introduc\w*|releas\w*|unveil\w*|rolls? out|announc\w*|ships?|available)\b/i],
  ['partnership',/\b(partner\w*|collaborat\w*|integrat\w*)\b/i]
];
export function eventType(title:string):string|null {
  return eventPatterns.find(([,re])=>re.test(title))?.[0] ?? null;
}
export function relevance(title:string, snippet:string, category:string, publishedAt:string, now:number) {
  const text=title+' '+snippet;
  const focused=/\b(saas|software as a service|enterprise software|business software|crm|erp|b2b|developer tools?|sdk|framework|code editor|llm|copilot|ai agents?|inference|cloud|kubernetes|workflow|automation)\b/i.test(text);
  const titleMatch=/\b(saas|software|crm|erp|b2b|developer|cloud|copilot|llm|workflow|inference|ai)\b/i.test(title);
  const age=Math.max(0,(now-Date.parse(publishedAt))/3600000);
  const topical=(focused?40:20)+(titleMatch?10:0);
  const freshness=Math.max(0,20-Math.floor(age));
  const event=eventType(title)?15:0;
  const detail=/\b(\d+(?:\.\d+)?\s*(?:million|billion|%|m\b|bn\b)|version \d|series [abc])\b/i.test(text)?10:4;
  const penalty=/\b(opinion|sponsored|webinar|roundup|giveaway)\b/i.test(title)?12:0;
  const score=Math.max(0,Math.min(100,topical+freshness+event+detail-penalty));
  return {score,accepted:focused && score>=45,components:{topical,freshness,event,detail,penalty},category};
}
export function sameStory(a:{title:string;publishedAt:string}, b:{title:string;publishedAt:string}):boolean {
  if (Math.abs(Date.parse(a.publishedAt)-Date.parse(b.publishedAt))>48*3600000) return false;
  if (a.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim()===b.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim()) return true;
  const x=terms(a.title),y=terms(b.title);
  if (!x.size || !y.size) return false;
  const shared=[...x].filter(t=>y.has(t));
  const j=shared.length/(x.size+y.size-shared.length);
  const containment=shared.length/Math.min(x.size,y.size);
  if (shared.length>=3 && (j>=0.45 || containment>=0.7)) return true;
  const ea=eventType(a.title),eb=eventType(b.title);
  return !!ea && ea===eb && shared.length>=2 && j>=0.3;
}

