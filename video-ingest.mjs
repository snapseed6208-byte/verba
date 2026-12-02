import {identifyVideo,sourceUrl} from './public/video-sources.mjs';

export async function expandShortLink(item,fetcher=fetch,signal=AbortSignal.timeout(6500)) {
  let next = item.original;
  for (let step=0;step<6;step++) {
    const target = sourceUrl(next);
    if (!target || target.platform!==item.platform) throw Error('短链接跳往了不受支持的站点。');
    if (step && !['v.douyin.com','b23.tv'].includes(target.url.hostname)) {
      try {
        const resolved = identifyVideo(next);
        if (!resolved.short) return {...resolved,original:item.original};
      } catch (error) {
        if (item.platform==='douyin') throw error;
      }
    }
    const response = await fetcher(next,{redirect:'manual',signal});
    await response.body?.cancel();
    if (![301,302,303,307,308].includes(response.status)) {
      throw Error(response.status===403 || response.status===429 ? '平台拒绝了短链访问，请复制原视频页的完整链接。' : '短链接已失效，或未能跳转到视频作品。');
    }
    const location = response.headers.get('Location');
    if (!location) throw Error('短链接缺少跳转地址。');
    next = new URL(location,next).href;
  }
  throw Error('短链接跳转次数过多，请复制完整视频链接。');
}

async function getJson(url,fetcher,signal) {
  const response = await fetcher(url,{redirect:'error',signal});
  if (!response.ok) {
    await response.body?.cancel();
    throw Error('平台暂未返回数据（'+response.status+'）。');
  }
  const size = Number(response.headers.get('Content-Length'));
  if (size>3_000_000) {
    await response.body?.cancel();
    throw Error('平台返回的数据过大。');
  }
  const reader=response.body?.getReader();
  if (!reader) throw Error('平台未返回数据。');
  let bytes=0, json='';
  const decoder=new TextDecoder();
  while (true) {
    const {value,done}=await reader.read();
    if (done) break;
    bytes+=value.byteLength;
    if (bytes>3_000_000) { await reader.cancel(); throw Error('平台返回的数据过大。'); }
    json+=decoder.decode(value,{stream:true});
  }
  return JSON.parse(json+decoder.decode());
}

export async function ingestVideo(input,fetcher=fetch) {
  let item = identifyVideo(input);
  if (item.short) item = await expandShortLink(item,fetcher);
  if (item.platform==='youtube') {
    const thumb = 'https://i.ytimg.com/vi/'+item.videoId+'/hqdefault.jpg';
    try {
      const data = await getJson('https://www.youtube.com/oembed?format=json&url='+encodeURIComponent(item.canonical),fetcher,AbortSignal.timeout(4000));
      return {...item,title:String(data.title||'').slice(0,180),thumb};
    } catch { return {...item,thumb,metadataNote:'未能读取视频标题。可尝试嵌入播放或打开原页。'}; }
  }
  if (item.platform==='douyin') return {...item,metadataNote:'已识别作品，可打开原页。作品的访问权限与可播放性以抖音页面为准。'};
  try {
    const data = await getJson('https://api.bilibili.com/x/web-interface/view?bvid='+item.videoId,fetcher,AbortSignal.timeout(4500));
    if (data.code===-404 || data.code===62002) return {...item,playback:'external',metadataNote:'B 站报告该视频已失效或无法访问。'};
    if (data.code!==0) throw Error('B 站未提供视频信息。');
    const page = data.data?.pages?.find(page=>page.page===item.part);
    if (!page) return {...item,playback:'external',metadataNote:'B 站未找到指定分 P。'};
    const title = [data.data.title,data.data.pages.length>1?page.part:''].filter(Boolean).join(' / ').slice(0,180);
    const meta = {...item,title,cid:String(page.cid),duration:Number(page.duration)||0,thumb:validBiliImage(data.data.pic)};
    try {
      const captions = await bilibiliCaption(meta,fetcher);
      return {...meta,...captions};
    } catch { return {...meta,metadataNote:'B 站未开放可读取的英文字幕，可补传字幕。'}; }
  } catch { return {...item,metadataNote:'无法确认 B 站分集信息。可尝试站外播放器或打开原页。'}; }
}

function validBiliImage(value) {
  try {
    const url=new URL(value);
    if (url.hostname.endsWith('.hdslb.com')) return 'https://'+url.hostname+url.pathname;
  } catch {}
  return '';
}

