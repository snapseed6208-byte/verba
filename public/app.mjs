import {MAX, DEFAULTS, EMOTIONS, charCount, settingsValid, fingerprint, splitDraft, splitParagraphs, suppliedChinese} from './shared.mjs';
import {read,write,readProject,listProjects,hasPracticeAudio,openWorkspace,classifyExisting,commit,mergeProject,asData,audioFromData} from './storage.mjs';
import {Player} from './player.mjs';
import {syncLibrary,downloadAudio,projectSignature,syncCategories} from './sync.mjs';
import {categoryId,mergeCategories,suggestCategory} from './categories.mjs';
import {validTimings,wholeWordTimings,activeWord,sentenceAt,sentences,chineseSentences,alignmentRows,readingGroups} from './reading.mjs';
import {closeReadingNotes,showReadingNotes} from './reading-notes.mjs';

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(()=>{});

const $ = id=>document.getElementById(id);
const controls = ['mode','loops','rate','gap','seconds'];
const defaultPractice = {mode:'shadow',loops:'1',rate:'1',gap:'same',seconds:'10'};
const initial = ()=>({id:crypto.randomUUID(),title:'',updatedAt:Date.now(),lastSegment:null,draft:'', applied:'', segments:[], settings:{...DEFAULTS}, practice:{...defaultPractice}, full:null, pending:{}, generated:{}});
let project = initial(), busy=false, stopping=false, importing=false, ready=false, dialogBusy=false;
const views={practice:'跟读练习',edit:'编辑稿件',history:'历史稿件'};
const historyPageSize=12;
let historyPage=0, historyItems=[], historyLoad=0, historyFilter='active';
const historyAudio=new Map();
const previewSegmentCount=2;
let showAllSegments=false;
let auth = {};
let categories=mergeCategories();
let markedWord=null, markedSentence=null, highlightFrame=0, playingItem=null;
let importTarget;
const cache = new Map();
const errors = new Map();
const wordKeys = new WeakMap();
const segmentList = $('segments');
const player = new Player($('audio'),()=>project.practice,paintPlayer,(id,direction)=>item(project.segments[project.segments.findIndex(s=>s.id===id)+direction]));
const activeProvider = ()=>auth.provider||'minimax';
const providers = {
  'minimax-turbo':{name:'MiniMax Turbo', rate:0.0002},
  minimax:{name:'MiniMax HD', rate:0.00035},
  cosyvoice:{name:'阿里云百炼', rate:0.00008}
};
const providerName = ()=>providers[activeProvider()].name;
const fee = n=>'¥'+(n*providers[activeProvider()].rate).toFixed(4);
const typeAudio = /^audio\/[\w.+-]+$/;
const maxFile = 20_000_000;
let saveTimer, syncTimer, syncing=false, syncEnabled=false, syncAgain=false;
function storageError() { $('storage').textContent='本机保存失败。当前页面仍可使用，请导出备份后再关闭。'; }
function save() {
  clearTimeout(saveTimer);
  saveTimer=null;
  const target=project, draft=project.draft;
  target.updatedAt=Date.now();
  return commit(target).then(()=>{
    if(project===target && project.draft===draft) $('draft-save-state').textContent=draft.trim()?'原稿已保存':'';
    scheduleSync();
  }).catch(()=>{
    if(project===target && project.draft===draft) $('draft-save-state').textContent='原稿保存失败';
    storageError();
  });
}
function queueSave() {
  clearTimeout(saveTimer);
  saveTimer=setTimeout(save,180);
}
function seg(text='') { return {id:crypto.randomUUID(),text,imported:null,key:null}; }
function make(tag,text) {
  const n=document.createElement(tag);
  if(text!==undefined) n.textContent=text;
  return n;
}
function button(label,action,disabled=false) {
  const b=make('button',label);
  b.addEventListener('click',action);
  b.disabled=disabled;
  return b;
}
function localRecord(segment) {
  return (segment.imported?.text===segment.text && cache.get(segment.imported.key)) || cache.get(segment.key);
}
function item(segment) {
  if(!segment) return null;
  const i=project.segments.indexOf(segment);
  const record=localRecord(segment);
  return {id:segment.id,title:'第 '+(i+1)+' 段',blob:record?.blob,timings:wholeWordTimings(segment.text,record?.timings)};
}
function announce(message) {
  $('generation').textContent=message;
  $('editor-feedback').textContent=message;
}
function paintCaption() {
  const excerpt=project.applied || project.draft || project.segments.find(s=>s.text.trim())?.text;
  $('project-caption').textContent=document.body.dataset.view==='history'
    ? '找回以前的稿件和音频。'
    : project.title || excerpt?.trim().split(/\r?\n/)[0].slice(0,60) || project.full?.name || '未命名稿件';
}
function showView(view, focus=false) {
  if(view!=='practice') { closeReadingNotes(); cancelRecording(); exitCompare(); }
  document.body.dataset.view=view;
  $('view-title').textContent=views[view];
  for(const link of document.querySelectorAll('[data-view-target]')) {
    if(link.dataset.viewTarget===view) link.setAttribute('aria-current','page');
    else link.removeAttribute('aria-current');
  }
  paintCaption();
  if(view==='history') void loadHistory();
  if(view==='practice') {
    paintPracticeControls();
    paintPlayer(player);
  }
  if(focus) {
    window.scrollTo(0,0);
    $('view-title').focus({preventScroll:true});
  }
}
function categoryName(id) { return categories.find(row=>row.id===id)?.name || ''; }
function fillCategories(select,selected,history=false) {
  select.replaceChildren();
  if(history) select.add(new Option('全部分类','all'));
  select.add(new Option('未分类',''));
  for(const row of categories) if(row.name) select.add(new Option(row.name,row.id));
  select.value=selected==='all' || categoryName(selected) ? selected : '';
}
function paintCategory() {
  fillCategories($('project-category'),project.categoryId||'');
  $('category-hint').textContent=project.categoryId && !project.categoryManual && categoryName(project.categoryId) ? '根据稿件内容自动推荐，可手动修改。' : '';
}
function assignCategory() {
  if(!project.categoryManual) {
    const content=project.draft || project.applied || project.segments.map(segment=>segment.text).join(' ');
    project.categoryId=content.trim() || project.title ? suggestCategory(project.title,content) : undefined;
    paintCategory();
  }
}
async function saveCategory(id,name) {
  if(name && categories.some(row=>row.id!==id && row.name===name)) {
    $('category-feedback').textContent='这个分类名称已存在。'; return false;
  }
  const previous=categories.find(row=>row.id===id);
  const next=mergeCategories(categories,[{id,name,changed:Math.max(Date.now(),(previous?.changed||0)+1)}]);
  try { await write('categories',next); }
  catch { $('category-feedback').textContent='分类保存失败，请重试。'; return false; }
  categories=next;
  paintCategory();
  paintHistory();
  scheduleSync();
  return true;
}
function paintCategoryDialog() {
  const list=$('category-list');
  list.replaceChildren();
  for(const row of categories.filter(category=>category.name)) {
    const line=make('div'); line.className='row wrap category-row';
    const input=make('input');
    input.value=row.name; input.maxLength=36;
    input.setAttribute('aria-label','分类名称 '+row.name);
    const rename=button('保存名称',async()=>{
      if(!input.value.trim()) { $('category-feedback').textContent='请输入分类名称。'; return; }
      if(await saveCategory(row.id,input.value.trim())) paintCategoryDialog();
    });
    const remove=button('删除',async()=>{
      if(remove.dataset.confirm!=='yes') { remove.dataset.confirm='yes'; remove.textContent='确认删除分类'; $('category-feedback').textContent='稿件会保留并归入未分类。'; return; }
      if(await saveCategory(row.id,'')) paintCategoryDialog();
    });
    for(const action of [rename,remove]) action.type='button';
    line.append(input,rename,remove); list.append(line);
  }
}
$('project-category').onchange=()=>{
  project.categoryId=$('project-category').value;
  project.categoryManual=true;
  project.categoryEditedAt=Date.now();
  paintCategory();
  queueSave();
};
$('history-category').onchange=()=>{historyPage=0;paintHistory();revealHistoryResults();};
$('manage-categories').onclick=()=>{
  $('history-dialog').close();
  $('category-feedback').textContent='';
  paintCategoryDialog();
  $('category-dialog').showModal();
};
$('category-add').onclick=async()=>{
  const input=$('category-new');
  if(!input.value.trim()) { $('category-feedback').textContent='请输入分类名称。'; return; }
  if(await saveCategory(crypto.randomUUID(),input.value.trim())) { input.value='';paintCategoryDialog(); }
};
function revealHistoryResults(focus=false) {
  const results=$('history-count');
  if(focus) results.focus({preventScroll:true});
  const {top,bottom}=results.getBoundingClientRect();
  const navTop=document.querySelector('.workspace-nav').getBoundingClientRect().top;
  if(focus || top<16 || bottom>(navTop||window.innerHeight)-35) results.scrollIntoView({block:'start'});
}
function showHistoryActions(entry) {
  const actions=$('history-item-actions');
  const dialog=$('history-item-dialog');
  const add=(label,state)=>{
    const action=button(label,()=>{
      dialog.close();
      void changeDisposition(entry,state);
    });
    action.type='button';
    actions.append(action);
  };
  actions.replaceChildren();
  $('history-item-title').textContent=entry.title;
  if(historyFilter==='active') add('归档','archived');
  if(historyFilter==='archived') add('恢复到全部稿件','active');
  add('移到最近删除','trash');
  dialog.showModal();
}
function paintHistory() {
  const filter=$('history-category');
  const previous=filter.options.length?filter.value:'all';
  fillCategories(filter,previous&&!categoryName(previous)?'all':previous,true);
  const search=$('history-search').value.trim().toLocaleLowerCase();
  const matches=historyItems.filter(entry=>(entry.disposition||'active')===historyFilter
    && (filter.value==='all' || (categoryName(entry.categoryId)?entry.categoryId:'')===filter.value)
    && (!search || (entry.title+' '+entry.excerpt).toLocaleLowerCase().includes(search)));
  const pages=Math.ceil(matches.length/historyPageSize);
  historyPage=Math.min(historyPage,Math.max(0,pages-1));
  const list=$('history-list');
  list.replaceChildren();
  $('history-count').textContent=matches.length+' 篇稿件';
  const recent=historyFilter==='active' && !search && filter.value==='all'
    ? matches.filter(entry=>entry.practicedAt).reduce((latest,entry)=>!latest||entry.practicedAt>latest.practicedAt?entry:latest,null)
    : null;
  const continueRow=$('history-continue');
  continueRow.replaceChildren();
  if(recent) {
    const area=make('div'); area.className='history-resume';
    const title=make('strong',recent.title); title.dir='auto';
    const next=make('div'); next.className='row wrap';
    next.append(make('small',recent.lastSegment?'上次练到第 '+recent.lastSegment+' 段 · 共 '+recent.count+' 段':'上次练习'),button('继续练习',()=>void switchProject(recent.id,true)));
    area.append(make('small','上次练习'),title,next);
    continueRow.append(area);
  }
  if(!matches.length) {
    const empty={active:'你的第一篇稿件会在保存后出现在这里。',archived:'还没有归档稿件。',trash:'最近删除为空。'};
    list.append(make('p',search || filter.value!=='all'?'没有找到匹配的稿件。':empty[historyFilter]));
  }
  for(const entry of matches.slice(historyPage*historyPageSize,(historyPage+1)*historyPageSize)) {
    const card=make('article');
    const title=make('h3',entry.title);
    title.className='history-link';
    title.dir='auto';
    const category=categoryName(entry.categoryId)||'未分类';
    const updated=new Date(entry.updatedAt);
    const date=updated.toLocaleDateString('zh-CN',updated.getFullYear()===new Date().getFullYear()
      ? {month:'long',day:'numeric'}:{dateStyle:'medium'});
    const summary=make('small',category+' · '+(entry.full?'含整段音频':entry.count?entry.count+' 段':'草稿')
      +' · '+(entry.id===project.id?'当前稿件':date));
    if(entry.lastSegment) summary.textContent+=' · 上次第 '+entry.lastSegment+' 段';
    const header=make('div'); header.className='history-entry-heading';
    header.append(title);
    const actions=make('div'); actions.className='history-actions';
    if(historyFilter==='trash') actions.append(button('恢复',()=>void changeDisposition(entry,'active')));
    else {
      const more=button('更多',()=>showHistoryActions(entry));
      more.className='icon-button history-more';
      more.setAttribute('aria-label','稿件操作：'+entry.title);
      more.setAttribute('aria-haspopup','dialog');
      more.replaceChildren($('history-settings').firstElementChild.cloneNode(true));
      header.append(more);
      const edit=button('编辑稿件',()=>void switchProject(entry.id,false,'edit'));
      const practice=button('练习',()=>void switchProject(entry.id));
      practice.className='history-practice';
      practice.setAttribute('aria-label','练习：'+entry.title);
      edit.setAttribute('aria-label','编辑稿件：'+entry.title);
      practice.hidden=true;
      actions.append(practice,edit);
      if(!historyAudio.has(entry.id)) historyAudio.set(entry.id,hasPracticeAudio(entry.id,auth.authenticated && navigator.onLine));
      void historyAudio.get(entry.id).then(available=>{
        practice.hidden=!available;
        edit.textContent=available?'编辑':'编辑草稿';
      }).catch(()=>{});
    }
    card.append(header,summary,actions);
    list.append(card);
  }
  $('history-pagination').hidden=pages<2;
  $('history-page').textContent=(historyPage+1)+' / '+pages;
  $('history-prev').disabled=historyPage===0;
  $('history-next').disabled=historyPage+1>=pages;
}
async function changeDisposition(entry,disposition) {
  if(!ready || busy || importing || dialogBusy) return;
  if(disposition==='trash' && !await confirmAction('删除稿件','「'+entry.title+'」会移到最近删除，可以恢复。','移到最近删除')) return;
  if(busy || importing || syncing) {
    $('history-feedback').textContent='同步或保存完成后，可再次操作。';
    return;
  }
  importing=true;
  paintCounts();
  try {
    const active=entry.id===project.id;
    const current=active?project:await readProject(entry.id);
    if(!current) throw Error('稿件已不可用。');
    const changed={...current,updatedAt:Date.now()};
    if(disposition==='active') delete changed.disposition;
    else changed.disposition=disposition;
    const replacement=active && disposition!=='active'?initial():null;
    if(replacement) clearTimeout(saveTimer);
    await mergeProject(changed,null,active && !replacement,replacement);
    if(active) {
      if(replacement) player.stop();
      project=replacement||changed;
      hydrate();
    }
    const message={active:'已恢复到全部稿件。',archived:'已归档。',trash:'已移到最近删除。'};
    $('history-feedback').textContent=message[disposition];
    await loadHistory();
    scheduleSync();
  } catch { storageError(); }
  finally { importing=false; render(); }
}
async function loadHistory() {
  const token=++historyLoad;
  if(saveTimer) await save();
  try {
    const entries=await listProjects();
    if(token!==historyLoad) return;
    historyAudio.clear();
    historyItems=entries.sort((a,b)=>b.updatedAt-a.updatedAt);
    paintHistory();
  } catch { storageError(); }
}
function scheduleSync(delay=1200) {
  if(!syncEnabled || !auth.authenticated || !navigator.onLine) return;
  if(syncing) { syncAgain=true; return; }
  clearTimeout(syncTimer);
  syncTimer=setTimeout(()=>void synchronize(),delay);
}
async function readAudio(key) {
  const record=await read('audio:'+key);
  if(record || !auth.authenticated || !project.cloudAudioKeys?.includes(key)) return record;
  const downloaded=await downloadAudio(key);
  if(downloaded) await write('audio:'+key,downloaded);
  return downloaded;
}
async function synchronize() {
  if(!ready || syncing || !syncEnabled || !auth.authenticated || busy || importing || dialogBusy || !navigator.onLine) return;
  clearTimeout(syncTimer);
  syncing=true;
  $('sync-now').disabled=true;
  $('sync-state').textContent='正在同步稿件和音频…';
  try {
    await commit(project);
    const remoteCategories=await syncCategories(categories);
    const merged=mergeCategories(categories,remoteCategories);
    if(JSON.stringify(merged)!==JSON.stringify(categories)) { await write('categories',merged); categories=merged; paintCategory(); }
    const complete=await syncLibrary(id=>id===project.id?project:null, async (body,expected,conflict)=>{
      const {project:payload,audioKeys}=body;
      if(!uuid.test(payload?.id) || !Array.isArray(audioKeys) || !audioKeys.every(key=>hash.test(key)||local.test(key))) throw Error('云端稿件格式不兼容。');
      const {next}=parseBackup({version:1,project:payload,audio:[]},true);
      next.id=payload.id;
      next.updatedAt=Number.isFinite(payload.updatedAt)?payload.updatedAt:Date.now();
      next.cloudAudioKeys=audioKeys;
      for(let i=0;i<next.segments.length;i++) if(hash.test(payload.segments[i]?.key||'')) next.segments[i].key=payload.segments[i].key;
      const active=next.id===project.id;
      if(active && (busy || importing || dialogBusy || recording)) return;
      const previous=active?project:await readProject(next.id);
      if(projectSignature(previous)!==expected || (!active && project.id===next.id)) return;
      const replaced=active && next.disposition==='trash';
      const affectsPlayback=active && (replaced || ['segments','full','practice','settings','lastSegment'].some(key=>JSON.stringify(next[key])!==JSON.stringify(previous[key])));
      if(affectsPlayback && ['playing','gap'].includes(player.state)) return;
      const copy=conflict?{...structuredClone(previous),id:crypto.randomUUID(),title:(previous.title || previous.applied || previous.draft || '稿件').trim().slice(0,88)+'（本机副本）',updatedAt:Date.now()}:null;
      if(active) { importing=true; clearTimeout(saveTimer); saveTimer=null; paintCounts(); }
      try {
        const replacement=replaced?initial():null;
        await mergeProject(next,copy,active && !replacement,replacement);
        if(active) {
          if(affectsPlayback && player.state!=='idle') player.stop('稿件已同步，可继续练习。');
          project=replacement||next;
          if(affectsPlayback || player.state==='idle') { await loadAudio(); hydrate(); }
          else { paintCategory(); paintCaption(); }
        }
        return next;
      } finally { if(active) { importing=false; paintCounts(); } }
    });
    $('sync-state').textContent=complete?'已同步 · '+new Date().toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'}):'有另一台设备的更新，稍后会继续同步。';
  } catch(error) {
    $('sync-state').textContent='同步未完成，稍后会重试。'+(error.status===507?error.message:'');
    if(error.status===401 || error.status===403) void refreshAuth();
  } finally {
    if(document.body.dataset.view==='history') {
      try {
        historyItems=(await listProjects()).sort((a,b)=>b.updatedAt-a.updatedAt);
        historyAudio.clear();
        paintHistory();
      } catch { storageError(); }
    }
    syncing=false;
    $('sync-now').disabled=false;
    if(syncAgain) { syncAgain=false; scheduleSync(250); }
  }
}
$('sync-now').onclick=async()=>{
  if(!auth.authenticated) {
    if(!auth.configured) { $('sync-state').textContent='暂时无法连接登录服务。'; return; }
    $('login').showModal();
    return;
  }
  if(!syncEnabled) {
    if(!await confirmAction('开启云同步','稿件、练习进度和音频会上传到你的私人跟读空间。用同一个登录口令，在另一台设备也开启同步。','开启同步')) return;
    try { await write('enabled-sync',true); }
    catch { storageError(); return; }
    syncEnabled=true;
    $('sync-now').textContent='立即同步';
  }
  await synchronize();
};
setInterval(()=>{if(!document.hidden) void synchronize();},15000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden) scheduleSync(0);});
window.addEventListener('focus',()=>scheduleSync(0));
async function loadAudio() {
  if(project.full && !cache.has(project.full.key)) {
    try {
      const record=await readAudio(project.full.key);
      if(record) cache.set(project.full.key,record);
    } catch { storageError(); }
  }
  await resolveAll();
}
async function switchProject(id,resume=false,view=id?'practice':'edit') {
  if(!ready || busy || importing || dialogBusy) return;
  if(id===project.id) { showView(view,true); if(resume) playFromLast(); return; }
  importing=true;
  paintCounts();
  try {
    const next=id?await readProject(id):initial();
    if(!next) throw Error('找不到这篇稿件。');
    clearTimeout(saveTimer);
    await commit(project);
    next.updatedAt=Date.now();
    await commit(next,[],true);
    clearTake();
    player.stop();
    project=next;
    showAllSegments=false;
    $('draft-panel').open=!next.draft.trim() || next.draft!==next.applied;
    announce('');
    $('storage').textContent='';
    await loadAudio();
    hydrate();
    scheduleSync();
    showView(view,true);
    if(resume) playFromLast();
    if(!id) $('draft').focus();
  } catch { storageError(); }
  finally { importing=false; render(); }
}
$('new-project').onclick=()=>void switchProject();
$('go-edit').onclick=()=>showView('edit',true);
$('history-search').oninput=()=>{historyPage=0;paintHistory();revealHistoryResults();};
for(const selector of document.querySelectorAll('[data-history-filter]')) selector.onclick=()=>{
  historyFilter=selector.dataset.historyFilter;
  historyPage=0;
  for(const button of document.querySelectorAll('[data-history-filter]')) button.setAttribute('aria-pressed',String(button===selector));
  $('history-feedback').textContent='';
  paintHistory();
  revealHistoryResults();
};
$('history-prev').onclick=()=>{historyPage--;paintHistory();revealHistoryResults(true);};
$('history-next').onclick=()=>{historyPage++;paintHistory();revealHistoryResults(true);};
$('history-settings').onclick=()=>$('history-dialog').showModal();
$('editor-settings').onclick=()=>$('editor-dialog').showModal();
$('voice-settings').onclick=()=>$('voice-dialog').showModal();
for(const link of document.querySelectorAll('[data-view-target]')) link.onclick=()=>{
  if(ready && !busy && !importing && !dialogBusy) {
    if(link.dataset.viewTarget!=='practice') player.pause();
    showView(link.dataset.viewTarget,true);
    scheduleSync();
  }
};

