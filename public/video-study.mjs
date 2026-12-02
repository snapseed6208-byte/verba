import {read,store,write} from './storage.mjs';
import {localDefinition,dictionaryTerm} from './video-dictionary.mjs';
import {SOURCE_NAMES,identifyVideo} from './video-sources.mjs';
import {parseSubtitles,cueAt,activeCueAt,cueRange,clockTime,anchorKey} from './video-cues.mjs';
import {activeWord} from './reading.mjs';
import {mountVideo,audioForTranscription} from './video-media.mjs';
import {openMicrophone,releaseMicrophone} from './recording-mic.mjs';
import {demo,demoAnalysis,demoWord} from './video-demo.mjs';
import {readMedia,listPositions,savePosition,listVideos,listFavorites,saveVideo,saveFavorite,requestVideo,exchangeVideoRecords} from './video-storage.mjs';

const $=id=>document.getElementById(id);
const mobile=matchMedia('(max-width: 899px)');
const items=new Map([[demo.id,demo]]), positions=new Map(), favorites=new Map(), notes=new Map(), pending=new Map();
let item, adapter, mediaFile, selected=-1, loop=false, clip=null, follow=true, filter='all', analysisMode=false;
let analysisScroll,reviewing=false,pronunciationAudio;
let playingIndex=-1,playingTime=0,playingRow=null,playingWord=null;
let wordNodes=[];
let showEn=true, showZh=true, generation=0, lastPosition=0, toastTimer, word, mic, takeUrl, returnPosition, syncInProgress;
const sectionNodes=['library','saved','study'];
const labels={library:'视频资料库',saved:'词句收藏',study:'逐句精读'};

function node(tag,text='',className='') {
  const element=document.createElement(tag);
  if (text) element.textContent=text;
  if (className) element.className=className;
  return element;
}
function icon(id) {
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('aria-hidden','true');
  const use=document.createElementNS(svg.namespaceURI,'use');
  use.setAttribute('href','#i-'+id);
  svg.append(use);
  return svg;
}
function button(text,action,className='',symbol='') {
  const btn=node('button',text,className);
  btn.type='button';
  if (symbol) btn.prepend(icon(symbol));
  btn.onclick=action;
  return btn;
}
function message(id,text='') {
  $(id).textContent=text;
  $(id).hidden=!text;
}
function toast(text) {
  clearTimeout(toastTimer);
  message('toast',text);
  toastTimer=setTimeout(()=>message('toast'),4000);
}
function currentCue() { return item?.cues?.[selected]; }
function position(id) { return positions.get(id)||{}; }
function titleOf(entry) { return entry.title||SOURCE_NAMES[entry.platform]+' · '+entry.videoId; }
function route(kind,id='',cue='',review=false) {
  const target=kind==='study'?'#video='+encodeURIComponent(id)+(cue?'&cue='+encodeURIComponent(cue):'')+(review?'&review=1':''):kind==='saved'?'#saved':'';
  if (location.hash===target) return;
  history.pushState(null,'',location.pathname+location.search+target);
  void renderRoute(true);
}
function activeNav(kind,focus) {
  for (const id of sectionNodes) $(id).hidden=id!==kind;
  $('back-library').hidden=kind==='library';
  $('focus-mode').hidden=kind!=='study';
  $('nav-library').toggleAttribute('aria-current',kind!=='saved');
  $('nav-saved').toggleAttribute('aria-current',kind==='saved');
  $(kind==='saved'?'nav-saved':'nav-library').setAttribute('aria-current','page');
  $('breadcrumbs').replaceChildren(node('span','言辞 Verba /','crumb-parent'),labels[kind]);
  $('mobile-saved').hidden=kind==='study';
  $('mobile-saved').replaceChildren(icon(kind==='saved'?'folder':'star'),kind==='saved'?'视频资料库':'词句收藏');
  if (kind!=='study') setFocus(false);
  if (focus) $(kind==='study'?'video-title':kind+'-title').focus({preventScroll:true});
}
function setFocus(on) {
  document.documentElement.classList.toggle('focus-mode',on);
  $('focus-mode').setAttribute('aria-pressed',String(on));
  $('focus-mode').querySelector('span').textContent=on?'退出沉浸':'沉浸模式';
  $('focus-mode').setAttribute('aria-label',on?'退出沉浸':'沉浸模式');
}

