import {suggestCategory} from './categories.mjs';

const DB = new Promise((resolve,reject)=>{
  const request = indexedDB.open('shadowing-studio',1);
  request.onupgradeneeded = ()=>request.result.createObjectStore('data');
  request.onsuccess = ()=>resolve(request.result);
  request.onerror = ()=>reject(request.error);
  request.onblocked = ()=>reject(Error('数据库被其他标签页占用'));
});
export async function store(mode,action) {
  const db = await DB;
  return new Promise((resolve,reject)=>{
    const tx = db.transaction('data',mode);
    const req = action(tx.objectStore('data'));
    tx.oncomplete = ()=>resolve(req?.result);
    tx.onabort = ()=>reject(tx.error);
    tx.onerror = ()=>reject(tx.error);
  });
}
export const read = key=>store('readonly',s=>s.get(key));
export const write = (key,value)=>store('readwrite',s=>s.put(value,key));
const projectKey = id=>'project:'+id;
export const readProject = id=>read(projectKey(id));
export const listProjects = ()=>store('readonly',s=>s.getAll(IDBKeyRange.bound('history:','history:\uffff')));
export async function hasPracticeAudio(id,includeCloud=false) {
  const project=await readProject(id);
  if(!project) return false;
  const keys=new Set([project.full?.key]);
  for(const segment of project.segments) {
    keys.add(segment.key);
    if(segment.imported?.text===segment.text) keys.add(segment.imported?.key);
  }
  keys.delete(undefined);
  keys.delete(null);
  if(!keys.size) return false;
  if(includeCloud && project.cloudAudioKeys?.some(key=>keys.has(key))) return true;
  const db=await DB;
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('data','readonly');
    const records=tx.objectStore('data');
    let available=false;
    for(const key of keys) {
      const request=records.getKey('audio:'+key);
      request.onsuccess=()=>{ if(request.result!==undefined) available=true; };
    }
    tx.oncomplete=()=>resolve(available);
    tx.onabort=()=>reject(tx.error);
  });
}
function putProject(s,project,active) {
  const excerpt=(project.applied || project.draft || project.segments.find(item=>item.text.trim())?.text || '').trim();
  if(project.categoryId===undefined && excerpt) project.categoryId=suggestCategory(project.title||'',excerpt);
  const historyKey='history:'+project.id;
    if(active) s.put(project.id,'active-project');
    if(project.full || excerpt || project.draft.trim()) {
      s.put({
        id:project.id,title:project.title || excerpt.split(/\r?\n/)[0].slice(0,60) || project.full.name,
        updatedAt:project.updatedAt, excerpt:excerpt.slice(0,200), disposition:project.disposition,
        categoryId:project.categoryId, practicedAt:project.lastPracticedAt, lastSegment:project.segments.findIndex(segment=>segment.id===project.lastSegment)+1, count:project.segments.length, full:Boolean(project.full)
      },historyKey);
    } else s.delete(historyKey);
    return s.put(project,projectKey(project.id));
}
export function classifyExisting() {
  return store('readwrite',s=>{
    const cursor=s.openCursor(IDBKeyRange.bound('project:','project:\uffff'));
    cursor.onsuccess=()=>{
      const row=cursor.result;
      if(!row) return;
      const project=row.value;
      if(project.categoryId===undefined || (project.lastSegment && !project.lastPracticedAt)) {
        if(project.lastSegment && !project.lastPracticedAt) project.lastPracticedAt=project.updatedAt;
        putProject(s,project,false);
      }
      row.continue();
    };
  });
}
export function openWorkspace(blank) {
  return store('readwrite',s=>{
    const out={result:null};
    const active=s.get('active-project');
    const migrate=()=>{
      const legacy=s.get('project');
      legacy.onsuccess=()=>{
        out.result=legacy.result?{...blank,...legacy.result}:blank;
        putProject(s,out.result,true);
      };
    };
    active.onsuccess=()=>{
      if(!active.result) { migrate(); return; }
      const saved=s.get(projectKey(active.result));
      saved.onsuccess=()=>{
        if(saved.result) out.result=saved.result;
        else migrate();
      };
    };
    return out;
  });
}
export async function commit(project, entries=[], active=false) {
  return store('readwrite',s=>{
    for (const [key,record] of entries) s.put(record,'audio:'+key);
    return putProject(s,project,active);
  });
}
export function mergeProject(project,copy,active,replacement) {
  return store('readwrite',s=>{
    if(copy) putProject(s,copy,false);
    if(replacement) putProject(s,replacement,true);
    return putProject(s,project,active);
  });
}
export function asData(blob) {
  return new Promise((resolve,reject)=>{
    const reader = new FileReader();
    reader.onload = ()=>resolve(reader.result);
    reader.onerror = ()=>reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
export function audioFromData(value) {
  if (typeof value!=='string' || !/^data:(?:audio\/[\w.+-]+|application\/octet-stream);base64,/.test(value)) throw Error('音频编码无效');
  const [head,data] = value.split(',');
  if (!data || data.length>28_000_000) throw Error('音频文件过大或为空');
  const raw = atob(data);
  return new Blob([Uint8Array.from(raw,c=>c.charCodeAt(0))],{type:head.slice(5,-7)});
}
