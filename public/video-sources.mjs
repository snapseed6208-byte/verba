export const SOURCE_NAMES = {youtube:'YouTube',bilibili:'B 站',douyin:'抖音',local:'本地视频',demo:'示例视频'};
const hosts = {
  youtube:new Set(['youtube.com','www.youtube.com','m.youtube.com','youtu.be']),
  bilibili:new Set(['bilibili.com','www.bilibili.com','m.bilibili.com','b23.tv']),
  douyin:new Set(['douyin.com','www.douyin.com','v.douyin.com','www.iesdouyin.com','iesdouyin.com','live.douyin.com'])
};

export function sourceUrl(input) {
  try {
    const url = new URL(input);
    if (url.protocol !== 'https:' || url.port || url.username || url.password) return null;
    const platform = Object.keys(hosts).find(key => hosts[key].has(url.hostname));
    return platform ? {url,platform} : null;
  } catch { return null; }
}

export function identifyVideo(input) {
  const urls = String(input).match(/https:\/\/[^\s\u3000，。！））【】<>"“”]+/g) || [];
  const parsed = urls.map(value => sourceUrl(value.replace(/[),.;!?]+$/g,''))).find(Boolean);
  if (!parsed) throw Error('请粘贴 B 站、YouTube 或抖音的视频链接。抖音分享口令需包含链接。');
  const {url,platform} = parsed;
  const original = url.href;
  if (['b23.tv','v.douyin.com'].includes(url.hostname)) return {platform,original,short:true};
  let videoId, canonical, part;
  if (platform === 'youtube') {
    videoId = url.hostname==='youtu.be' ? url.pathname.split('/')[1] :
      url.pathname==='/watch' ? url.searchParams.get('v') : url.pathname.match(/^\/(?:shorts|embed|live)\/([^/]+)\/?$/)?.[1];
    if (!/^[\w-]{11}$/.test(videoId||'')) throw Error('YouTube 链接缺少有效的视频 ID。');
    canonical = 'https://www.youtube.com/watch?v='+videoId;
  } else if (platform === 'bilibili') {
    videoId = url.pathname.match(/^\/video\/(BV[0-9a-zA-Z]{10})\/?$/)?.[1];
    if (!videoId) throw Error('请使用包含 BV 号的 B 站视频链接。');
    const value = url.searchParams.get('p') || '1';
    if (!/^[1-9]\d{0,4}$/.test(value)) throw Error('B 站分 P 编号无效。');
    part = Number(value);
    canonical = 'https://www.bilibili.com/video/'+videoId+'/?p='+part;
  } else {
    if (url.hostname==='live.douyin.com') throw Error('抖音直播暂不可导入，请使用视频作品链接。');
    videoId = url.pathname.match(/^\/(?:share\/)?video\/(\d{10,25})\/?$/)?.[1];
    if (!videoId) {
      if (url.pathname.includes('/note/')) throw Error('此抖音链接是图文，请使用视频作品链接。');
      if (url.pathname.includes('/user/')) throw Error('此抖音链接是账号主页，请打开具体视频再分享。');
      throw Error('抖音链接中未找到有效的视频作品 ID。');
    }
    canonical = 'https://www.douyin.com/video/'+videoId;
  }
  const playback = platform==='douyin' ? 'external' : 'embed';
  return {id:platform+':'+videoId+(part?':'+part:''),platform,videoId,original,canonical,part,playback};
}

export function bilibiliFrame(item,time=0) {
  const query = new URLSearchParams({bvid:item.videoId,p:String(item.part),page:String(item.part),autoplay:'0'});
  if (item.cid) query.set('cid',String(item.cid));
  if (time>0) query.set('t',String(Math.floor(time)));
  return 'https://player.bilibili.com/player.html?'+query;
}
