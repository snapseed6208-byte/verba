import {read,write} from './storage.mjs';

const dialog=document.getElementById('reading-analysis');
const english=document.getElementById('analysis-english');
const chinese=document.getElementById('analysis-chinese');
const source=document.getElementById('analysis-source');
const context=document.getElementById('analysis-context');
const status=document.getElementById('analysis-status');
const section=document.getElementById('analysis-phrases');
const list=document.getElementById('analysis-terms');
const retry=document.getElementById('analysis-retry');
let version=0;

export function closeReadingNotes() {
  if(dialog.open) dialog.close();
}

export function showReadingNotes(text,translation,contextZh,request,login) {
  english.textContent=text;
  chinese.textContent=translation||(contextZh?'这组中文还未单独对齐。':'暂无中文对照');
  source.hidden=!translation;
  context.hidden=!contextZh;
  context.open=false;
  context.querySelector('p').textContent=contextZh||'';
  section.hidden=true;
  list.replaceChildren();
  dialog.showModal();
  dialog.scrollTop=0;
  void load(++version);
  async function load(current) {
    retry.hidden=true;
    status.textContent='正在查找值得学的语块…';
    try {
      const {phrases}=await loadPhrases(text,request);
      if(!dialog.open || current!==version) return;
      status.textContent='';
      for(const phrase of phrases) addPhrase(phrase);
      section.hidden=!phrases.length;
    } catch(error) {
      if(!dialog.open || current!==version) return;
      status.textContent=error.status===401?'登录后可以查看实用语块。':
        error.status?error.message:'暂时无法加载语块，可重试。';
      retry.textContent=error.status===401?'登录查看语块':'重试';
      retry.hidden=false;
      retry.onclick=error.status===401?()=>{
        closeReadingNotes();
        login();
      }:()=>void load(current);
    }
  }
}

function addPhrase({expression,meaning,example}) {
  const term=document.createElement('dt');
  term.lang='en';
  term.textContent=expression;
  const detail=document.createElement('dd');
  detail.textContent=meaning;
  const sentence=document.createElement('span');
  sentence.lang='en';
  sentence.textContent=example;
  detail.append(sentence);
  list.append(term,detail);
}

async function loadPhrases(text,request) {
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
  const hash=Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
  const key='reading-group-v2:'+hash;
  const saved=await read(key).catch(()=>null);
  if(saved) return saved;
  const notes=await request('sync/segment-notes',{text,phrasesOnly:true,group:true});
  await write(key,notes).catch(()=>{});
  return notes;
}
