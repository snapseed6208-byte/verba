export function validTimings(value) {
  if(!Array.isArray(value) || value.length>450) return [];
  let offset=0, time=0;
  for(const cue of value) {
    if(!Array.isArray(cue) || cue.length!==4 || !cue.every(Number.isSafeInteger)) return [];
    const [start,end,from,to]=cue;
    if(start<offset || end<=start || end>900 || from<time || to<=from || to>600000) return [];
    offset=end;
    time=from;
  }
  return value;
}

export function wholeWordTimings(text, timings) {
  if(!timings?.length) return [];
  const words=[...text.matchAll(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:['’\u2010\u2011-][\p{L}\p{N}][\p{L}\p{M}\p{N}]*)*/gu)];
  const grouped=[];
  let index=0;
  for(const [start,end,from,to] of timings) {
    while(index<words.length && words[index].index+words[index][0].length<=start) index++;
    const word=words[index];
    if(!word || end<=word.index || (words[index+1] && end>words[index+1].index)) continue;
    const previous=grouped.at(-1);
    if(previous?.[0]===word.index) previous[3]=Math.max(previous[3],to);
    else grouped.push([word.index,word.index+word[0].length,from,to]);
  }
  return grouped;
}

export function miniMaxTimings(text, subtitles) {
  const normalize=value=>value.toLowerCase().replace(/[‘’]/g,"'");
  const normalized=normalize(text);
  const cues=[];
  let offset=0;
  for(const subtitle of subtitles) {
    if(!Array.isArray(subtitle?.timestamped_words)) continue;
    for(const word of subtitle.timestamped_words) {
      const value=typeof word?.word==='string' ? word.word.trim() : '';
      if(!Number.isFinite(word?.time_begin) || !Number.isFinite(word?.time_end)) continue;
      const from=Math.round(word.time_begin), to=Math.round(word.time_end);
      if(!/[\p{L}\p{N}]/u.test(value) || !Number.isFinite(from) || !Number.isFinite(to) || to<=from) continue;
      const start=normalized.indexOf(normalize(value),offset);
      if(start<0) continue;
      offset=start+value.length;
      cues.push([start,offset,from,to]);
    }
  }
  return wholeWordTimings(text,validTimings(cues));
}

const sentenceSegmenter = new Intl.Segmenter('en',{granularity:'sentence'});
export function sentences(text) {
  return sentenceSegmenter.segment(text);
}

const chineseSentenceSegmenter=new Intl.Segmenter('zh',{granularity:'sentence'});

export function chineseSentences(text) {
  const parts=text.trim().split(/(\r?\n[\t ]*\r?\n(?:[\t ]*\r?\n)*)/);
  const sentences=[];
  for(const [index,part] of parts.entries()) {
    if(index%2) sentences[sentences.length-1]+=part;
    else sentences.push(...[...chineseSentenceSegmenter.segment(part)].map(row=>row.segment).filter(row=>row.trim()));
  }
  return sentences;
}

export function alignmentRows(english,chinese,plan) {
  if(!Array.isArray(plan) || plan.length!==english.length) throw Error('Invalid alignment');
  let usedChinese=0;
  const rows=english.map((part,segment)=>{
    let usedEnglish=0;
    if(!Array.isArray(plan[segment])) throw Error('Invalid segment alignment');
    const groups=plan[segment].map(pair=>{
      const [takeEnglish,takeChinese,review]=Array.isArray(pair)?pair:[];
      if(!Number.isSafeInteger(takeEnglish) || takeEnglish<1 || takeEnglish>2 || usedEnglish+takeEnglish>part.length ||
        !Number.isSafeInteger(takeChinese) || takeChinese<0 || usedChinese+takeChinese>chinese.length ||
        typeof review!=='boolean') throw Error('Invalid group alignment');
      const group={
        start:usedEnglish,end:usedEnglish+takeEnglish,
        en:part.slice(usedEnglish,usedEnglish+takeEnglish).join('').trim(),
        zh:chinese.slice(usedChinese,usedChinese+takeChinese).join('').trim(),
        review:review || takeChinese===0
      };
      usedEnglish+=takeEnglish;
      usedChinese+=takeChinese;
      return group;
    });
    if(usedEnglish!==part.length) throw Error('Incomplete English alignment');
    return groups;
  });
  if(usedChinese!==chinese.length) throw Error('Incomplete Chinese alignment');
  return rows;
}

export function readingGroups(lines,entry) {
  if(!lines.length) return [];
  const groups=entry?.groups;
  if(Array.isArray(groups) && groups.length) {
    let start=0;
    const valid=groups.every(group=>{
      if(group?.start!==start || !Number.isSafeInteger(group.end) || group.end<=start ||
        group.end>lines.length || typeof group.zh!=='string') return false;
      start=group.end;
      return true;
    });
    if(valid && start===lines.length) return groups.flatMap(group=>{
      if(group.end-group.start<=2) return [group];
      return defaultReadingGroups(lines.slice(group.start,group.end)).map(range=>({
        start:group.start+range.start,end:group.start+range.end,zh:'',contextZh:group.zh
      }));
    });
  }
  const ranges=defaultReadingGroups(lines);
  if(!entry?.text) return ranges;
  if(ranges.length===1) return [{...ranges[0],zh:entry.text}];
  return ranges.map(range=>({...range,contextZh:entry.text}));
}

function defaultReadingGroups(lines) {
  const ranges=[];
  for(const [index,{segment}] of lines.entries()) {
    const follows=/^\s*(?:but (?:that|it|this|I|instead)|(?:and|so) (?:that|this)|(?:that|this) (?:means|is why)|it[’']s (?:about|more about)|instead\b|because of that)\b/i.test(segment);
    const previous=ranges.at(-1);
    if(follows && previous && index-previous.start===1) previous.end=index+1;
    else ranges.push({start:index,end:index+1,zh:''});
  }
  return ranges;
}

export function sentenceAt(text,cues,seconds) {
  if(!cues?.length) return null;
  const ms=seconds*1000;
  let current=cues[0];
  for(const cue of cues) {
    if(cue[2]>ms) break;
    current=cue;
  }
  for(const {index,segment} of sentences(text)) {
    const end=index+segment.length;
    if(current[0]<index || current[0]>=end) continue;
    const sentence=cues.filter(cue=>cue[0]>=index && cue[0]<end);
    return [sentence[0][2]/1000,sentence.at(-1)[3]/1000];
  }
  return null;
}

export function activeWord(cues, seconds) {
  const ms=seconds*1000;
  let lo=0, hi=cues.length;
  while(lo<hi) {
    const mid=(lo+hi)>>1;
    if(cues[mid][2]<=ms) lo=mid+1;
    else hi=mid;
  }
  return lo>0 && ms<cues[lo-1][3] ? lo-1 : -1;
}