async function bilibiliCaption(item,fetcher) {
  if (!/^\d+$/.test(item.cid)) return {};
  const signal=AbortSignal.timeout(3500);
  const data=await getJson('https://api.bilibili.com/x/player/v2?bvid='+item.videoId+'&cid='+item.cid,fetcher,signal);
  const subtitle=data?.data?.subtitle?.subtitles?.find(row=>/^(?:ai-)?en(?:-|$)/i.test(row.lan||''));
  if (!subtitle?.subtitle_url) return {metadataNote:'B 站未返回公开英文字幕，可补传 SRT / VTT。'};
  const url=new URL(subtitle.subtitle_url,'https://api.bilibili.com');
  if (url.protocol!=='https:' || url.username || url.password || url.port ||
      !['aisubtitle.hdslb.com','i0.hdslb.com','i1.hdslb.com','i2.hdslb.com'].includes(url.hostname)) return {};
  const track=await getJson(url.href,fetcher,signal);
  const cues=(Array.isArray(track?.body)?track.body:[]).slice(0,12000)
    .filter(row=>Number.isFinite(row.from) && Number.isFinite(row.to) && row.from>=0 && row.to>row.from && typeof row.content==='string' && /\p{Script=Latin}/u.test(row.content))
    .map((row,index)=>({id:'bilibili:'+index,start:row.from,end:row.to,text:row.content.trim().slice(0,2500),raw:row.content.slice(0,2500),source:'bilibili',translation:''}))
    .sort((a,b)=>a.start-b.start);
  return cues.length?{cues}:{};
}

export async function lookupWord(term,fetcher=fetch) {
  if (!/^[a-z][a-z'-]{0,47}$/i.test(term)) return [];
  const data=await getJson('https://api.dictionaryapi.dev/api/v2/entries/en/'+encodeURIComponent(term.toLowerCase()),fetcher,AbortSignal.timeout(4500)).catch(()=>[]);
  if (!Array.isArray(data)) return [];
  return data.slice(0,2).flatMap(entry=>(Array.isArray(entry?.meanings)?entry.meanings:[]).slice(0,2).map(meaning=>({
    phonetic:String(entry.phonetic||(Array.isArray(entry.phonetics)?entry.phonetics.find(row=>row.text)?.text:'')||'').slice(0,80),
    pos:String(meaning.partOfSpeech||'').slice(0,40),
    definition:String(meaning.definitions?.[0]?.definition||'').slice(0,380)
  }))).filter(row=>row.definition);
}

export async function pronunciationForWord(term,fetcher=fetch) {
  if (typeof term!=='string' || !/^[a-z][a-z'-]{0,47}$/i.test(term)) return null;
  const word=term.toLowerCase();
  const signal=AbortSignal.timeout(5200);
  const wikiFetch=(url,options)=>fetcher(url,{...options,headers:{'User-Agent':'ShengduVideoStudy/1.0 (English dictionary pronunciation)'}});
  let titles=['En-us-'+word+'.ogg','En-uk-'+word+'.ogg','En-gb-'+word+'.ogg'];
  for (let attempt=0;attempt<2;attempt++) {
    const query=new URLSearchParams({action:'query',prop:'imageinfo',iiprop:'url|mime',format:'json',formatversion:'2',
      titles:titles.map(title=>'File:'+title).join('|')});
    const data=await getJson('https://commons.wikimedia.org/w/api.php?'+query,wikiFetch,signal);
    const pages=Array.isArray(data?.query?.pages)?data.query.pages:[];
    for (const page of pages) {
      const info=page?.imageinfo?.[0];
      if (!info?.mime?.startsWith('audio/')) continue;
      const audio=validWikiUrl(info.url,'upload.wikimedia.org','/wikipedia/commons/');
      const credit=validWikiUrl(info.descriptionurl,'commons.wikimedia.org','/wiki/File:');
      if (audio && credit) return {audio,credit};
    }
    if (attempt===1) break;
    const page=await getJson('https://en.wiktionary.org/w/api.php?action=parse&prop=images&format=json&formatversion=2&page='+
      encodeURIComponent(word),wikiFetch,signal);
    titles=(Array.isArray(page?.parse?.images)?page.parse.images:[]).filter(name=>typeof name==='string' &&
      /^(?:en[- _](?:us|uk|gb)[- _]|LL-Q1860[ _]\(eng\)-)/i.test(name) && /^[^|\/\\]+\.(?:ogg|oga|wav|mp3)$/i.test(name)).slice(0,4);
    if (!titles.length) break;
  }
  return null;
}

function validWikiUrl(value,host,path) {
  try {
    const url=new URL(value);
    if (url.protocol==='https:' && url.hostname===host && !url.port && !url.username && !url.password && url.pathname.startsWith(path)) {
      url.search='';
      return url.href;
    }
  } catch {}
  return '';
}