function mediaStatus(text) { message('media-state',text); }
function controls() {
  const cue=currentCue();
  const timed=adapter?.ready && cue && cueRange(cue,item.offset||0,adapter.duration()||Infinity);
  $('prev-cue').disabled=!cue || selected<=0;
  $('next-cue').disabled=!cue || selected+1>=item.cues.length;
  $('repeat-cue').disabled=!timed;
  $('loop-cue').disabled=!timed;
  $('record-cue').disabled=!timed;
  $('save-sentence').hidden=!cue || reviewing;
  $('loop-cue').setAttribute('aria-pressed',String(loop));
  $('native-controls').hidden=adapter?.kind!=='native' || !adapter.ready;
  $('video-speed').disabled=!adapter?.ready;
  for (const option of $('video-speed').options) option.disabled=!adapter?.rates().includes(Number(option.value));
  $('video-meta').textContent=[SOURCE_NAMES[item.platform],item.id===demo.id?'合成语音演示':'',item.part>1?'P'+item.part:'',
    clockTime(adapter?.duration()||item.duration||NaN),item.cues?.length?item.cues.length+' 句':'待补字幕'].filter(value=>value && value!=='—').join('  ·  ');
}
function paintMediaClock() {
  if (adapter?.kind!=='native' || !adapter.ready) return;
  const time=adapter.time(), duration=adapter.duration();
  $('video-clock').textContent=clockTime(time)+' / '+clockTime(duration);
  $('video-seek').max=duration;
  if (document.activeElement!==$('video-seek') || !$('video-seek').matches(':active')) $('video-seek').value=time;
  const playing=adapter.playing(), muted=adapter.video.muted;
  $('play-video').setAttribute('aria-label',playing?'暂停视频':'播放视频');
  $('play-video').replaceChildren(icon(playing?'pause':'play'));
  $('mute-video').setAttribute('aria-label',muted?'取消静音':'静音');
  $('mute-video').replaceChildren(icon(muted?'muted':'sound'));
}
function persistPosition(force=false) {
  if (!item || selected<0 && !adapter?.ready) return;
  const now=Date.now();
  if (!force && now-lastPosition<1200) return;
  lastPosition=now;
  const value={id:item.id,at:adapter?.ready?adapter.time():position(item.id).at||0,selected:currentCue()?.id||'',updatedAt:now};
  positions.set(item.id,value);
  void savePosition(item.id,value).catch(()=>{});
}
function onMedia(type,text) {
  if (type==='notice' || type==='error') {
    if (type==='error') {
      loop=false;clip=null;paintPlaybackCue(-1,0);controls();
      if (adapter.kind==='native') {
        const video=adapter.video;
        video.hidden=true;
        $('media').append(mediaPlaceholder('视频无法播放',text));
      }
    }
    mediaStatus(text);
    return;
  }
  if (type==='ready') {
    mediaStatus('');
    controls();
    if (reviewing && currentCue()) {
      selectCue(selected,true,true);
    } else if (clip) {
      adapter.seek(clip[0]);
      if (clip.autoplay) adapter.play();
    }
    if (item.platform!=='demo' && adapter.duration()>0 && Math.abs((item.duration||0)-adapter.duration())>.1) {
      void updateItem({...item,duration:adapter.duration()}).catch(()=>toast('视频时长暂未保存。'));
    }
  }
  if (!adapter?.ready) return;
  paintMediaClock();
  const time=adapter.time();
  const playing=adapter.playing();
  if (clip && time>=clip[1]-.035) {
    if (loop && playing) {
      adapter.seek(clip[0]);
      paintPlaybackCue(selected,clip[0]);
    }
    else {
      const resting=clip.resting;
      clip=null;
      paintPlaybackCue(-1,time);
      adapter.pause();
      if (resting!==undefined) {
        adapter.seek(resting);
        return;
      }
    }
    return;
  }
  const index=playing?activeCueAt(item.cues||[],time,item.offset||0):-1;
  if (!clip && index>=0 && index!==selected) selectCue(index,false);
  paintPlaybackCue(index,time);
  if (playing || type==='ready') persistPosition();
  else if (type==='pause') persistPosition(true);
}
function paintPlaybackCue(index,time) {
  playingIndex=index;
  playingTime=time;
  const row=index>=0?$('cue-list').children[index]:null;
  if (row!==playingRow) {
    playingRow?.removeAttribute('data-playing');
    row?.setAttribute('data-playing','');
    playingRow=row;
  }
  const cue=index>=0 && index===selected?currentCue():null;
  $('sentence-card').toggleAttribute('data-playing',Boolean(cue));
  const wordIndex=cue?.words?.length?activeWord(cue.words,time-(item.offset||0)):-1;
  const word=wordIndex>=0?wordNodes[wordIndex]:null;
  if (word!==playingWord) {
    playingWord?.removeAttribute('data-playing');
    word?.setAttribute('data-playing','');
    playingWord=word;
  }
}
function selectCue(index,seek=true,replay=false) {
  if (!item?.cues?.[index]) return;
  const changed=index!==selected;
  selected=index;
  if (changed) closeWord();
  const range=cueRange(currentCue(),item.offset||0,adapter?.duration()||Infinity);
  if (seek) {
    clip=range && (replay||loop)?[...range]:null;
    if (clip) clip.autoplay=replay||loop;
    if (range && adapter?.kind==='bilibili') {
      adapter.seek(range[0]);
      positions.set(item.id,{...position(item.id),at:range[0]});
    } else if (range && adapter?.ready) {
      adapter.seek(range[0]);
      if (replay || loop) adapter.play();
    }
    persistPosition(true);
  }
  renderCue();
  if (changed && analysisMode) renderAnalysis();
}
function revealCue(force=false) {
  if (!follow && !force) return;
  const list=$('cue-list'), active=list.children[selected];
  if (!active || !list.clientHeight) return;
  const rect=list.getBoundingClientRect(), bounds=active.getBoundingClientRect();
  if (bounds.top<rect.top || bounds.bottom>rect.bottom) {
    list.scrollTop+=bounds.top-rect.top-Math.max(0,(rect.height-bounds.height)/3);
  }
}
function renderTranscript() {
  const cues=item.cues||[];
  $('cue-count').textContent=cues.length?cues.length+' 条字幕':'待补字幕';
  $('follow-cue').disabled=!cues.length;
  const rows=cues.map((cue,index)=>{
    const row=button('',()=>selectCue(index),'cue');
    const text=node('span','','cue-copy'), en=node('span',cue.text), zh=node('span',knownTranslation(cue),'cue-zh');
    en.lang='en'; en.hidden=!showEn; zh.hidden=!showZh||!zh.textContent;
    text.append(en,zh);
    row.append(node('time',clockTime(Math.max(0,cue.start+(item.offset||0)))),text);
    row.setAttribute('aria-label',clockTime(Math.max(0,cue.start+(item.offset||0)))+' '+(showEn?cue.text:(zh.textContent||'字幕')));
    return row;
  });
  $('cue-list').replaceChildren(...(rows.length?rows:[node('p','可以先观看视频，或在「媒体与字幕」里补传 SRT / VTT。','panel-empty')]));
}
function adjacentCues(entry,cue) {
  const i=entry.cues.findIndex(row=>row.id===cue.id);
  return [entry.cues[i-1],entry.cues[i+1]].filter(row=>row && Math.abs(row.start-cue.start)<=35);
}
function cacheKey(entry,cue,kind,term='') {
  const context=kind==='translation'?[]:adjacentCues(entry,cue).map(row=>[row.id,row.text,row.speaker]);
  return 'video-notes:v2:'+JSON.stringify([entry.id,anchorKey(cue),kind,term.toLowerCase(),cue.translation||'',cue.speaker||'',context]);
}
function seedNotes(entry,cue) {
  if (entry.id===demo.id && cue?.id==='demo:2') notes.set(cacheKey(entry,cue,'sentence'),demoAnalysis);
}
function knownNotes(cue,kind,term) { return cue?notes.get(cacheKey(item,cue,kind,term)):null; }
function knownTranslation(cue) { return cue?.translation || knownNotes(cue,'translation')?.translation || knownNotes(cue,'sentence')?.translation || ''; }
function populateKnown(entry,cues,g) {

  if (!cues.length) return;
  // One cursor range read scans cached notes for this video regardless of subtitle length.
  const prefix='video-notes:v2:'+JSON.stringify([entry.id]).slice(0,-1)+',';

  void store('readonly',data=>data.getAll(IDBKeyRange.bound(prefix,prefix+'\uffff')))
    .then(saved=>{
      if (generation!==g || item?.id!==entry.id) return;
      for (const row of saved) if (row?.key && row.value && !notes.has(row.key)) notes.set(row.key,row.value);
      renderTranscript();renderCue();
      if (analysisMode) renderAnalysis();
    }).catch(()=>{});
}
function renderCue() {
  const cue=currentCue(), host=$('sentence-text');
  controls();
  $('sentence-time').textContent=cue?clockTime(Math.max(0,cue.start+(item.offset||0))):'—';
  host.replaceChildren();
  wordNodes=[];
  if (cue && showEn && !reviewing) {
    const groups=knownNotes(cue,'sentence')?.groups;
    for (const group of groups?.length?groups:[{text:cue.text}]) {
      const wrap=node('span','','group'), line=node('span','','group-line');
      const expression=knownNotes(cue,'sentence')?.expressions?.find(expr=>group.text.toLowerCase().includes(expr.quote.toLowerCase()));
      if (expression) wrap.classList.add('has-term');
      line.append(...wordButtons(group.text));
      wrap.append(line);
      if (group.translation || expression) {
        const caption=node('span','','group-caption');
        const term=expression?.quote||group.text;
        const trigger=button(showZh && group.translation?group.translation:'查看意群',
          event=>openWord(event.currentTarget,term,expression,'expression'));
        trigger.setAttribute('aria-label','查看意群：'+term);
        caption.append(trigger);
        wrap.append(caption);
      }
      host.append(wrap);
    }
  }
  if (!cue) host.append(node('p','还没有英文字幕','panel-empty'));
  host.hidden=Boolean(cue && (reviewing || !showEn));
  message('sentence-zh',showZh && cue && !reviewing?knownTranslation(cue):'');
  $('translate-cue').hidden=reviewing || !cue || !showZh || Boolean(knownTranslation(cue));
  if (cue) {
    const saved=isSaved('sentence',cue.text,cue);
    $('save-sentence').querySelector('span').textContent=saved?'已收藏':'收藏本句';
    $('save-sentence').setAttribute('aria-pressed',String(saved));
  }
  const list=$('cue-list');
  list.querySelector('[aria-current=true]')?.removeAttribute('aria-current');
  list.children[selected]?.setAttribute('aria-current','true');
  paintPlaybackCue(playingIndex,playingTime);
  revealCue();
}
function wordButtons(text) {
  return text.split(/([\p{L}]+(?:[’'-][\p{L}]+)*)/gu).map((part,index)=>{
    if (index%2===0) return document.createTextNode(part);
    const token=button(part,event=>openWord(event.currentTarget,part));
    wordNodes.push(token);
    return token;
  });
}
function mediaPlaceholder(title,detail) {
  const box=node('div','','media-empty');
  box.append(icon('i-video'),node('strong',title),node('p',detail));
  return box;
}
async function openStudy(entry,anchor,focus,review=false) {
  const g=++generation;
  closeStudy();
  item=entry;selected=-1;loop=false;clip=null;follow=true;analysisMode=false;reviewing=review;
  $('rail').hidden=review;
  $('review-prompt').hidden=!review;
  $('video-title').textContent=titleOf(entry);
  const original=$('open-original');
  original.hidden=!entry.canonical;
  if (entry.canonical) {
    original.href=entry.canonical;
    original.firstChild.textContent=entry.platform==='douyin'?'打开抖音原页 ':'打开原页 ';
  }
  activeNav('study',focus);
  mediaStatus('正在读取视频…');
  $('media').replaceChildren(mediaPlaceholder('正在加载','正在打开视频或播放器。'));
  const local=await readMedia(entry.id).catch(()=>null);
  if (generation!==g) return;
  mediaFile=local;
  const previous=position(entry.id);
  const initial=(entry.cues||[]).findIndex(cue=>cue.id===(anchor||previous.selected));
  const fallback=cueAt(entry.cues||[],previous.at||0,entry.offset||0);
  selected=initial>=0?initial:entry.cues?.length?Math.max(0,fallback):-1;
  const start=anchor && currentCue()?Math.max(0,currentCue().start+(entry.offset||0)):previous.at??(entry.id===demo.id?8.4:0);
  if (entry.id===demo.id && !anchor && !previous.selected) selected=entry.cues.findIndex(cue=>cue.id==='demo:2');
  if (start>0 && !anchor && !previous.selected) positions.set(entry.id,{...previous,at:start});
  adapter=mountVideo($('media'),entry,local,start,onMedia);
  if (adapter.kind==='external') $('media').replaceChildren(mediaPlaceholder(entry.platform==='local'?'本机需要关联视频':'在原站观看',
    entry.platform==='local'?'字幕仍可阅读。通过「媒体与字幕」选择本机的视频文件。':'可以补传字幕并精读，或关联有权使用的本地视频。'));
  mediaStatus(adapter.kind==='bilibili'?'使用 B 站站外播放器。点字幕会尝试跳到对应时间；实时联动和单句循环需要本地视频。':
    adapter.kind==='youtube'?'正在连接 YouTube 播放器…':
    adapter.kind==='external'?(entry.metadataNote||''):'');
  for (const cue of entry.cues||[]) seedNotes(entry,cue);
  renderTranscript();renderCue();showTab(false);
  populateKnown(entry,entry.cues||[],g);
  persistPosition(true);
}
function closeStudy() {
  persistPosition(true);
  paintPlaybackCue(-1,0);
  closeWord();
  analysisScroll=undefined;
  for (const id of ['analysis-dialog','media-dialog','record-dialog']) if ($(id).open) $(id).close();
  resetRecording(false);
  adapter?.dispose();
  adapter=null;mediaFile=null;item=null;selected=-1;returnPosition=undefined;
}
function renderRow(entry,isContinue=false) {
  const pos=position(entry.id), row=node('article','','item-row'+(isContinue?' continue':''));
  const image=node('div','','item-image');
  image.append(icon('i-video'));
  if (entry.thumb) {
    const pic=node('img');
    pic.alt='';pic.src=entry.thumb;
    pic.onerror=()=>pic.remove();
    image.append(pic);
  }
  if (entry.duration) image.append(node('time',clockTime(entry.duration)));
  const copy=node('div','','item-copy'), info=node('div','','item-info');
  const open=()=>route('study',entry.id);
  copy.append(button(titleOf(entry),open));
  info.append(node('span',SOURCE_NAMES[entry.platform]),node('span',entry.cues?.length?'字幕就绪 · '+entry.cues.length+' 句':'待补字幕',entry.cues?.length?'ready':''));
  if (pos.at>0) info.append(node('span','学到 '+clockTime(pos.at)));
  copy.append(info);
  if (entry.duration>0 && pos.at>0) {
    const progress=node('progress','','item-progress');
    progress.max=entry.duration;progress.value=Math.min(pos.at,entry.duration);
    progress.setAttribute('aria-label','学习进度');
    copy.append(progress);
  }
  row.append(image,copy,button(isContinue?'继续精读':'打开',open,isContinue?'primary item-open':'item-open'));
  return row;
}
function renderLibrary() {
  const term=$('search').value.trim().toLowerCase();
  const all=[...items.values()].sort((a,b)=>(position(b.id).updatedAt||b.updatedAt||0)-(position(a.id).updatedAt||a.updatedAt||0));
  const filtered=all.filter(entry=>(filter==='all'||entry.platform===filter) && (titleOf(entry)+' '+SOURCE_NAMES[entry.platform]).toLowerCase().includes(term));
  const last=all.find(entry=>position(entry.id).updatedAt);
  $('continue-area').hidden=!last;
  $('continue-item').replaceChildren(...(last?[renderRow(last,true)]:[]));
  $('item-count').textContent=filtered.length+' 个视频';
  $('library-items').replaceChildren(...(filtered.length?filtered.map(entry=>renderRow(entry)):[node('p',term?'没有匹配的视频。':'这个来源还没有导入视频。','empty-library')]));
}
function favoriteId(kind,text,cue) {
  return JSON.stringify([item.id,cue.id,kind,text.toLowerCase()]);
}
function isSaved(kind,text,cue) {
  const saved=favorites.get(favoriteId(kind,text,cue));
  return Boolean(saved && !saved.removed);
}
async function toggleFavorite(kind,text,cue,details={}) {
  if (!item || !cue) return;
  const id=favoriteId(kind,text,cue), removed=isSaved(kind,text,cue);
  const record={id,kind,text,video:item.id,title:titleOf(item),platform:item.platform,part:item.part||null,cid:item.cid||null,
    canonical:item.canonical||'',cue:cue.id,time:Math.max(0,cue.start+(item.offset||0)),original:cue.text,
    translation:knownTranslation(cue),...details};
  try {
    favorites.set(id,await saveFavorite(record,removed));
    if (!$('study').hidden && currentCue() && !word) renderCue();
    toast(removed?'已取消收藏':'已加入词句收藏');
    void sync();
  } catch { toast('收藏暂未保存，请检查本机存储空间。'); }
}
function renderFavorites() {
  const records=[...favorites.values()].filter(entry=>!entry.removed).sort((a,b)=>b.updatedAt-a.updatedAt);
  $('saved-items').replaceChildren(...(records.length?records.map(entry=>{
    const row=node('article','','saved-row');
    const details=node('details','','saved-details');
    details.append(node('summary','展开原文和解释'),node('p',entry.original));
    for (const text of [entry.translation,entry.meaning,entry.example,entry.exampleZh]) if (text) details.append(node('p',text));
    const actions=node('div','','dialog-actions');
    const target=items.get(entry.video);
    const exact=target?.cues?.find(cue=>cue.id===entry.cue && cue.text===entry.original)||target?.cues?.find(cue=>cue.text===entry.original);
    const canReview=target && (target.platform==='demo' || target.platform==='youtube' && target.playback==='embed' || target.hasLocal);
    if (canReview && exact) actions.append(button('听原句',()=>route('study',entry.video,exact.id,true),'primary compact','play'));
    if (target) actions.append(button('回原视频',()=>route('study',entry.video,exact?.id),'compact','play'));
    else if (entry.canonical) {
      const link=node('a','打开原页');link.href=entry.canonical;link.target='_blank';link.rel='noopener noreferrer';actions.append(link);
    }
    actions.append(button('取消收藏',async ()=>{
      favorites.set(entry.id,await saveFavorite(entry,true));
      renderFavorites();void sync();
    },'subtle compact'));
    row.append(node('h2',entry.kind==='sentence'?'句子复习':entry.text),node('p',entry.title+' · '+clockTime(entry.time),'saved-meta'),actions,details);
    return row;
  }):[node('p','收藏的单词、表达和句子会出现在这里。','empty-library')]));
}
async function renderRoute(focus=false) {
  const target=new URLSearchParams(location.hash.slice(1));
  const entry=items.get(target.get('video'));
  if (entry) {
    if (focus) window.scrollTo(0,0);
    await openStudy(entry,target.get('cue'),focus,target.get('review')==='1');
    return;
  }
  generation++;
  closeStudy();
  if (location.hash==='#saved') { activeNav('saved',focus);renderFavorites(); }
  else { activeNav('library',focus);renderLibrary(); }
  if (focus) window.scrollTo(0,0);
}

async function subtitleFile(file) {
  if (!file) return null;
  if (file.size>2_000_000) throw Error('字幕文件大于 2 MB，请分段导入。');
  return parseSubtitles(await file.text());
}
function validFile(file) {
  if (!file || !file.size || !(/\.(mp4|webm|mov|m4v|mkv|ogv)$/i.test(file.name) || file.type.startsWith('video/'))) throw Error('请选择有效的视频文件。');
}
async function updateItem(entry,file) {
  const prior=items.get(entry.id);
  const next=await saveVideo({...prior,...entry,...(file?{hasLocal:true}:{})},file);
  items.set(next.id,next);
  if (item?.id===next.id) item=next;
  void sync();
  return next;
}
async function importLink(input) {
  const source=identifyVideo(input);
  if (source.id && items.has(source.id)) return items.get(source.id);
  try { return (await requestVideo('resolve',{input})).item; }
  catch(error) {
    if (source.short) throw error;
    return {...source,metadataNote:'来源信息暂未读取，可在媒体设置中重试。'};
  }
}
async function importEntry(input,file,subtitles) {
  if (file && input) throw Error('请选择链接或本地文件其中一种。若要为外部视频关联本机媒体，可先导入链接。');
  if (!file && !input) throw Error('请粘贴视频链接或选取本地视频。');
  const cues=await subtitleFile(subtitles);
  let entry;
  if (file) {
    validFile(file);
    entry={id:'local:'+crypto.randomUUID(),platform:'local',title:file.name.replace(/\.[^.]+$/,''),playback:'native'};
  } else entry=await importLink(input);
  const existing=items.get(entry.id);
  if (existing && !cues) return existing;
  return updateItem({...entry,cues:cues||entry.cues||[],offset:entry.offset||0},file);
}
function showImport(input='') {
  $('import-form').reset();$('import-link').value=input;
  message('import-status');
  $('import-dialog').showModal();
}
async function submitImport(event) {
  event.preventDefault();
  if ($('import-submit').disabled) return;
  $('import-submit').disabled=true;
  message('import-status','正在识别来源及读取字幕…');
  try {
    const entry=await importEntry($('import-link').value.trim(),$('import-video').files[0],$('import-subtitles').files[0]);
    if ($('import-dialog').open) $('import-dialog').close();
    route('study',entry.id);
  } catch(error) { message('import-status',error.name==='QuotaExceededError'?'本机视频存储空间不足。':error.message); }
  finally { $('import-submit').disabled=false; }
}
function describeMedia() {
  $('media-capabilities').textContent=[
    '来源：'+SOURCE_NAMES[item.platform]+(item.cid?' · cid '+item.cid:''),
    '播放：'+(adapter?.ready?'站内已就绪':adapter?.kind==='bilibili'?'B 站站外嵌入，进度读取不可用':adapter?.kind==='youtube'?'等待平台确认':'外部打开或关联本机视频'),
    '字幕：'+(item.cues?.length?item.cues.length+' 句已就绪':'待补传'),
    item.metadataNote||''
  ].filter(Boolean).join('\n');
  $('cue-offset').value=item.offset||0;
  $('retry-source').hidden=!item.original;
  $('transcribe-video').hidden=!mediaFile;
}

async function loadNotes(entry,cue,kind,term='',retry=false) {
  const key=cacheKey(entry,cue,kind,term);
  if (!retry && notes.has(key)) return notes.get(key);
  if (pending.has(key)) return pending.get(key);
  const context=kind==='translation'?[]:adjacentCues(entry,cue);
  const work=(async ()=>{
    const result=await requestVideo('analyze',{kind,cue,context,term});
    notes.set(key,result.notes);
    await write(key,{key,value:result.notes}).catch(()=>{});
    return result.notes;
  })().finally(()=>pending.delete(key));
  pending.set(key,work);
  return work;
}
function analysisSection(label,text) {
  const section=node('section','','analysis-section');
  section.append(node('h3',label),node('p',text));
  return section;
}
function renderAnalysis(status='') {
  const host=mobile.matches?$('mobile-analysis'):$('desktop-analysis');
  host.replaceChildren();
  const cue=currentCue();
  if (!cue) { host.append(node('p','补传字幕后可精读当前句。','panel-empty'));return; }
  const data=knownNotes(cue,'sentence');
  host.append(node('time',clockTime(Math.max(0,cue.start+(item.offset||0))),'analysis-time'),node('blockquote',cue.text));
  if (item.id===demo.id && cue.id==='demo:2') host.append(node('p','示例解析','analysis-time'));
  if (data) {
    host.append(analysisSection('中文理解',data.translation));
    if (data.explanation) host.append(analysisSection('这句话怎么理解',data.explanation));
    if (data.expressions?.length) {
      const section=node('section','','analysis-section');
      section.append(node('h3','值得学的表达'));
      for (const expr of data.expressions) {
        const group=node('div','','expression');
        const save=button(isSaved('expression',expr.expression,cue)?'已收藏':'收藏表达',async()=>{
          await toggleFavorite('expression',expr.expression,cue,{meaning:expr.meaning,example:expr.example,exampleZh:expr.exampleZh});
          renderAnalysis();
        },'subtle compact','star');
        group.append(button(expr.expression,event=>openWord(event.currentTarget,expr.quote,expr,'expression'),'expression-link'),node('p',expr.meaning));
        if (expr.usage) group.append(node('p',expr.usage));
        group.append(node('p',expr.example,'example'),save);
        section.append(group);
      }
      host.append(section);
    }
  } else if (knownTranslation(cue)) host.append(analysisSection('中文理解',knownTranslation(cue)));
  const actions=node('div','','analysis-actions');
  const generate=button(data?'重新解析':'解析本句',()=>void analyzeCurrent(),data?'compact':'primary compact');
  generate.disabled=status==='正在解析…';
  actions.append(generate,button('已解析重点',()=>showHighlights(host),'subtle compact'));
  host.append(actions);
  if (status) { const state=node('p',status,'panel-empty');state.setAttribute('role','status');host.append(state); }
}
function showHighlights(host) {
  host.replaceChildren(node('h3','已解析重点'),button('回到本句',()=>renderAnalysis(),'subtle compact'));
  const available=item.cues.filter(cue=>knownNotes(cue,'sentence'));
  if (!available.length) host.append(node('p','当前视频还没有已解析句子。','panel-empty'));
  for (const cue of available) host.append(button(clockTime(cue.start+(item.offset||0))+' · '+cue.text,()=>{
    selectCue(item.cues.indexOf(cue));renderAnalysis();
  },'cue'));
}
function showTab(analysis) {
  analysisMode=analysis;
  const inside=analysis && !mobile.matches;
  $('desktop-analysis').hidden=!inside;
  $('transcript').hidden=inside;
  $('show-analysis').setAttribute('aria-pressed',String(analysis));
  $('show-transcript').setAttribute('aria-pressed',String(!analysis));
  if (analysis) {
    if (mobile.matches && !$('analysis-dialog').open) {
      analysisScroll=window.scrollY;
      $('analysis-dialog').showModal();
      $('analysis-dialog').querySelector('button').focus({preventScroll:true});
      window.scrollTo(0,0);
    }
    renderAnalysis();
  } else {
    if ($('analysis-dialog').open) $('analysis-dialog').close();
    revealCue();
  }
}
async function analyzeCurrent(kind='sentence') {
  const entry=item,cue=currentCue();
  if (!cue) return;
  if (kind==='sentence') renderAnalysis('正在解析…');
  else message('study-status','正在翻译本句…');
  try {
    await loadNotes(entry,cue,kind,'',kind==='sentence');
    if (item?.id!==entry.id || currentCue()?.id!==cue.id) return;
    renderTranscript();renderCue();
    if (analysisMode) renderAnalysis();
    message('study-status');
  } catch(error) {
    if (item?.id!==entry.id || currentCue()?.id!==cue.id) return;
    if (kind==='sentence' && analysisMode) renderAnalysis(error.message);
    else message('study-status',error.message);
  }
}

function closeWord() {
  if (word) word.anchor.setAttribute('aria-pressed','false');
  word=null;
  pronunciationAudio?.pause();
  pronunciationAudio=null;
  if ('speechSynthesis' in window) speechSynthesis.cancel();
  if ($('word-dialog').open) $('word-dialog').close();
}
function positionWord(anchor) {
  const dialog=$('word-dialog');
  if (mobile.matches) { dialog.style.left='';dialog.style.top='';return; }
  const box=anchor.getBoundingClientRect();
  const width=dialog.offsetWidth, height=dialog.offsetHeight;
  const left=Math.max(12,Math.min(box.left,innerWidth-width-12));
  const top=box.bottom+8+height<innerHeight-12?box.bottom+8:Math.max(12,box.top-height-8);
  dialog.style.left=left+'px';
  dialog.style.top=top+'px';
}
function englishVoice(language) {
  if (!('speechSynthesis' in window)) return null;
  const voices=speechSynthesis.getVoices().filter(voice=>voice.lang.toLowerCase().startsWith('en'));
  if (language) return voices.find(voice=>voice.lang.toLowerCase()===language.toLowerCase())||null;
  return voices.find(voice=>voice.lang.toLowerCase()==='en-us')||voices[0]||null;
}
async function playWord(state,language='') {
  pronunciationAudio?.pause();
  if ('speechSynthesis' in window) speechSynthesis.cancel();
  const spoken=state.kind==='expression'?state.term:state.display;
  const voice=englishVoice(language);
  if (voice) {
    const speech=new SpeechSynthesisUtterance(spoken);
    speech.voice=voice;speech.lang=voice.lang;speech.rate=.9;
    speechSynthesis.speak(speech);
    return;
  }
  if (state.kind==='word') {
    const {pronunciation}=await requestVideo('pronunciation',{term:dictionaryTerm(state.term)}).catch(()=>({pronunciation:null}));
    if (state!==word) return;
    if (pronunciation) {
      pronunciationAudio=new Audio(pronunciation.audio);
      try {
        await pronunciationAudio.play();
        if (state!==word) return;
        const link=node('a','录音来源','word-source');
        link.href=pronunciation.credit;link.target='_blank';link.rel='noopener noreferrer';
        const row=$('word-content').querySelector('.word-audio');
        row?.querySelector('a')?.remove();
        row?.append(link);
        return;
      } catch {}
    }
  }
  if ('speechSynthesis' in window) {
    const speech=new SpeechSynthesisUtterance(spoken);
    speech.lang=language||'en-US';speech.rate=.9;
    speech.onerror=()=>toast('此设备暂时没有可用的英语发音。');
    speechSynthesis.speak(speech);
  } else toast('此设备暂时没有可用的英语发音。');
}
function paintWord(state,status='') {
  if (state!==word || !$('word-dialog').open) return;
  const host=$('word-content'), {cue,term,kind,expression,results,analysis,dictionary}=state;
  host.replaceChildren();
  const title=state.display;
  $('word-title').textContent=title;
  const data=analysis||{}, base=results[0]||{};
  const pos=data.pos||base.pos||(kind==='expression'?'意群':'');
  if (pos) host.append(node('span',pos,'word-pos'));
  const audio=node('div','','word-audio');
  const accents=[['en-GB','英式'],['en-US','美式']].filter(([language])=>englishVoice(language));
  if (accents.length) {
    for (const [language,label] of accents) audio.append(button(label,()=>void playWord(state,language),'subtle compact','sound'));
  } else audio.append(button('发音',()=>void playWord(state),'subtle compact','sound'));
  const ipa=dictionary?.phonetic||base.phonetic;
  if (ipa) audio.append(node('span',ipa.startsWith('/')||ipa.startsWith('[')?ipa:'/'+ipa+'/'));
  host.append(audio);
  const definitions=dictionary?.senses||results.map(row=>row.definition).filter(Boolean);
  if (kind==='word') {
    const section=node('div','','word-section');
    section.append(node('h3','词典释义'));
    if (dictionary?.form) section.append(node('p','词形 · '+dictionary.form,'word-source'));
    if (definitions.length) {
      for (const line of definitions.slice(0,3)) section.append(node('p',line));
      if (dictionary && (dictionary.senses.length>3 || dictionary.definition)) {
        const more=node('details','','word-more');
        more.append(node('summary','更多义项'));
        for (const line of definitions.slice(3)) more.append(node('p',line));
        if (dictionary.definition) more.append(node('p',dictionary.definition,'word-source'));
        section.append(more);
      }
      section.append(node('p',dictionary?'ECDICT 英汉词典':'Free Dictionary 英英词典','word-source'));
    } else section.append(node('p',state.lookup?'正在查词…':'词典暂未收录，可尝试 AI 语境解释。'));
    host.append(section);
  }
  const meaning=data.meaning||expression?.meaning||state.gloss||'';
  for (const [label,text] of [['本句义',meaning],['用法',data.explanation||expression?.usage],['例句',data.example||expression?.example]]) {
    if (!text) continue;
    const section=node('div','','word-section');section.append(node('h3',label),node('p',text));host.append(section);
  }
  const actions=node('div','','dialog-actions');
  const save=button(isSaved(kind,title,cue)?'已收藏':kind==='word'?'收藏单词':'收藏表达',async()=>{
    await toggleFavorite(kind,title,cue,{meaning:meaning||definitions.slice(0,2).join('；'),example:data.example||expression?.example||''});
    paintWord(state);
  },'subtle compact','star');
  const deep=button(analysis?'重新解释':'AI 语境解释',async()=>{
    if (state.loading) return;
    state.loading=true;paintWord(state,'正在解析…');
    let error='';
    try { state.analysis=await loadNotes(state.entry,cue,'word',term,Boolean(state.analysis)); }
    catch(err) { error=err.message; }
    state.loading=false;paintWord(state,error);
  },'compact');
  deep.disabled=Boolean(state.loading);
  actions.append(save,deep);
  host.append(actions);
  if (status) host.append(node('p',status,'panel-empty'));
  positionWord(state.anchor);
}
function openWord(anchor,term,expression=null,kind='word') {
  const cue=currentCue();
  if (!cue) return;
  closeWord();
  adapter?.pause();
  const display=kind==='word'?term:expression?.expression||term;
  const seeded=item.id===demo.id && cue.id==='demo:2' && kind==='expression' && /^break it down$/i.test(term)?demoWord:null;
  const gloss=kind==='expression'?(knownNotes(cue,'sentence')?.groups?.find(group=>group.text===term)?.translation||''):'';
  const state={anchor,term,display,kind,gloss,expression,cue,entry:item,results:seeded?[seeded]:[],
    analysis:seeded||knownNotes(cue,'word',term),lookup:kind==='word'};
  word=state;
  anchor.setAttribute('aria-pressed','true');
  $('word-dialog').showModal();
  paintWord(state);
  if (!seeded) void read(cacheKey(item,cue,'word',term)).then(row=>{
    if (row?.value && !state.loading) {state.analysis=row.value;paintWord(state);}
  }).catch(()=>{});
  if (kind!=='word') return;
  void lookupWordForCard(state);
}
async function lookupWordForCard(state) {
  const term=dictionaryTerm(state.term);
  try {
    state.dictionary=await localDefinition(term).catch(()=>null);
    if (state!==word) return;
    if (!state.dictionary) {
      const key='video-dictionary:v2:'+term;
      state.results=await read(key).catch(()=>null)||[];
      if (!state.results.length) {
        state.results=(await requestVideo('dictionary',{term})).definitions;
        if (state.results.length) await write(key,state.results).catch(()=>{});
      }
    }
  } catch {
    state.lookup=false;paintWord(state,'词典暂不可用，可稍后重试。');
    return;
  }
  state.lookup=false;paintWord(state);
}

function resetRecording(restore=true) {
  const job=mic;
  mic=null;
  if (job?.recorder?.state==='recording') job.recorder.stop();
  releaseMicrophone(job?.stream);
  const audio=$('recorded-take');
  audio.pause();
  audio.removeAttribute('src');
  audio.hidden=true;
  if (takeUrl) URL.revokeObjectURL(takeUrl);
  takeUrl=null;
  if (restore && returnPosition!==undefined && adapter?.ready) {
    clip=null;
    adapter.pause();
    adapter.seek(returnPosition);
  }
  returnPosition=undefined;
}
async function recordToggle() {
  if (mic?.recorder?.state==='recording') {mic.recorder.stop();return;}
  if (mic || !adapter?.ready) return;
  const job={};
  mic=job;
  adapter.pause();clip=null;
  $('recorded-take').pause();
  message('record-message','等待麦克风权限…');
  try {
    job.stream=await openMicrophone();
    if (mic!==job || !$('record-dialog').open) {releaseMicrophone(job.stream);return;}
    const recorder=job.recorder=new MediaRecorder(job.stream), chunks=[];
    recorder.ondataavailable=event=>{if (event.data.size) chunks.push(event.data);};
    recorder.onerror=()=>{if (mic===job) {mic=null;releaseMicrophone(job.stream);message('record-message','录音中断，请重试。');}};
    recorder.onstop=()=>{
      releaseMicrophone(job.stream);
      if (mic!==job) return;
      mic=null;
      $('record-toggle').querySelector('span').textContent='重新录音';
      if (!chunks.length) {message('record-message','没有录到声音，请重试。');return;}
      if (takeUrl) URL.revokeObjectURL(takeUrl);
      takeUrl=URL.createObjectURL(new Blob(chunks,{type:recorder.mimeType||chunks[0].type}));
      $('recorded-take').src=takeUrl;
      $('recorded-take').hidden=false;
      message('record-message','录音已就绪。可轮流听原声和本次录音。');
    };
    recorder.start();
    $('record-toggle').querySelector('span').textContent='结束录音';
    message('record-message','正在录音…');
  } catch(error) {
    releaseMicrophone(job.stream);
    if (mic!==job) return;
    mic=null;
    message('record-message',error.name==='NotAllowedError'?'麦克风权限未开启。':error.message);
  }
}

async function sync() {
  if (syncInProgress) return syncInProgress;
  syncInProgress=(async ()=>{
    if (!await exchangeVideoRecords()) return;
    const [entries,saved,progress]=await Promise.all([listVideos(),listFavorites(),listPositions()]);
    for (const entry of progress) if (entry.id!==item?.id) positions.set(entry.id,entry);
    for (const entry of entries) items.set(entry.id,entry);
    for (const entry of saved) favorites.set(entry.id,entry);
    if (!$('library').hidden) renderLibrary();
    if (!$('saved').hidden) renderFavorites();
  })().catch(()=>{}).finally(()=>{syncInProgress=null;});
  return syncInProgress;
}

for (const trigger of document.querySelectorAll('[data-close]')) trigger.onclick=()=>$(trigger.dataset.close).close();
$('nav-library').onclick=event=>{event.preventDefault();route('library');};
$('nav-saved').onclick=event=>{event.preventDefault();route('saved');};
$('back-library').onclick=()=>route('library');
$('mobile-saved').onclick=()=>route($('saved').hidden?'saved':'library');
$('collapse').onclick=()=>{
  const compact=$('shell').classList.toggle('collapsed');
  $('collapse').setAttribute('aria-pressed',String(compact));
  $('collapse').setAttribute('aria-label',compact?'展开导航':'收起导航');
};
$('focus-mode').onclick=()=>setFocus(!document.documentElement.classList.contains('focus-mode'));
$('search').oninput=renderLibrary;
$('filters').onclick=event=>{
  const btn=event.target.closest('[data-source]');
  if (!btn) return;
  filter=btn.dataset.source;
  for (const child of $('filters').children) child.setAttribute('aria-pressed',String(child===btn));
  renderLibrary();
};
$('import-open').onclick=()=>showImport($('quick-link').value.trim());
$('quick-import').onsubmit=event=>{
  event.preventDefault();
  const input=$('quick-link').value.trim();
  showImport(input);
  if (input) void submitImport(event);
};
$('import-form').onsubmit=submitImport;
$('prev-cue').onclick=()=>selectCue(selected-1);
$('next-cue').onclick=()=>selectCue(selected+1);
$('repeat-cue').onclick=()=>selectCue(selected,true,true);
$('loop-cue').onclick=()=>{
  loop=!loop;
  if (loop) selectCue(selected,true,true);
  else {clip=null;controls();}
};
$('play-video').onclick=()=>adapter?.playing()?adapter.pause():adapter?.play();
$('video-seek').oninput=()=>{
  const seconds=Number($('video-seek').value);
  loop=false;clip=null;
  adapter?.seek(seconds);
  const index=cueAt(item.cues||[],seconds,item.offset||0);
  if (index>=0) selectCue(index,false);
  persistPosition(true);
};
$('mute-video').onclick=()=>{if (adapter?.video) adapter.video.muted=!adapter.video.muted;};
$('fullscreen').onclick=()=>{
  if (document.fullscreenElement) void document.exitFullscreen();
  else if ($('screen').requestFullscreen) void $('screen').requestFullscreen().catch(()=>toast('此浏览器未进入全屏。'));
  else adapter?.video?.webkitEnterFullscreen?.();
};
$('video-speed').onchange=()=>adapter?.speed(Number($('video-speed').value));
for (const [id,language] of [['toggle-en','en'],['toggle-zh','zh']]) {
  $(id).onclick=()=>{
    const next=language==='en'?!showEn:!showZh;
    if (!next && (language==='en'?!showZh:!showEn)) {toast('至少保留一种字幕。');return;}
    if (language==='en') showEn=next;
    else showZh=next;
    $(id).setAttribute('aria-pressed',String(next));
    renderTranscript();renderCue();
  };
}
$('save-sentence').onclick=()=>void toggleFavorite('sentence',currentCue().text,currentCue(),{meaning:knownNotes(currentCue(),'sentence')?.explanation||''});
$('translate-cue').onclick=()=>void analyzeCurrent('translation');
$('reveal-review').onclick=()=>{
  reviewing=false;
  $('rail').hidden=false;
  $('review-prompt').hidden=true;
  renderCue();
  showTab(Boolean(knownNotes(currentCue(),'sentence')));
};
$('show-transcript').onclick=()=>showTab(false);
$('show-analysis').onclick=()=>showTab(true);
$('analysis-dialog').addEventListener('close',()=>{
  if (mobile.matches && !$('analysis-dialog').open && analysisMode) showTab(false);
  if (analysisScroll!==undefined) {
    if (!$('study').hidden && item) window.scrollTo(0,analysisScroll);
    analysisScroll=undefined;
  }
});
$('word-dialog').addEventListener('close',()=>{if (!$('word-dialog').open && word) closeWord();});
$('word-dialog').addEventListener('click',event=>{
  if (event.target!==$('word-dialog')) return;
  const rect=$('word-dialog').getBoundingClientRect();
  if (event.clientX<rect.left || event.clientX>rect.right || event.clientY<rect.top || event.clientY>rect.bottom) closeWord();
});
$('follow-cue').onclick=()=>{follow=true;revealCue(true);};
for (const event of ['wheel','touchmove','pointerdown']) $('cue-list').addEventListener(event,()=>{follow=false;},{passive:true});
$('cue-list').addEventListener('keydown',event=>{if (['PageUp','PageDown','Home','End','ArrowDown','ArrowUp'].includes(event.key)) follow=false;});
$('manage-media').onclick=()=>{describeMedia();message('media-dialog-state');$('media-dialog').showModal();};
$('cue-offset').onchange=async ()=>{
  const offset=Number($('cue-offset').value);
  if (!Number.isFinite(offset) || Math.abs(offset)>3600 || !item) return;
  try {
    await updateItem({...item,offset});
    loop=false;clip=null;renderTranscript();renderCue();
    message('media-dialog-state','字幕偏移已保存。');
  } catch {message('media-dialog-state','未能保存字幕偏移。');}
};
$('attach-subtitles').onchange=async event=>{
  const file=event.target.files[0], entry=item;
  event.target.value='';
  if (!file || !entry) return;
  try {
    const cues=await subtitleFile(file);
    const next=await updateItem({...entry,cues});
    if (item?.id!==entry.id) return;
    item=next;
    selected=Math.max(0,cueAt(cues,adapter?.time()||0,item.offset||0));
    loop=false;clip=null;closeWord();renderTranscript();renderCue();persistPosition(true);describeMedia();
    message('media-dialog-state','字幕已就绪，共 '+cues.length+' 句。');
  } catch(error) {message('media-dialog-state',error.message);}
};
$('attach-media').onchange=async event=>{
  const file=event.target.files[0], entry=item;
  event.target.value='';
  if (!file || !entry) return;
  try {
    validFile(file);
    const next=await updateItem(entry,file);
    if (item?.id!==entry.id) return;
    persistPosition(true);
    await openStudy(next,currentCue()?.id,false);
  } catch(error) {message('media-dialog-state',error.name==='QuotaExceededError'?'本机视频存储空间不足。':error.message);}
};
$('retry-source').onclick=async ()=>{
  const entry=item;
  if (!entry?.original) return;
  $('retry-source').disabled=true;
  message('media-dialog-state','正在重新读取来源…');
  try {
    const {item:updated}=await requestVideo('resolve',{input:entry.original});
    if (updated.id!==entry.id) throw Error('链接已指向另一条视频，原条目已保留。');
    const next=await updateItem({...entry,...updated,cues:entry.cues?.length?entry.cues:updated.cues||[]});
    if (item?.id===entry.id) {
      persistPosition(true);
      await openStudy(next,currentCue()?.id,false);
      toast(next.metadataNote||'已更新平台信息。');
    }
  } catch(error) {message('media-dialog-state',error.message);}
  finally {$('retry-source').disabled=false;}
};
$('transcribe-video').onclick=async ()=>{
  const entry=item,file=mediaFile;
  if (!file || !entry || !confirm('将从本地视频提取语音并发送到已有的 Cloudflare Workers AI 生成英文时间轴。继续吗？')) return;
  if (entry.cues?.length) {message('media-dialog-state','当前已有字幕，已保留。请用补传功能明确替换原字幕。');return;}
  $('transcribe-video').disabled=true;
  message('media-dialog-state','正在提取音轨并生成英文字幕…');
  try {
    const {cues}=await requestVideo('transcribe',{audio:await audioForTranscription(file)});
    if (items.get(entry.id)?.cues?.length) {message('media-dialog-state','已补传字幕，保留当前字幕。');return;}
    const next=await updateItem({...entry,cues});
    if (item?.id===entry.id) {
      item=next;selected=Math.max(0,cueAt(cues,adapter?.time()||0,item.offset||0));
      renderTranscript();renderCue();persistPosition(true);describeMedia();
      message('media-dialog-state','转录完成，共 '+cues.length+' 句。');
    }
  } catch(error) {message('media-dialog-state',error.message);}
  finally {$('transcribe-video').disabled=false;}
};
$('record-cue').onclick=()=>{
  adapter.pause();clip=null;loop=false;controls();
  returnPosition=adapter.time();
  $('record-toggle').querySelector('span').textContent='录这一句';
  $('record-quote').textContent=currentCue().text;
  message('record-message','录音仅在此页面临时保存。');
  $('record-dialog').showModal();
};
$('record-reference').onclick=()=>{
  if (mic) return;
  $('recorded-take').pause();
  const range=cueRange(currentCue(),item.offset||0,adapter.duration()||Infinity);
  if (!range) return;
  clip=range;clip.resting=returnPosition;
  adapter.seek(range[0]);adapter.play();
};
$('record-toggle').onclick=recordToggle;
$('recorded-take').onplay=()=>{adapter?.pause();clip=null;};
$('record-dialog').addEventListener('close',()=>resetRecording());
mobile.addEventListener('change',()=>{
  if (word) positionWord(word.anchor);
  if (!analysisMode) return;
  if (!mobile.matches && $('analysis-dialog').open) $('analysis-dialog').close();
  showTab(true);
});
addEventListener('resize',()=>{if (word) positionWord(word.anchor);});
addEventListener('keydown',event=>{
  if (!item || document.querySelector('dialog[open]') || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || event.repeat ||
    event.target.closest('input,textarea,select,[contenteditable]')) return;
  if (event.key===' ' && adapter?.ready && !event.target.closest('button,a')) adapter.playing()?adapter.pause():adapter.play();
  else if (event.key==='ArrowLeft') selectCue(selected-1);
  else if (event.key==='ArrowRight') selectCue(selected+1);
  else if ((event.key==='ArrowUp' || event.key.toLowerCase()==='r') && adapter?.ready && currentCue()) selectCue(selected,true,true);
  else if (event.key.toLowerCase()==='l' && !$('loop-cue').disabled) $('loop-cue').click();
  else if (event.key==='Escape') setFocus(false);
  else return;
  event.preventDefault();
});
addEventListener('pagehide',()=>{persistPosition(true);resetRecording(false);});
document.addEventListener('visibilitychange',()=>{
  if (document.hidden) {
    persistPosition(true);
    if (mic) {resetRecording();message('record-message','录音已暂停。');}
  } else void sync();
});
try {
  const [entries,progress,saved]=await Promise.all([listVideos(),listPositions(),listFavorites()]);
  for (const entry of entries) items.set(entry.id,entry);
  for (const entry of progress) positions.set(entry.id,entry);
  for (const entry of saved) favorites.set(entry.id,entry);
} catch {toast('本机存储不可用，刷新后可能无法保留进度。');}
addEventListener('popstate',()=>void renderRoute(true));
addEventListener('hashchange',()=>void renderRoute(true));
addEventListener('online',()=>void sync());
setInterval(()=>{if (!document.hidden) void sync();},30000);
await renderRoute();
void sync();
if ('serviceWorker' in navigator) void navigator.serviceWorker.register('/sw.js').catch(()=>{});