async function request(path,body={}) {
  const response=await fetch('/api/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),cache:'no-store'});
  if (response.ok && response.headers.get('Content-Type')?.startsWith('audio/mpeg')) {
    return {blob:await response.blob(), extension:'mp3',usage:response.headers.get('X-Usage-Characters')||'',timings:validTimings(JSON.parse(response.headers.get('X-Word-Timings')||'null'))};
  }
  const result=await response.json();
  if(!response.ok) {
    const error=Error(result.error||'服务暂不可用。');
    error.code=result.code || 'rejected';
    error.status=response.status;
    throw error;
  }
  return result;
}
async function refreshAuth() {
  const previousProvider=activeProvider();
  try { auth=await request('session'); }
  catch { auth={unreachable:true,provider:previousProvider}; }
  $('auth-note').textContent = auth.unreachable ? '暂时无法连接生成服务，已有音频仍可练习。' : !auth.configured ? '生成服务尚未启用，可直接导入音频。' : !auth.synthesis ? '尚未配置语音服务密钥。' : auth.authenticated ? '已登录 · '+providerName() : '生成前需要登录。';
  $('signin').hidden=Boolean(auth.authenticated);
  $('signin').disabled=!auth.configured;
  $('signout').hidden=!auth.authenticated;
  $('diagnose').hidden=!auth.authenticated || !auth.synthesis;
  if(previousProvider!==activeProvider() && !busy) {
    await resolveAll();
    render();
  }
  if(!auth.authenticated) $('diagnosis').textContent='';
  if(auth.authenticated) {
    scheduleSync();
    if(ready && syncEnabled && document.body.dataset.view==='practice' && project.cloudAudioKeys?.some(key=>!cache.has(key))) {
      await loadAudio();
      if(document.body.dataset.view==='practice') render();
    }
  }
}
window.addEventListener('online',()=>void refreshAuth());

function hydrate() {
  $('draft').value=project.draft;
  $('project-title').value=project.title;
  $('edit-title').textContent=project.title || '未命名稿件';
  $('draft-save-state').textContent=project.draft.trim()?'原稿已保存':'';
  paintCategory();
  $('speed').value=project.settings.speed;
  $('emotion').value=project.settings.emotion;
  controls.forEach(id=>{$(id).value=project.practice[id];});
  $('point-a').value=project.full?.a||0;
  $('point-b').value=project.full?.b||0;
  $('toggle-ab').setAttribute('aria-pressed','false');
  $('toggle-ab').textContent='启用 A–B 循环';
  paintSettings();
  render();
  paintCaption();
}
async function resolve(segment) {
  const active=project, text=segment.text, settings=active.settings, provider=activeProvider();
  const valid=text.trim() && text.length<=MAX && settingsValid(settings);
  const order=[provider,...Object.keys(providers).filter(p=>p!==provider)];
  const keys=valid ? await Promise.all(order.map(p=>fingerprint(text,settings,p))) : [];
  const timedProviders=order.filter(name=>name!=='cosyvoice');
  const timedKeys=valid ? await Promise.all(timedProviders.map(name=>fingerprint(text,settings,name,true))) : [];
  const wordKey=timedKeys[timedProviders.indexOf(provider)]||null;
  const savedKey=[...keys,...timedKeys].includes(segment.key)?segment.key:null;
  for(const k of [...keys,...timedKeys,segment.imported?.key]) {
    if(!k || cache.has(k)) continue;
    try { const record=await readAudio(k); if(record) cache.set(k,record); }
    catch { storageError(); }
  }
  if(project!==active || segment.text!==text || active.settings!==settings || provider!==activeProvider()) return;
  const hasResult=k=>cache.has(k)||active.pending[k];
  wordKeys.set(segment,wordKey);
  segment.key=timedKeys.find(key=>cache.get(key)?.timings?.length)
    || (savedKey && hasResult(savedKey) ? savedKey : keys.find(hasResult)) || keys[0] || null;
}
async function resolveAll() { await Promise.all(project.segments.map(resolve)); }
function paintCounts() {
  const changed=project.draft!==project.applied;
  const applying=changed && Boolean(project.draft.trim());
  const eligible=project.segments.filter(s=>s.key && !localRecord(s) && !project.pending[s.key]);
  const unique=[...new Map(eligible.map(s=>[s.key,s])).values()];
  const chars=unique.reduce((n,s)=>n+charCount(s.text),0);
  const audioReady=project.segments.filter(localRecord).length;
  const canPractice=audioReady>0 || Boolean(cache.get(project.full?.key));
  const pending=project.segments.some(s=>project.pending[s.key] || project.pending[wordKeys.get(s)]);
  const blocked=!ready || busy || importing;
  segmentList.classList.toggle('raw-pending',changed);
  $('draft-excerpt').textContent=project.draft;
  $('draft-preview').hidden=!project.draft.trim() || $('draft-panel').open;
  $('draft-state').textContent=changed?'原稿待应用':project.applied?'已应用到练习段落':'';
  $('restore-applied-draft').hidden=!changed || Boolean(project.draft.trim()) || !project.applied;
  $('restore-applied-draft').disabled=blocked;
  $('editor-status').textContent=busy?'正在处理音频':applying?'原稿待应用':project.segments.length
    ? audioReady+' / '+project.segments.length+' 段音频已就绪':canPractice?'整段音频已就绪':'准备练习稿件';
  $('estimate').textContent=busy?'':applying?'分段后可导入或生成音频':!changed && unique.length
    ? unique.length+' 个待生成段 · '+chars+' 字符 · 约 '+fee(chars)
    : pending?'有待取回的音频，请查看对应段落':changed?'原稿为空，可还原已应用的原稿':'';
  $('generate').hidden=busy || changed || !unique.length;
  $('generate').disabled=blocked || changed || !unique.length;
  $('split').hidden=busy || !applying;
  $('split').disabled=blocked;
  $('begin-practice').hidden=busy || applying || (!changed && unique.length>0) || !canPractice;
  $('begin-practice').disabled=blocked;
  $('editor-import').hidden=busy || applying || (!changed && unique.length>0) || canPractice;
  $('editor-import').disabled=blocked;
  $('add').disabled=!ready || busy || importing || project.segments.length>=250;
  $('draft').disabled=!ready || busy || importing;
  $('project-category').disabled=!ready || busy || importing;
  paintChineseEditor(blocked);
  ['speed','emotion','import-full','restore','export','choose-import','voice-settings'].forEach(id=>{$(id).disabled=blocked;});
  $('cancel').hidden=!busy;
  $('cancel').disabled=stopping;
  $('new-project').disabled=!ready || busy || importing;
  $('project-title').disabled=!ready || busy || importing;
  $('edit-title').disabled=blocked;
  for(const link of document.querySelectorAll('[data-view-target]')) link.disabled=!ready || busy || importing;
}
function paintPracticeControls() {
  const playable=Boolean(cache.get(project.full?.key)) || project.segments.some(localRecord);
  $('player-panel').hidden=!playable;
  $('prepare-audio').hidden=playable;
}
function paintSegmentPreview() {
  const remaining=project.segments.length-previewSegmentCount;
  segmentList.classList.toggle('expanded',showAllSegments);
  $('show-segments').hidden=remaining<=0;
  $('show-segments').textContent=showAllSegments?'收起其余段落':'查看其余 '+remaining+' 段';
  $('show-segments').setAttribute('aria-expanded',String(showAllSegments));
}
function render() {
  const openSegments=new Set(Array.from(segmentList.querySelectorAll('article:has(details[open])'),card=>card.dataset.id));
  segmentList.replaceChildren();
  if(!project.segments.length) {
    const empty=make('p','应用原稿后，可在这里调整段落或逐段导入音频。');
    empty.className='edit-only';
    const practiceEmpty=make('p',project.full?'可播放已导入的整段音频。':'先去「编辑稿件」准备英文稿和音频。');
    practiceEmpty.className='practice-only';
    segmentList.append(empty,practiceEmpty);
  }
  project.segments.forEach((s,i)=>{
    const card=make('article');
    card.dataset.id=s.id;
    card.classList.toggle('extra-segment',i>=previewSegmentCount);
    const top=make('div');
    top.className='row';
    const state=make('small'), badge=make('small');
    state.className='practice-only';
    badge.className='edit-only segment-state';
    top.append(make('strong','第 '+(i+1)+' 段'),state,badge);
    const input=make('textarea');
    input.className='edit-only';
    input.rows=3;
    input.lang='en';
    input.maxLength=100000;
    input.value=s.text;
    input.setAttribute('aria-label','第 '+(i+1)+' 段英文');
    input.disabled=busy || importing;
    const actions=make('div');
    actions.className='row wrap segment-actions';
    const play=button('播放本段',()=>startSegment(s));
    play.className='practice-only';
    const gen=button('生成本段',()=>generate([s]));
    const get=button('取回结果',()=>generate([s],true));
    const upgrade=button('生成逐词版',()=>generate([s],Boolean(project.pending[wordKeys.get(s)]),true));
    const timingNote=make('small');
    timingNote.className='practice-only';
    const download=button('下载音频',()=>downloadBlob(localRecord(s).blob,'段落-'+(i+1)+'.'+localRecord(s).extension));
    const edit=make('details');
    edit.className='edit-only segment-edit';
    edit.open=openSegments.has(s.id) || !s.text.trim();
    for(const control of [gen,get,download,upgrade]) control.className='edit-only';
    gen.classList.add('segment-generate');
    upgrade.classList.add('segment-upgrade');
    const reading=make('div',s.text);
    reading.className='practice-only segment-reading';
    reading.lang='en';
    const renderWords=()=>{
      reading.replaceChildren();
      const cues=wholeWordTimings(s.text,localRecord(s)?.timings);
      const lines=[...sentences(s.text)];
      const saved=project.chinese?.[s.id];
      const entry=saved?.source===s.text?saved:null;
      const groups=readingGroups(lines,entry);
      let cue=0;
      let groupIndex=0, group;
      for(const [lineIndex,{segment,index}] of lines.entries()) {
        const range=groups[groupIndex];
        if(lineIndex===range.start) {
          group=make('span');
          group.className='reading-group';
          reading.append(group);
        }
        const line=make('span');
        line.className='reading-sentence';
        const limit=index+segment.length;
        let cursor=index;
        while(cue<cues.length && cues[cue][0]<limit) {
          const [start,end,from]=cues[cue++];
          line.append(s.text.slice(cursor,start));
          const word=button(s.text.slice(start,end),()=>{
            const segment=item(s);
            if(!segment?.blob) return;
            exitCompare();
            player.seekTo(segment,from/1000);
          });
          word.type='button';
          word.className='timed-word';
          const tail=s.text.slice(end,Math.min(cues[cue]?.[0]??limit,limit)).match(/^\p{P}+/u)?.[0]||'';
          if(tail) {
            const token=make('span');
            token.className='reading-word';
            token.append(word,tail);
            line.append(token);
          } else line.append(word);
          cursor=end+tail.length;
        }
        line.append(s.text.slice(cursor,limit));
        group.append(line);
        if(lineIndex+1===range.end) {
          if(s.text.trim()) {
            const fullText=lines.slice(range.start,range.end).map(row=>row.segment).join('').trim();
            const analysis=button('',()=>{
              player.pause();
              showReadingNotes(fullText,range.zh,range.contextZh,request,()=>{
                if(!$('login').open) $('login').showModal();
              });
            });
            analysis.type='button';
            analysis.lang='zh-CN';
            analysis.className='sentence-analysis';
            analysis.title='解析';
            analysis.setAttribute('aria-label','解析');
            analysis.setAttribute('aria-haspopup','dialog');
            analysis.innerHTML='<svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 4h12v9H9l-4 3v-3H4zM7 7h6m-6 3h5"/></svg>';
            group.append(analysis);
          }
          groupIndex++;
        }
      }
    };
    renderWords();
    const excerpt=make('span',s.text||'编辑空白段落');
    excerpt.className='segment-excerpt';
    excerpt.lang='en';
    const summary=make('summary');
    summary.append(excerpt);
    edit.append(summary,input);
    const adjustment=make('div');
    adjustment.className='row wrap';
    adjustment.append(
      button('导入本段音频',()=>pick(s.id),busy||importing||!s.text.trim()),
      gen,download,
      button('按光标拆分',()=>splitAt(s,input),busy||importing||project.segments.length>=250),
      button('与下一段合并',()=>merge(s,i),busy||importing||i===project.segments.length-1),
      button('删除该段',async()=>{
        if(await confirmAction('删除段落','该段将从当前练习移除，原稿保留。','删除')) {
          player.stop(); project.segments.splice(i,1); save(); render();
        }
      },busy||importing)
    );
    edit.append(adjustment);
    const update=()=>{
      const record=localRecord(s), pending=project.pending[s.key];
      state.textContent=record ? (record.usage ? '音频可用 · 实计 '+record.usage+' 字符' : '音频可用') :
        s.text.length>MAX ? '超过 '+MAX+' 字符，请拆分' :
        pending ? '待确认 · 可取回结果' :
        errors.has(s.key) ? errors.get(s.key) :
        project.generated[s.id] || s.imported ? '文字或设置已更改 · 需匹配新音频' : '待添加音频';
      badge.dataset.status=record?'ready':pending?'pending':'missing';
      badge.textContent=record?'音频已就绪':pending?'待取回':errors.has(s.key)?'生成失败':s.text.length>MAX?'需拆分':'缺音频';
      badge.title=state.textContent;
      const wordKey=wordKeys.get(s);
      const upgraded=wordKey && cache.get(wordKey);
      const awaiting=wordKey && project.pending[wordKey];
      const missingTiming=Boolean(record && !record.timings?.length);
      timingNote.hidden=!missingTiming;
      timingNote.textContent=missingTiming?(s.imported?.text===s.text?'导入音频没有逐词时间戳。':'这段音频没有逐词时间戳，可到编辑稿件生成逐词版。'):'';
      const eligible=(!s.imported || s.imported.text!==s.text) && !upgraded && missingTiming;
      upgrade.hidden=!wordKey || !(awaiting || eligible);
      upgrade.disabled=busy || importing;
      upgrade.textContent=awaiting?'取回逐词版':'生成逐词版';
      upgrade.classList.toggle('segment-retrieve',Boolean(awaiting));
      if(missingTiming && upgraded) state.textContent='语音服务未返回逐词时间戳，已保留原音频。';
      play.disabled=!record;
      download.hidden=!record;
      get.hidden=!pending || Boolean(record);
      get.disabled=busy||importing;
      gen.hidden=Boolean(record)||Boolean(pending);
      gen.disabled=busy||importing||!s.key;
    };
    input.addEventListener('input',async()=>{
      if(player.item?.id===s.id) player.stop('段落已编辑');
      s.text=input.value;
      excerpt.textContent=s.text||'编辑空白段落';
      assignCategory();
      reading.textContent=s.text;
      s.key=null;
      adjustment.firstChild.disabled=!s.text.trim();
      update();
      paintCounts();
      queueSave();
      await resolve(s);
      renderWords();
      update();
      paintCounts();
    });
    actions.append(play,get,upgrade);
    card.append(top,reading,timingNote,edit,actions);
    segmentList.append(card);
    update();
  });
  $('full-name').textContent=project.full?.name||'';
  $('play-full').hidden=!project.full;
  $('download-full').hidden=!cache.has(project.full?.key);
  $('ab').hidden=!project.full;
  $('whole-transcript-text').textContent=project.applied || project.draft;
  $('whole-transcript').hidden=!project.full || !($('whole-transcript-text').textContent.trim());
  $('whole-audio').classList.toggle('empty-audio',!project.full);
  paintSegmentPreview();
  paintPracticeControls();
  paintCounts();
  paintPlayer(player);
}
async function replaceSegments(list) {
  const active=project;
  player.stop('练习段落已更新');
  project.segments=list;
  render();
  await resolveAll();
  if(project!==active) return;
  save(); render();
}
function splitAt(s,input) {
  const pos=input.selectionStart;
  const before=s.text.slice(0,pos).trim(), after=s.text.slice(pos).trim();
  if(!before||!after) return announce('请先将光标放在要拆分的句子之间，再点「按光标拆分」。');
  const list=project.segments.slice(), i=list.indexOf(s);
  list.splice(i,1,{...s,text:before,key:null},seg(after));
  void replaceSegments(list);
}
function merge(s,i) {
  const list=project.segments.slice();
  list.splice(i,2,{...s,text:s.text+'\n\n'+list[i+1].text,key:null});
  void replaceSegments(list);
}
const chineseEditor=$('chinese-draft');
let chineseOwner, chineseDirty=false, chinesePreview;
let chineseAttempt=0, chineseAligning=false;

function clearChinesePreview() {
  chineseAttempt++;
  chineseAligning=false;
  chinesePreview=undefined;
  $('chinese-pairs').hidden=true;
  $('apply-chinese').hidden=true;
  $('pair-chinese-by-paragraph').hidden=true;
  $('preview-chinese').disabled=!ready || busy || importing;
  $('chinese-status').textContent='';
}

function paintChineseEditor(blocked) {
  if(chineseOwner!==project.id) {
    chineseOwner=project.id;
    chineseDirty=false;
    $('chinese-panel').open=false;
    clearChinesePreview();
  }
  if(!chineseDirty) chineseEditor.value=project.segments.map(segment=>suppliedChinese(project,segment)).filter(Boolean).join('\n\n');
  chineseEditor.disabled=blocked;
  $('preview-chinese').disabled=blocked || chineseAligning;
  $('pair-chinese-by-paragraph').disabled=blocked;
  $('apply-chinese').disabled=blocked;
}

function chineseTarget() {
  const applyDraft=Boolean(project.draft.trim()) && (project.draft!==project.applied || !project.segments.length);
  const texts=applyDraft?splitDraft(project.draft):project.segments.map(segment=>segment.text);
  return {applyDraft,texts};
}

async function previewChinese(byParagraph=false) {
  const target=chineseTarget();
  const {texts}=target;
  const raw=chineseEditor.value;
  const paragraphs=splitParagraphs(raw);
  const status=$('chinese-status'), pairs=$('chinese-pairs'), confirm=$('apply-chinese');
  clearChinesePreview();
  const current=chineseAttempt, projectId=project.id;
  const previous=JSON.stringify(project.chinese??{});
  pairs.replaceChildren();
  if(!paragraphs.length) {
    if(Object.keys(project.chinese??{}).length) {
      status.textContent='确认后移除这篇稿件的中文对照。';
      confirm.textContent='移除中文对照';
      confirm.hidden=false;
      chinesePreview={projectId,target,groups:[],previous};
    } else status.textContent='请先粘贴中文对照。';
    return;
  }
  if(!texts.length || texts.length>250 || texts.some(text=>!text.trim())) {
    status.textContent='请先准备 1 至 250 个非空英文练习段。';
    return;
  }
  const english=texts.map(text=>[...sentences(text)].map(row=>row.segment));
  let groups;
  const canPairByParagraph=texts.length===paragraphs.length;
  if(byParagraph || (texts.length===1 && english[0].length===1)) {
    groups=english.map((part,index)=>[{
      start:0,end:part.length,en:texts[index],zh:byParagraph?paragraphs[index]:raw.trim(),review:byParagraph
    }]);
  } else {
    const chinese=chineseSentences(raw);
    chineseAligning=true;
    $('preview-chinese').disabled=true;
    status.textContent='正在对齐中英文，页面会先给你检查。';
    try {
      const {plan}=await request('sync/align-reading',{english,chinese});
      groups=alignmentRows(english,chinese,plan);
    } catch(error) {
      if(current!==chineseAttempt) return;
      status.textContent=error.status===401?'登录后可以自动对齐。登录完成后，再点一次预览。':
        error.status?error.message:'暂时无法自动对齐，可重试。';
      $('pair-chinese-by-paragraph').hidden=!canPairByParagraph;
      if(error.status===401 && !$('login').open) $('login').showModal();
      return;
    } finally {
      if(current===chineseAttempt) {
        chineseAligning=false;
        $('preview-chinese').disabled=!ready || busy || importing;
      }
    }
  }
  if(current!==chineseAttempt || project.id!==projectId) return;
  const rows=groups.flat();
  for(const group of rows) {
    const row=make('li');
    const englishText=make('p',group.en);
    englishText.lang='en';
    const chineseText=make('p',group.zh||'暂无中文对照');
    if(group.review) row.append(make('small','请核对这一组'));
    row.append(englishText,chineseText);
    pairs.append(row);
  }
  const reviewCount=rows.filter(group=>group.review).length;
  status.textContent='共 '+rows.length+' 组。'+(reviewCount?'其中 '+reviewCount+' 组建议核对。':'请检查每组意思是否对应。')+
    (target.applyDraft?' 确认后也会应用英文分段。':'');
  pairs.hidden=false;
  status.scrollIntoView({block:'center'});
  confirm.textContent='确认中文对照';
  confirm.hidden=false;
  chinesePreview={projectId,target,groups,previous};
}
chineseEditor.oninput=()=>{
  chineseDirty=true;
  clearChinesePreview();
};
$('preview-chinese').onclick=()=>void previewChinese();
$('pair-chinese-by-paragraph').onclick=()=>void previewChinese(true);
$('apply-chinese').onclick=async()=>{
  if(!ready || busy || importing || !chinesePreview) return;
  const {projectId,target,groups,previous}=chinesePreview;
  clearChinesePreview();
  if(projectId!==project.id || previous!==JSON.stringify(project.chinese??{}) ||
    JSON.stringify(target)!==JSON.stringify(chineseTarget())) {
    $('chinese-status').textContent='稿件已更新，请重新预览配对。';
    return;
  }
  chineseDirty=false;
  if(!groups.length) {
    project.chinese={};
    await save();
    render();
    paintChineseEditor(!ready || busy || importing);
    $('chinese-status').textContent='已移除中文对照。';
    return;
  }
  const raw=project.draft;
  const segments=target.applyDraft?reuseSegments(target.texts):project.segments;
  project.chinese=Object.fromEntries(segments.map((segment,index)=>[segment.id,{
    source:segment.text,text:groups[index].map(group=>group.zh).filter(Boolean).join('\n'),
    groups:groups[index].map(({start,end,zh})=>({start,end,zh}))
  }]));
  if(target.applyDraft) {
    project.applied=raw;
    await replaceSegments(segments);
    $('draft-panel').open=false;
  } else {
    await save();
    render();
  }
  if(project.id===projectId) $('chinese-status').textContent='已应用 '+groups.flat().length+' 组中文对照。';
};

function reuseSegments(parts) {
  const existing=project.segments.slice();
  return parts.map(text=>{
    const index=existing.findIndex(segment=>segment.text===text);
    return index<0?seg(text):existing.splice(index,1)[0];
  });
}

$('draft').maxLength=100000;
$('draft').addEventListener('input',()=>{
  clearChinesePreview();
  project.draft=$('draft').value;
  $('draft-save-state').textContent='正在保存…';
  assignCategory(); paintCaption(); paintCounts(); queueSave();
});
$('restore-applied-draft').onclick=()=>{
  $('draft').value=project.applied;
  $('draft').dispatchEvent(new Event('input'));
  $('draft').focus();
};
const titleField=$('project-title'), titleButton=$('edit-title');
titleButton.onclick=()=>{
  titleButton.hidden=true;
  titleField.hidden=false;
  titleField.focus();
};
titleField.onblur=()=>{
  titleField.hidden=true;
  titleButton.hidden=false;
};
titleField.onkeydown=event=>{
  if(event.key==='Enter') { titleField.blur(); titleButton.focus(); }
};
titleField.oninput=()=>{
  project.title=titleField.value.trim();
  titleButton.textContent=project.title || '未命名稿件';
  assignCategory(); paintCaption(); queueSave();
};
$('show-segments').onclick=()=>{
  showAllSegments=!showAllSegments;
  paintSegmentPreview();
};
$('draft-panel').ontoggle=()=>paintCounts();
$('add').onclick=()=>{
  showAllSegments=true;
  project.segments.push(seg());
  save(); render();
  segmentList.lastElementChild.querySelector('textarea').focus();
};
$('split').onclick=async()=>{
  if(!project.draft.trim()) return announce('请先粘贴英文稿。');
  const raw=project.draft;
  const parts=splitDraft(raw);
  if(parts.length>250) return announce('当前项目最多支持 250 段，请分开练习。');
  if(project.segments.length && !await confirmAction('替换练习段落','重新按原稿分段会替换当前手动编辑。已缓存的相同文字和设置仍可复用。','重新分段')) return;
  project.applied=raw;
  await replaceSegments(reuseSegments(parts));
  $('draft-panel').open=false;
  announce('已分成 '+parts.length+' 段。');
};
for(const [value,label] of Object.entries(EMOTIONS)) {
  const option=make('option',label);
  option.value=value;
  $('emotion').append(option);
}
for(const id of ['speed','emotion']) $(id).addEventListener('change',async()=>{
  const settings={speed:$('speed').valueAsNumber, emotion:$('emotion').value};
  if(!settingsValid(settings)) {
    $('speed').value=project.settings.speed;
    announce('生成语速需在 0.5 到 2.0 之间。');
    return;
  }
  if(player.item && !player.item.full) player.stop('生成设置已更改');
  project.settings=settings;
  project.segments.forEach(s=>{s.key=null;});
  render();
  await resolveAll();
  save(); render();
});

function confirmAction(title,message,yes) {
  if(dialogBusy) return Promise.resolve(false);
  dialogBusy=true;
  $('confirm-title').textContent=title;
  $('confirm-message').textContent=message;
  $('confirm-yes').textContent=yes;
  const dialog=$('confirm');
  dialog.returnValue='';
  dialog.showModal();
  return new Promise(resolve=>dialog.addEventListener('close',()=>{
    dialogBusy=false;
    resolve(dialog.returnValue==='yes');
  },{once:true}));
}
async function generate(segments,recover=false,wordVersion=false) {
  if(!recover && project.draft!==project.applied) return announce('请先应用原稿，再生成音频。');
  if(auth.unreachable) {
    const active=project;
    await refreshAuth();
    if(project!==active || segments.some(segment=>!project.segments.includes(segment))) return;
    if(auth.unreachable) { announce('暂时无法连接生成服务，已有音频仍可练习。'); return; }
  }
  if(busy||importing||dialogBusy) return;
  if(!recover && project.draft!==project.applied) return announce('请先应用原稿，再生成音频。');
  if(!auth.authenticated) {
    if(!auth.configured) return announce('生成服务尚未配置，可导入音频继续练习。');
    $('login').showModal();
    return announce('登录后，请重新选择要生成的段落。');
  }
  if(!auth.synthesis && !recover) return announce('生成服务缺少 API 密钥。');
  const inputs=segments.map(segment=>({segment,text:segment.text,key:wordVersion?wordKeys.get(segment):segment.key}));
  const plan=[...new Map(inputs.filter(({key,segment})=>key && (wordVersion?!cache.has(key):!localRecord(segment)) && Boolean(project.pending[key])===recover).map(input=>[input.key,input])).values()];
  if(!plan.length) return;
  const chars=plan.reduce((n,s)=>n+charCount(s.text),0);
  const provider=activeProvider();
  const surcharge=provider!=='cosyvoice'?'若为该设计音色首次使用，MiniMax 可能另收 ¥9.90。':'';
  if(!recover && !await confirmAction(wordVersion?'确认生成逐词版':'确认生成音频',plan.length+' 个不同段落 · '+chars+' 字符\n'+providerName()+'合成预计 '+fee(chars)+'。'+surcharge,'生成音频')) return;
  busy=true; stopping=false; render();
  const failures=[];
  const missing=[];
  let completed=0;
  try {
    for(const s of plan) {
      if(stopping) break;
      const {key,text}=s;
      errors.delete(key);
      announce('正在'+(recover?'取回':'生成')+' '+(plan.indexOf(s)+1)+' / '+plan.length+'');
      if(!recover) {
        project.pending[key]=true;
        await save();
        if(stopping) { delete project.pending[key]; await save(); break; }
      }
      try {
        const record=await request(recover?'result':'generate',recover?{key}:{text,settings:project.settings,provider,wordVersion});
        try { await checkAudio(record.blob); }
        catch {
          const error=Error('服务器已有结果，但当前浏览器无法解码。可尝试在其他浏览器取回。');
          error.code='unknown';
          throw error;
        }
        cache.set(key,record);
        if(wordVersion && record.timings?.length) {
          if(player.item?.id===s.segment.id) player.stop();
          for(const match of project.segments) if(wordKeys.get(match)===key && (!match.imported || match.imported.text!==match.text)) match.key=key;
        }
        if(!record.timings?.length && provider!=='cosyvoice') failures.push('语音服务未返回逐词时间戳。');
        for(const match of project.segments.filter(p=>p.key===key)) project.generated[match.id]=true;
        delete project.pending[key];
        try { await commit(project,[[key,record]]); scheduleSync(); } catch { storageError(); }
        completed++;
      } catch(error) {
        if (error.code==='rejected' || error.code==='busy') delete project.pending[key];
        if (recover && error.code==='missing') missing.push(key);
        await save();
        failures.push(error.code?error.message:'连接中断。请先取回结果并核对语音服务用量。');
        errors.set(key,failures.at(-1));
        if (!error.code || error.code==='pending' || error.code==='unknown' || error.status===401 || error.status===429 || error.status===503) {
          if(error.status===401) await refreshAuth();
          break;
        }
      }
      render();
    }
  } finally {
    busy=false;
    render();
    announce((stopping?'已停止后续请求。':'')+'完成 '+completed+' / '+plan.length+' 段。'+(failures.length?' '+[...new Set(failures)].join(' '):''));
  }
  if(missing.length && await confirmAction('服务器没有近期结果','如果这段曾提交过，请先核对语音服务用量。解除标记后，下一次生成仍需确认费用。','已核对，解除标记')) {
    for(const key of missing) delete project.pending[key];
    await save(); render();
  }
}
$('generate').onclick=()=>generate(project.segments);
$('begin-practice').onclick=()=>showView('practice',true);
$('cancel').onclick=()=>{
  stopping=true;
  paintCounts();
  announce('停止后续请求；已经提交的请求可能仍会完成并计费。');
};
$('signin').onclick=()=>{$('editor-dialog').close();$('login').showModal();};
$('diagnose').onclick=async()=>{
  const button=$('diagnose'), status=$('diagnosis');
  button.disabled=true;
  status.textContent='正在查询可用音色…';
  try { status.textContent=(await request('diagnose')).message; }
  catch(error) {
    status.textContent=error.code?error.message:'未能连接到练习工具，请稍后再试。';
    if(error.status===401) await refreshAuth();
  } finally { button.disabled=false; }
};
$('login-close').onclick=()=>$('login').close();
$('login-form').onsubmit=async event=>{
  event.preventDefault();
  const submit=event.currentTarget.querySelector('button.primary');
  const field=$('password'), password=field.value;
  field.value='';
  submit.disabled=true;
  $('login-error').textContent='正在验证…';
  try { await request('login',{password}); $('login').close(); }
  catch(error) { $('login-error').textContent=error.message; }
  finally { submit.disabled=false; await refreshAuth(); }
};
$('login').addEventListener('close',()=>{$('password').value=''; $('login-error').textContent='';});
$('signout').onclick=async()=>{try {await request('logout'); await refreshAuth();}catch{announce('退出失败，请重试。');}};

function paintSettings() {
  $('dock-settings').textContent=Number(project.practice.rate).toFixed(1)+'× · 循环设置';
  $('gap-label').hidden=project.practice.mode!=='recall';
  $('seconds-label').hidden=project.practice.mode!=='recall'||project.practice.gap!=='custom';
}
for(const id of controls) $(id).onchange=()=>{
  const value=$(id).value;
  if(id==='seconds' && !(Number(value)>=1 && Number(value)<=300)) { $(id).value=project.practice[id]; return; }
  project.practice[id]=value;
  if(id==='rate') player.audio.playbackRate=Number(value);
  else if(player.item && !player.item.full) player.stop('练习设置已更改，请重新开始');
  paintSettings(); save();
};
function paintWord() {
  if(player.finishExcerpt()) return;
  const card=segmentCard(player.item?.id);
  const cues=player.item?.timings;
  const following=['playing','paused','gap','gap-paused'].includes(player.state) && cues?.length;
  const index=following ? activeWord(cues,player.audio.currentTime) : -1;
  const words=card?.querySelectorAll('.timed-word');
  const previous=following && card?.contains(markedWord) ? markedWord : null;
  const reviewing=compareOpen && !recording && compareSource!=='original';
  const word=reviewing ? null : index>=0 ? words?.[index] : previous;
  const sentence=reviewing
    ? segmentCard(take.source.item.id)?.querySelectorAll('.reading-sentence')[take.source.sentence]
    : word?.closest('.reading-sentence');
  const moved=word!==markedWord || sentence!==markedSentence;
  if(sentence!==markedSentence) {
    markedSentence?.classList.remove('current-sentence');
    sentence?.classList.add('current-sentence');
    markedSentence=sentence;
  }
  if(word!==markedWord) {
    markedWord?.classList.remove('current-word');
    markedWord?.removeAttribute('aria-current');
    word?.classList.add('current-word');
    word?.setAttribute('aria-current','true');
    markedWord=word;
  }
  if(moved && ['playing','paused'].includes(player.state) && word) revealReading(word);
  highlightFrame=player.state==='playing' && (cues?.length || player.excerptEnd!==null) ? requestAnimationFrame(paintWord) : 0;
}
function segmentCard(id) {
  return id ? Array.from(segmentList.children).find(node=>node.dataset.id===id) : null;
}
function revealReading(node) {
  if(!node || document.body.dataset.view!=='practice') return;
  const text=node.getBoundingClientRect();
  const bottom=$('player-panel').getBoundingClientRect().top-22;
  const top=18;
  if(text.top<top || text.bottom>bottom) {
    const position=text.top<top ? text.top-top-16 : text.bottom-bottom+16;
    window.scrollBy({top:position,behavior:'instant'});
  }
}
function paintPlayer(p) {
  if(highlightFrame) cancelAnimationFrame(highlightFrame);
  paintWord();
  if(p.state==='playing' && p.item && p.item!==playingItem) {
    playingItem=p.item;
    if(!p.item.full) project.lastSegment=p.item.id;
    project.lastPracticedAt=Date.now();
    queueSave();
    if(!p.item.full && document.body.dataset.view==='practice') {
      const current=p.item;
      requestAnimationFrame(()=>{
        if(player.item!==current) return;
        const card=segmentCard(current.id);
        if(!card) return;
        if(card.contains(markedWord)) return;
        const bounds=card.getBoundingClientRect(), dock=$('player-panel').getBoundingClientRect();
        if(bounds.top<0 || bounds.top>=dock.top) card.scrollIntoView({block:'center'});
      });
    }
  }
  if(!p.item) playingItem=null;
  if(p.state==='playing') {
    if(recording) cancelRecording();
    $('recorded-audio').pause();
  }
  const resume=project.segments.some(s=>s.id===project.lastSegment && localRecord(s));
  const playing=['playing','gap'].includes(p.state);
  $('play').setAttribute('aria-label',['paused','gap-paused'].includes(p.state)?'继续':playing?'暂停':resume?'继续上次':'开始跟读');
  $('play-icon').setAttribute('d',playing?'M9 5v14m6-14v14':'m8 5 12 7-12 7z');
  $('locate').hidden=!p.item || p.item.full;
  paintRecording();
  for(const card of segmentList.children) if(card.dataset.id) card.classList.toggle('active',p.item?.id===card.dataset.id);
  const enabled=Boolean(p.ab);
  $('toggle-ab').setAttribute('aria-pressed',String(enabled));
  $('toggle-ab').textContent=enabled?'停用 A–B 循环':'启用 A–B 循环';
}
function startSegment(s,sequence=false) {
  const current=item(s);
  if(!current?.blob) return announce('该段缺少匹配音频。');
  exitCompare();
  recordingStatus('');
  player.start(current,sequence);
}
function playFromLast() {
  const segment=project.segments.find(s=>s.id===project.lastSegment && localRecord(s)) || project.segments.find(localRecord);
  if(segment) startSegment(segment,true);
  else if(project.full) $('play-full').click();
  else announce('先添加段落或导入一段音频。');
}
$('play').onclick=()=>{
  if(['playing','gap'].includes(player.state)) player.pause();
  else if(['paused','gap-paused'].includes(player.state)) player.resume();
  else playFromLast();
};
const recordedAudio=$('recorded-audio');
let recording=null, take=null, compareOpen=false, compareSource=null;
function referenceClip() {
  if(player.item?.full) return {item:player.item,range:player.ab,label:player.ab?'A–B 片段':'整段音频'};
  const segment=project.segments.find(row=>row.id===(player.item?.id||project.lastSegment) && localRecord(row)) || project.segments.find(localRecord);
  const current=item(segment);
  if(current?.blob) {
    const range=sentenceAt(segment.text,current.timings,player.item?.id===current.id?player.audio.currentTime:0);
    const start=range && current.timings.find(cue=>cue[2]===Math.round(range[0]*1000))?.[0];
    const sentence=range ? Array.from(sentences(segment.text)).findIndex(({index,segment:text})=>start>=index && start<index+text.length) : -1;
    return {item:current,range,sentence,label:current.title+(sentence>=0?' · 第 '+(sentence+1)+' 句':'')};
  }
  if(project.full && cache.has(project.full.key)) return {
    item:{id:project.full.key,title:project.full.name,blob:cache.get(project.full.key).blob,full:true},range:null,label:'整段音频'
  };
  return null;
}
function clock(seconds) {
  const whole=Number.isFinite(seconds) ? Math.max(0,Math.floor(seconds)) : 0;
  return Math.floor(whole/60)+':'+String(whole%60).padStart(2,'0');
}
function paintProgress() {
  const audio=player.audio;
  const range=compareOpen && take.source.range;
  const own=compareOpen && compareSource!=='original';
  const duration=own ? (Number.isFinite(recordedAudio.duration)?recordedAudio.duration:take.duration)
    : range ? range[1]-range[0] : audio.duration;
  const current=own ? recordedAudio.currentTime : range ? audio.currentTime-range[0] : audio.currentTime;
  const position=Number.isFinite(duration) ? Math.min(Math.max(current,0),duration) : 0;
  const seek=$('seek');
  seek.disabled=compareOpen || !player.item || !Number.isFinite(duration) || player.state.startsWith('gap');
  if(document.activeElement!==seek || seek.disabled) seek.value=duration>0 ? 100*position/duration : 0;
  seek.style.setProperty('--progress',seek.value+'%');
  $('elapsed').textContent=clock(position);
  $('duration').textContent=clock(duration);
}
function paintRecording() {
  const source=referenceClip();
  const comparing=compareOpen && !recording;
  const status=$('record-status').textContent;
  $('replay-sentence').disabled=!source || source.item.full || Boolean(recording);
  $('replay-sentence').lastElementChild.textContent=source?.range && !source.item.full?'重听本句':'重听本段';
  $('record-take').disabled=!source || Boolean(recording && !recording.recorder) || Boolean(recording?.stopping);
  $('record-take').lastElementChild.textContent=recording?.recorder?'结束录音':recording?'等待麦克风…':source?.range && !source.item.full?'录这一句':'录这一段';
  $('practice-controls').hidden=comparing;
  $('practice-tools').hidden=comparing;
  $('compare-take').hidden=!comparing;
  $('compare-tools').hidden=!comparing;
  $('resume-compare').hidden=Boolean(recording) || take?.projectId!==project.id || take?.source.item.id!==source?.item.id;
  $('compare-original').setAttribute('aria-pressed',String(comparing && compareSource==='original'));
  $('compare-recorded').setAttribute('aria-pressed',String(comparing && compareSource==='recorded'));
  $('playing').textContent=(comparing ? take.source.label : recording?.source.label) || player.item?.title || '准备练习';
  const comparingStatus=compareSource==='original' ? (player.state==='playing'?'正在听原声':'原声已暂停')
    : compareSource==='recorded' ? (recordedAudio.paused?'录音已暂停':'正在听我的录音') : '录音已就绪';
  const label=status || (comparing ? comparingStatus : player.message||'选择有音频的段落');
  if($('player-status').textContent!==label) $('player-status').textContent=label;
  $('player-panel').classList.toggle('recording',Boolean(recording?.recorder));
  paintProgress();
}
function recordingStatus(message) {
  $('record-status').textContent=message;
  paintRecording();
}
function exitCompare() {
  if(!compareOpen) return;
  const original=compareSource==='original';
  compareOpen=false;
  compareSource=null;
  recordedAudio.pause();
  if(original) { player.pause(); player.excerptEnd=null; }
  recordingStatus('');
  paintWord();
}
function openCompare() {
  if(!take) return;
  compareOpen=true;
  compareSource=null;
  recordingStatus('');
  paintWord();
  revealReading(markedSentence);
}
function release(stream) { stream?.getTracks().forEach(track=>track.stop()); }
function cancelRecording() {
  const job=recording;
  if(job) {
    recording=null;
    if(job.recorder?.state==='recording') job.recorder.stop();
    release(job.stream);
    recordingStatus('');
  }
  recordedAudio?.pause();
}
function clearTake() {
  cancelRecording();
  exitCompare();
  if(take) {
    recordedAudio.removeAttribute('src');
    recordedAudio.load();
    URL.revokeObjectURL(take.url);
    take=null;
  }
  recordingStatus('');
}
function playReference(source) {
  recordedAudio.pause();
  const [begin,end]=source.range||[0,Infinity];
  player.seekTo(source.item,begin,end);
}
$('replay-sentence').onclick=()=>{const source=referenceClip();if(source && !recording && !source.item.full) playReference(source);};
$('record-take').onclick=()=>recordTake(referenceClip());
async function recordTake(source) {
  if(recording) {
    if(recording.recorder?.state==='recording') {
      recording.stopping=true;
      recording.recorder.stop();
      paintRecording();
    }
    return;
  }
  if(!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    recordingStatus('此浏览器无法录音，请用支持麦克风的浏览器打开。');
    return;
  }
  if(!source) return;
  exitCompare();
  player.pause();
  recordedAudio.pause();
  const job={projectId:project.id,source};
  recording=job;
  paintRecording();
  recordingStatus('等待麦克风权限…');
  try {
    job.stream=await navigator.mediaDevices.getUserMedia({audio:true});
    if(recording!==job || project.id!==job.projectId || document.body.dataset.view!=='practice' || document.hidden) {
      release(job.stream);
      if(recording===job) { recording=null; paintRecording(); recordingStatus(''); }
      return;
    }
    const recorder=job.recorder=new MediaRecorder(job.stream);
    const chunks=[];
    recorder.ondataavailable=event=>{if(event.data.size) chunks.push(event.data);};
    recorder.onerror=()=>{
      if(recording===job) { cancelRecording();paintRecording();recordingStatus('录音中断，请重试。'); }
    };
    recorder.onstop=()=>{
      release(job.stream);
      if(recording!==job) return;
      recording=null;
      if(chunks.length) {
        if(take) URL.revokeObjectURL(take.url);
        const blob=new Blob(chunks,{type:recorder.mimeType||chunks[0].type});
        take={projectId:job.projectId,source:job.source,duration:(performance.now()-job.startedAt)/1000,url:URL.createObjectURL(blob)};
        recordedAudio.src=take.url;
        openCompare();
        $('compare-original').focus({preventScroll:true});
      } else recordingStatus('没有录到声音，可以再录一次。');
      paintRecording();
    };
    recorder.start();
    job.startedAt=performance.now();
    recordingStatus('录音中');
  } catch(error) {
    release(job.stream);
    if(recording!==job) return;
    recording=null;
    recordingStatus(error.name==='NotAllowedError'?'麦克风权限未开启。允许麦克风后再试。':'无法开始录音，请检查麦克风。');
    paintRecording();
  }
}
$('resume-compare').onclick=()=>{player.pause(); openCompare(); $('compare-original').focus({preventScroll:true});};
$('exit-compare').onclick=()=>{exitCompare(); $('play').focus({preventScroll:true});};
$('redo-take').onclick=()=>{const source=take?.source; void recordTake(source); $('record-take').focus({preventScroll:true});};
$('compare-original').onclick=()=>{
  if(!compareOpen) return;
  if(compareSource==='original' && player.state==='playing') return player.pause();
  compareSource='original';
  recordingStatus('');
  playReference(take.source);
};
$('compare-recorded').onclick=()=>{
  if(!compareOpen) return;
  if(compareSource==='recorded' && !recordedAudio.paused) return recordedAudio.pause();
  compareSource='recorded';
  player.pause();
  recordingStatus('');
  paintWord();
  recordedAudio.currentTime=0;
  void recordedAudio.play().catch(()=>recordingStatus('录音暂时无法播放，请再录一次。'));
};
for(const event of ['loadedmetadata','play','pause','ended']) recordedAudio.addEventListener(event,paintRecording);
recordedAudio.addEventListener('timeupdate',paintProgress);
document.addEventListener('visibilitychange',()=>{if(document.hidden){cancelRecording();paintRecording();}});
window.addEventListener('pagehide',()=>cancelRecording());

function move(direction) {
  const index=project.segments.findIndex(s=>s.id===player.item?.id);
  const target=project.segments[index<0 ? 0 : index+direction];
  const sequence=player.sequence;
  if(!target) return;
  player.stop();
  startSegment(target,sequence);
}
$('prev').onclick=()=>move(-1);
$('next').onclick=()=>move(1);
const settingsDialog=$('play-settings');
$('open-settings').onclick=$('dock-settings').onclick=()=>settingsDialog.showModal();
$('stop').onclick=()=>{settingsDialog.close(); exitCompare(); cancelRecording(); player.stop();};
$('locate').onclick=()=>{
  settingsDialog.close();
  const target=markedWord || segmentCard(player.item?.id);
  target?.scrollIntoView({block:'center'});
};
$('seek').oninput=event=>{
  const duration=player.audio.duration;
  if(Number.isFinite(duration)) {
    player.excerptEnd=null;
    const t=Number(event.target.value)*duration/100;
    player.audio.currentTime=player.ab ? Math.max(player.ab[0],Math.min(t,player.ab[1])) : t;
    paintProgress();
  }
};

const extensions={mp3:'audio/mpeg', wav:'audio/wav', m4a:'audio/mp4', aac:'audio/aac', ogg:'audio/ogg', flac:'audio/flac', webm:'audio/webm', mp4:'audio/mp4', opus:'audio/ogg'};
function pick(target) { importTarget=target; $('audio-file').click(); }
const importDialog=$('import-dialog');
$('choose-import').onclick=$('editor-import').onclick=()=>{
  const options=project.segments.flatMap((s,i)=>s.text.trim()?[new Option('第 '+(i+1)+' 段 · '+s.text.trim().slice(0,42),s.id)]:[]);
  const select=$('import-segment-select');
  select.replaceChildren(...options);
  select.disabled=!options.length;
  $('import-segment').disabled=!options.length;
  importDialog.showModal();
};
$('import-full').onclick=()=>{importDialog.close();pick('full');};
$('import-segment').onclick=()=>{
  const target=$('import-segment-select').value;
  if(target) { importDialog.close(); pick(target); }
};
function checkAudio(blob) {
  const probe=document.createElement('audio');
  const url=URL.createObjectURL(blob);
  return new Promise((resolve,reject)=>{
    const finish=ok=>{
      clearTimeout(timer);
      probe.onloadedmetadata=null;
      probe.onerror=null;
      probe.removeAttribute('src');
      probe.load();
      URL.revokeObjectURL(url);
      if(ok) resolve(); else reject(Error('浏览器无法读取该音频格式或文件已损坏。'));
    };
    const timer=setTimeout(()=>finish(false),8000);
    probe.onloadedmetadata=()=>finish(Number.isFinite(probe.duration)&&probe.duration>0);
    probe.onerror=()=>finish(false);
    probe.preload='metadata';
    probe.src=url;
  });
}
$('audio-file').onchange=async event=>{
  const file=event.target.files[0], target=importTarget;
  event.target.value='';
  if(!file||importing||busy) return;
  importing=true; render();
  try {
    if(!file.size||file.size>maxFile) throw Error('单个音频须大于 0 且不超过 20 MB。');
    const extension=file.name.split('.').pop().toLowerCase();
    const type=typeAudio.test(file.type) ? file.type : extensions[extension];
    if(!type) throw Error('请选择浏览器支持的音频，如 MP3、WAV 或 M4A。');
    const blob=file.slice(0,file.size,type);
    await checkAudio(blob);
    const key='local-'+crypto.randomUUID();
    const record={blob,extension:/^[a-z0-9]{1,8}$/.test(extension)?extension:'audio'};
    const s=project.segments.find(p=>p.id===target);
    if(target==='full') project.full={key,name:file.name,a:0,b:0};
    else if(s) s.imported={key,text:s.text};
    else return;
    if(player.item?.id===target || (target==='full' && player.item?.full)) player.stop();
    cache.set(key,record);
    await commit(project,[[key,record]]).catch(storageError);
    scheduleSync();
    $('point-a').value=project.full?.a||0;
    $('point-b').value=project.full?.b||0;
    announce('音频已导入。');
  } catch(error) { announce(error.message); }
  finally { importing=false; render(); }
};
$('play-full').onclick=()=>{
  exitCompare();
  recordingStatus('');
  const record=cache.get(project.full?.key);
  if(record) player.start({id:'full',title:'整段音频',full:true,blob:record.blob});
  else announce('整段音频无法读取，请重新导入。');
};
$('download-full').onclick=()=>{
  const record=cache.get(project.full?.key);
  if(record) downloadBlob(record.blob,project.full.name);
};
function savePoints() {
  if(!project.full) return;
  project.full.a=Math.max(0,$('point-a').valueAsNumber||0);
  project.full.b=Math.max(0,$('point-b').valueAsNumber||0);
  player.ab=null;
  paintPlayer(player); save();
}
for(const point of ['a','b']) {
  $('point-'+point).onchange=savePoints;
  $('set-'+point).onclick=()=>{
    if(!player.item?.full) return announce('请先播放整段音频。');
    $('point-'+point).value=player.audio.currentTime.toFixed(2);
    savePoints();
  };
}
$('toggle-ab').onclick=()=>{
  if(player.ab) {player.ab=null; paintPlayer(player); return;}
  const a=$('point-a').valueAsNumber,b=$('point-b').valueAsNumber;
  if(!player.item?.full || !(a>=0 && b>a && b<=player.audio.duration)) return announce('请先播放整段音频，并设置 0 ≤ A < B ≤ 音频时长。');
  player.ab=[a,b]; player.audio.currentTime=a; paintPlayer(player);
};
function downloadBlob(blob,name) {
  const url=URL.createObjectURL(blob);
  const a=make('a');
  a.href=url; a.download=name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),30000);
}
$('export').onclick=async()=>{
  if(importing||busy) return;
  importing=true; render();
  try {
    const snapshot=structuredClone(project);
    const entries=await readEntries(snapshot);
    if(entries.reduce((n,[,r])=>n+r.blob.size,0)>55_000_000) throw Error('备份超过 55 MB，请单独下载音频以保留副本。');
    const audio=await Promise.all(entries.map(async ([key,r])=>[key,{extension:r.extension,usage:r.usage,timings:r.timings,data:await asData(r.blob)}]));
    downloadBlob(new Blob([JSON.stringify({version:1,project:snapshot,audio})],{type:'application/json'}),'声读项目.json');
    $('storage').textContent='已准备项目备份。';
  } catch(error) { $('storage').textContent='导出失败。'+error.message; }
  finally { importing=false; render(); }
};
async function readEntries(snapshot) {
  const keys=new Set(snapshot.segments.flatMap(s=>[s.key,s.imported?.key]));
  keys.add(snapshot.full?.key);
  const entries=[];
  for(const key of keys) {
    if(!key) continue;
    const record=cache.get(key)||await read('audio:'+key).catch(()=>null);
    if(record) entries.push([key,record]);
    else if(key.startsWith('local-')) throw Error('部分导入音频无法读取。');
  }
  return entries;
}
const hash=/^[0-9a-f]{64}$/;
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const local=/^local-[0-9a-f-]{36}$/;
const validText=v=>typeof v==='string' && v.length<=100000;
function parseBackup(input,metadataOnly=false) {
  const p=input?.project;
  if(input?.version!==1 || !p || !validText(p.draft) || !validText(p.applied) || !settingsValid(p.settings) || !Array.isArray(p.segments) || p.segments.length>250 || !Array.isArray(input.audio) || input.audio.length>501) throw Error('备份格式不兼容。');
  const next=initial();
  next.draft=p.draft;
  next.title=typeof p.title==='string'?p.title.trim().slice(0,100):'';
  if(metadataOnly && ['archived','trash'].includes(p.disposition)) next.disposition=p.disposition;
  next.applied=p.applied;
  if(typeof p.categoryId==='string' && (!p.categoryId || categoryId.test(p.categoryId))) next.categoryId=p.categoryId;
  if(p.categoryManual===true) {
    next.categoryManual=true;
    if(Number.isSafeInteger(p.categoryEditedAt) && p.categoryEditedAt>0) next.categoryEditedAt=p.categoryEditedAt;
  }
  next.settings={speed:p.settings.speed,emotion:p.settings.emotion};
  const practice=p.practice||{};
  const opts={mode:['shadow','recall'],rate:['0.8','0.9','1'],loops:['1','3','5','Infinity'],gap:['same','custom']};
  for(const [id,values] of Object.entries(opts)) if(values.includes(practice[id])) next.practice[id]=practice[id];
  if(Number(practice.seconds)>=1 && Number(practice.seconds)<=300) next.practice.seconds=String(Number(practice.seconds));
  const ids=new Set();
  next.segments=p.segments.map(s=>{
    if(!uuid.test(s?.id) || ids.has(s.id) || !validText(s.text)) throw Error('备份段落无效。');
    ids.add(s.id);
    const imported=s.imported;
    if(imported && (!local.test(imported.key) || !validText(imported.text))) throw Error('段落音频关联无效。');
    if(p.generated?.[s.id]===true) next.generated[s.id]=true;
    return {id:s.id,text:s.text,key:null,imported:imported?{key:imported.key,text:imported.text}:null};
  });
  if(p.chinese && typeof p.chinese==='object') {
    next.chinese=Object.fromEntries(Object.entries(p.chinese).filter(([id,entry])=>
      ids.has(id) && validText(entry?.source) && validText(entry?.text) && entry.text.trim()));
  }
  if(ids.has(p.lastSegment)) next.lastSegment=p.lastSegment;
  if(Number.isSafeInteger(p.lastPracticedAt) && p.lastPracticedAt>0) next.lastPracticedAt=p.lastPracticedAt;
  if(p.full) {
    const {key,name,a,b}=p.full;
    if(!local.test(key) || typeof name!=='string' || ![a,b].every(n=>Number.isFinite(n)&&n>=0)) throw Error('整段音频关联无效。');
    next.full={key,name:name.slice(0,255),a,b};
  }
  for(const [key,value] of Object.entries(p.pending||{})) if(hash.test(key)&&value===true) next.pending[key]=true;
  const seen=new Set();
  const entries=input.audio.map(entry=>{
    const [key,data]=Array.isArray(entry)?entry:[];
    if(!(hash.test(key)||local.test(key)) || seen.has(key) || !/^[a-z0-9]{1,8}$/.test(data?.extension)) throw Error('备份音频索引无效。');
    seen.add(key);
    const blob=audioFromData(data.data);
    if(!blob.size || blob.size>maxFile || (hash.test(key) && (blob.type!=='audio/mpeg'||data.extension!=='mp3'))) throw Error('备份包含不支持的音频。');
    return [key,{blob,extension:data.extension,usage:/^\d+$/.test(data.usage)?String(data.usage):'',timings:validTimings(data.timings)}];
  });
  if(!metadataOnly) for(const key of [next.full?.key,...next.segments.map(s=>s.imported?.key)]) if(key && !seen.has(key)) throw Error('备份缺少关联音频。');
  return {next,entries};
}
$('restore').onclick=()=>{$('history-dialog').close();$('backup-file').click();};
$('backup-file').onchange=async event=>{
  const file=event.target.files[0]; event.target.value='';
  if(!file||importing||busy) return;
  importing=true; render();
  try {
    if(file.size>80_000_000) throw Error('备份文件超过 80 MB。');
    const {next,entries}=parseBackup(JSON.parse(await file.text()));
    if(!await confirmAction('导入备份','备份会作为一篇稿件加入历史库。','导入备份')) return;
    for(const [,record] of entries) await checkAudio(record.blob);
    const importedKeys=new Map(entries.filter(([key])=>local.test(key)).map(([key])=>[key,'local-'+crypto.randomUUID()]));
    for(const segment of next.segments) if(segment.imported) segment.imported.key=importedKeys.get(segment.imported.key);
    if(next.full) next.full.key=importedKeys.get(next.full.key);
    const newEntries=[];
    for(const [key,record] of entries) {
      if(importedKeys.has(key)) newEntries.push([importedKeys.get(key),record]);
      else if(!cache.has(key) && !await read('audio:'+key)) newEntries.push([key,record]);
    }
    clearTimeout(saveTimer);
    try { await commit(project); await commit(next,newEntries,true); }
    catch { throw Error('本机存储不可用或空间不足，当前稿件已保留。'); }
    player.stop();
    project=next;
    for(const [key,r] of newEntries) cache.set(key,r);
    await loadAudio(); hydrate();
    showView('practice',true);
    $('storage').textContent='备份已恢复。';
  } catch(error) { $('storage').textContent='导入失败。'+(error instanceof SyntaxError?'请选择有效的项目备份。':error.message); }
  finally { importing=false; render(); }
};

hydrate();
void refreshAuth();
try {
  categories=mergeCategories(await read('categories'));
  await classifyExisting();
  project=await openWorkspace(project);
  syncEnabled=Boolean(await read('enabled-sync'));
  if(syncEnabled) $('sync-now').textContent='立即同步';
  await loadAudio();
} catch { storageError(); }
ready=true;
$('draft-panel').open=!project.draft.trim() || project.draft!==project.applied;
hydrate();
showView(project.segments.some(localRecord)||project.full?'practice':'edit');
scheduleSync();
