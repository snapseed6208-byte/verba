const TIMESTAMP = '(?:(\\d{1,3}):)?([0-5]?\\d):([0-5]\\d)[.,](\\d{3})';
const rangePattern = new RegExp('^\\s*'+TIMESTAMP+'\\s+-->\\s+'+TIMESTAMP+'(?:\\s|$)');
const time = ([h,m,s,ms]) => Number(h||0)*3600+Number(m)*60+Number(s)+Number(ms)/1000;
const han = /\p{Script=Han}/u;
const en = /\p{Script=Latin}/u;
const wordPattern = /[\p{L}]+(?:[’'-][\p{L}]+)*/gu;
const endTimes = new WeakMap();

function subtitleText(value) {
  const entities = {'amp':'&','lt':'<','gt':'>','nbsp':' ','lrm':'','rlm':'','quot':'"','apos':"'"};
  return value.replace(/<[^>]+>/g,'').replace(/&([a-z]+);/gi,(match,name)=>entities[name]??match).trim();
}

export function parseSubtitles(input) {
  const source = input.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n').trim();
  const format = /^WEBVTT(?:\s|$)/.test(source) ? 'vtt' : 'srt';
  const cues = [];
  for (const block of source.split(/\n[ \t]*\n+/)) {
    if (/^(NOTE(?:\s|$)|STYLE(?:\s|$)|REGION(?:\s|$)|WEBVTT(?:\s|$))/.test(block)) continue;
    const lines = block.split('\n');
    const position = lines.findIndex(line=>rangePattern.test(line));
    if (position<0) continue;
    const match = lines[position].match(rangePattern);
    const start = time(match.slice(1,5)), end = time(match.slice(5,9));
    const raw = lines.slice(position+1).join('\n').trim();
    const textLines = raw.split('\n').map(subtitleText).filter(Boolean);
    const english = textLines.filter(line=>en.test(line) && !han.test(line));
    if (!english.length || end<=start) continue;
    const speakers = [...raw.matchAll(/<v(?:\.[\w.-]+)*\s+([^>]+)>/gi)].map(match=>match[1].trim());
    const words=format==='vtt' && english.length===1?timedWords(raw,english[0],start,end):[];
    cues.push({id:format+':'+start+':'+cues.length,start,end,text:english.join(' '),raw,source:format,...(words.length?{words}:{}),
      translation:textLines.filter(line=>han.test(line)).join(' '),speaker:[...new Set(speakers)].join(' / ')});
  }
  if (!cues.length) throw Error('没有找到带有效时间戳的英文字幕。请选择英文或英中双语 SRT / VTT。');
  if (cues.length>12000) throw Error('字幕超过 12,000 条，请分段导入。');
  return cues.sort((a,b)=>a.start-b.start);
}

export function cueAt(cues,seconds,offset=0) {
  const target = seconds-offset;
  let left = 0, right = cues.length;
  while (left<right) {
    const middle = (left+right)>>>1;
    if (cues[middle].start<=target) left=middle+1;
    else right=middle;
  }
  return left-1;
}

function timedWords(raw,text,start,end) {
  const line=raw.split('\n').find(value=>subtitleText(value)===text);
  if (!line) return [];
  const markers=[...line.matchAll(new RegExp('<'+TIMESTAMP+'>','g'))];
  if (!markers.length) return [];
  const chunks=[];
  let previous=0, from=start;
  for (const marker of markers) {
    const next=time(marker.slice(1));
    if (next<=from || next>=end) return [];
    chunks.push([line.slice(previous,marker.index),from,next]);
    previous=marker.index+marker[0].length;
    from=next;
  }
  chunks.push([line.slice(previous),from,end]);
  const words=[...text.matchAll(wordPattern)];
  if (words.length!==chunks.length) return [];
  const timed=[];
  for (const [index,[rawWord,begin,finish]] of chunks.entries()) {
    const tokens=subtitleText(rawWord).match(wordPattern);
    const original=words[index];
    if (tokens?.length!==1 || tokens[0]!==original[0]) return [];
    timed.push([original.index,original.index+original[0].length,Math.round(begin*1000),Math.round(finish*1000)]);
  }
  return timed;
}

export function activeCueAt(cues,seconds,offset=0) {
  const target=seconds-offset;
  const index=cueAt(cues,seconds,offset);
  if (index<0 || cues[index].end>target) return index;
  let latestEnd=endTimes.get(cues);
  if (!latestEnd) {
    let max=0;
    latestEnd=cues.map(cue=>max=Math.max(max,cue.end));
    endTimes.set(cues,latestEnd);
  }
  for (let i=index-1;i>=0 && latestEnd[i]>target;i--) {
    if (cues[i].end>target) return i;
  }
  return -1;
}

export function cueRange(cue,offset=0,duration=Infinity) {
  const start=Math.max(0,cue.start+offset);
  const end=Math.min(duration,cue.end+offset);
  return end>start ? [start,end] : null;
}

export function clockTime(seconds) {
  if (!Number.isFinite(seconds) || seconds<0) return '—';
  const whole = Math.floor(seconds);
  const parts = [Math.floor(whole/3600),Math.floor(whole/60)%60,whole%60];
  return parts.slice(parts[0]?0:1).map(part=>String(part).padStart(2,'0')).join(':');
}

export function anchorKey(cue) {
  return JSON.stringify([cue.id,cue.start,cue.end,cue.text]);
}
