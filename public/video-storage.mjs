import {read,store,write} from './storage.mjs';

export const readMedia=id=>read('video-file:'+id);
export const savePosition=(id,value)=>write('video-position:'+id,value);
export const listPositions=()=>entries('video-position:');
export const listVideos=()=>entries('video-entry:');
export const listFavorites=()=>entries('video-save:');

function entries(prefix) {
  return store('readonly',table=>table.getAll(IDBKeyRange.bound(prefix,prefix+'\uffff')));
}

export function saveVideo(item,file) {
  const saved={...item,updatedAt:Date.now()};
  return store('readwrite',table=>{
    if (file) table.put(file,'video-file:'+item.id);
    return table.put(saved,'video-entry:'+item.id);
  }).then(()=>saved);
}

export function saveFavorite(record,removed) {
  const saved={...record,removed,updatedAt:Date.now()};
  return write('video-save:'+record.id,saved).then(()=>saved);
}

export async function requestVideo(path,body,signal) {
  const response=await fetch('/api/video/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal});
  const json=await response.json();
  if (!response.ok) throw Error(json.error||'请求失败，请重试。');
  return json;
}

export async function exchangeVideoRecords() {
  if (!navigator.onLine || !await read('enabled-sync')) return false;
  const [items,favorites,positions]=await Promise.all([listVideos(),listFavorites(),listPositions()]);
  const values={entry:items.filter(item=>item.platform!=='demo'),favorite:favorites,position:positions};
  const prefix={entry:'video-entry:',favorite:'video-save:',position:'video-position:'};
  const descriptors=Object.entries(values).flatMap(([type,records])=>records.filter(row=>row.updatedAt).map(({id,updatedAt})=>({id,updatedAt,type})));
  const request=async (path,body)=>{
    const response=await fetch('/api/sync/video-'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    if (!response.ok) throw Error('视频资料暂未同步。');
    return response.json();
  };
  const {pull,push}=await request('index',{records:descriptors});
  for (const wanted of push) {
    const record=values[wanted.type]?.find(item=>item.id===wanted.id);
    if (!record) continue;
    if (wanted.type==='entry') {
      const {hasLocal,media,...entry}=record;
      await request('record',{record:entry,type:wanted.type});
    } else await request('record',{record,type:wanted.type});
  }
  let changed=false;
  for (const wanted of pull) {
    const key=prefix[wanted.type]+wanted.id;
    const {record}=await request('record',{...wanted,read:true});
    if (!record) continue;
    await store('readwrite',table=>{
      const current=table.get(key);
      current.onsuccess=()=>{
        if (record.updatedAt>(current.result?.updatedAt||0)) {
          table.put(wanted.type==='entry' && current.result?.hasLocal?{...record,hasLocal:true}:record,key);
          changed=true;
        }
      };
      return current;
    });
  }
  return changed;
}
