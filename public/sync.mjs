import {read,write,readProject,listProjects} from './storage.mjs';
import {projectSignature,reconcileProject} from './sync-merge.mjs';
export {projectSignature};

const CHUNK=524288;
const id=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const audioId=/^(?:[a-f0-9]{64}|local-[0-9a-f-]{36})$/;
async function remote(path,id='',data,part) {
  const headers={'X-Sync-Id':id};
  if(part!==undefined) headers['X-Sync-Part']=String(part);
  if(data!==undefined) headers['Content-Type']=data instanceof Blob?'application/octet-stream':'application/json';
  const response=await fetch('/api/sync/'+path,{
    method:'POST',headers,body:data===undefined?undefined:data instanceof Blob?data:JSON.stringify(data),
    cache:'no-store',signal:AbortSignal.timeout(30000)
  });
  if(!response.ok) {
    const json=await response.json().catch(()=>null);
    const error=Error(json?.error || '无法连接云同步服务。');
    error.status=response.status;
    throw error;
  }
  return path==='get-part'?response.blob():response.json();
}
export const syncCategories = entries=>remote('categories','',entries);
async function uploaded(key,record) {
  const {blob,extension,usage,timings}=record;
  let meta=await remote('get-audio',key);
  if(!meta) {
    await remote('start-audio',key,{size:blob.size,mime:blob.type||'audio/mpeg',extension,usage,timings});
    meta={parts:[],size:blob.size};
  }
  const count=Math.ceil(meta.size/CHUNK);
  if(meta.parts.length===count) return;
  if(meta.size!==blob.size) throw Error('另一台设备正在同步同一音频，稍后会重试。');
  for(let part=0;part<count;part++) {
    if(!meta.parts.includes(part)) await remote('put-part',key,blob.slice(part*CHUNK,(part+1)*CHUNK),part);
  }
}
export async function downloadAudio(key) {
  const meta=await remote('get-audio',key);
  if(!meta || meta.parts.length!==Math.ceil(meta.size/CHUNK)) return null;
  const parts=[];
  for(const part of meta.parts) parts.push(await remote('get-part',key,undefined,part));
  const blob=new Blob(parts,{type:meta.mime});
  return blob.size===meta.size?{blob,extension:meta.extension,usage:meta.usage,timings:meta.timings}:null;
}
async function push(project,base,knownKeys=[]) {
  const audioKeys=[];
  const candidates=new Set([project.full?.key,...project.segments.flatMap(s=>[s.key,s.imported?.key])]);
  for(const key of candidates) {
    if(!audioId.test(key||'')) continue;
    const record=await read('audio:'+key);
    if(record) await uploaded(key,record);
    if(record || knownKeys.includes(key)) audioKeys.push(key);
  }
  const {cloudAudioKeys,...content}=project;
  return {revision:(await remote('put-project',project.id,{project:content,base,audioKeys})).revision,audioKeys};
}
export async function syncLibrary(active,apply) {
  let deferred=false, firstError;
  const list=await remote('list');
  const revisions=new Map(list.map(row=>[row.id,row.revision]));
  const catalog=await listProjects();
  const ids=new Set([...revisions.keys(),...catalog.map(entry=>entry.id)]);
  const acknowledge=(key,revision,signature,audioKeys)=>write('sync:'+key,{revision,signature,audioKeys});
  for(const key of ids) {
    if(!id.test(key)) continue;
    const current=active(key)||await readProject(key);
    const local=current&&structuredClone(current);
    const signature=projectSignature(local);
    try {
      const baseline=await read('sync:'+key);
      const revision=revisions.get(key)||0;
      let knownSignature=baseline?.signature;
      if(knownSignature) knownSignature=projectSignature(JSON.parse(knownSignature));
      if(revision && revision!==(baseline?.revision||0)) {
        const incoming=await remote('get-project',key);
        const remoteProject=incoming.body.project;
        const merged=reconcileProject(local,remoteProject,knownSignature);
        const saved=await apply({...incoming.body,project:merged.project},signature,merged.copy);
        if(!saved) { deferred=true; continue; }
        if(projectSignature(merged.project)===projectSignature(remoteProject)) {
          await acknowledge(key,incoming.revision,projectSignature(saved),incoming.body.audioKeys);
        } else {
          await acknowledge(key,incoming.revision,projectSignature(remoteProject),incoming.body.audioKeys);
          const snapshot=structuredClone(saved);
          const result=await push(snapshot,incoming.revision,incoming.body.audioKeys);
          await acknowledge(key,result.revision,projectSignature(snapshot),result.audioKeys);
        }
      } else if(local && signature!==knownSignature) {
        const result=await push(local,revision,baseline?.audioKeys);
        await acknowledge(key,result.revision,signature,result.audioKeys);
      }
    } catch(error) {
      if(error.status===401 || error.status===403) throw error;
      if(error.status!==409) firstError??=error;
      deferred=true;
    }
  }
  if(firstError) throw firstError;
  return !deferred;
}
