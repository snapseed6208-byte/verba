export const categoryId = /^(?:live|daily|[a-f0-9-]{36})$/;
const defaults=[
  {id:'live',name:'直播跟读',changed:0},
  {id:'daily',name:'每日英语输入',changed:0}
];
export function suggestCategory(title, text) {
  const content=(title+' '+text).toLowerCase();
  if(/直播|带货|开播|下单|商品链接|橱窗|购物车|livestream|live stream|live shopping/.test(content)) return 'live';
  const clues=[
    /\b(?:thanks for joining|if you're just joining|welcome everyone|welcome back everyone|drop (?:a comment|your questions)|in the chat)\b/,
    /\b(?:shop now|add to cart|limited[- ]time|discount code|click the link|place your order|free shipping)\b/,
    /\b(?:let me show you|take a look at|we're looking at|check out this|show you the inside)\b/,
    /\b(?:backpack|handbag|this bag|our bag|product|available in|price|compartment)\b/
  ];
  return clues.slice(0,2).some(rule=>rule.test(content)) || clues.slice(2).every(rule=>rule.test(content)) ? 'live' : 'daily';
}
export function mergeCategories(...lists) {
  const byId=new Map(defaults.map(entry=>[entry.id,entry]));
  for(const list of lists) {
    if(!Array.isArray(list)) continue;
    for(const row of list) {
      if(typeof row?.id!=='string' || !categoryId.test(row.id) || typeof row.name!=='string' || row.name.length>36 || !Number.isSafeInteger(row.changed) || row.changed<1) continue;
      const current=byId.get(row.id);
      const name=row.name.trim();
      if(!current || row.changed>current.changed || (row.changed===current.changed && name>current.name)) byId.set(row.id,{id:row.id,name,changed:row.changed});
    }
  }
  return [...byId.values()];
}
