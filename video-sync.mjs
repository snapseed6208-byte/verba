import {identifyVideo} from './public/video-sources.mjs';

const types=new Set(['entry','favorite','position']);
const providers=new Set(['youtube','bilibili','douyin','local','demo']);
const recordKey=(kind,id)=>kind+':'+id;
const validId=(type,id)=>types.has(type) && typeof id==='string' && Boolean(id) && id.length<3500;
const validDate=value=>Number.isSafeInteger(value) && value>0 && value<=Date.now()+86_400_000;
const reply=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store'}});

export function syncVideoRecords(sql,path,data) {
  sql.exec('CREATE TABLE IF NOT EXISTS sync_video_records (id TEXT PRIMARY KEY, stamp INTEGER NOT NULL, body TEXT NOT NULL)');
  if (path==='video-index') {
    if (!Array.isArray(data?.records) || data.records.length>3000) return reply({error:'视频索引大小无效。'},422);
    const client=new Map();
    for (const row of data.records) {
      if (validId(row?.type,row?.id) && validDate(row.updatedAt)) client.set(recordKey(row.type,row.id),row);
    }
    const pull=[],push=[];
    for (const {id,stamp} of sql.exec('SELECT id,stamp FROM sync_video_records')) {
      const local=client.get(id);
      if (!local || local.updatedAt<stamp) {
        const split=id.indexOf(':');
        pull.push({type:id.slice(0,split),id:id.slice(split+1)});
      } else if (local.updatedAt>stamp) push.push({type:local.type,id:local.id});
      client.delete(id);
    }
    for (const {type,id} of client.values()) push.push({type,id});
    return reply({pull,push});
  }
  const {type}=data||{};
  if (data?.read===true && validId(type,data.id)) {
    const [row]=sql.exec('SELECT body FROM sync_video_records WHERE id=?',recordKey(type,data.id));
    return reply({record:row?JSON.parse(row.body):null});
  }

  const record=data?.record;
  if (!validId(type,record?.id) || !validDate(record.updatedAt)) return reply({error:'视频记录无效。'},422);
  const sanitized=sanitize(type,record);
  if (!sanitized) return reply({error:'视频记录内容无效。'},422);
  const body=JSON.stringify(sanitized), key=recordKey(type,record.id);
  if (body.length>1_600_000) return reply({error:'视频记录超出同步大小。'},507);
  const [latest]=sql.exec('SELECT stamp,length(body) AS size FROM sync_video_records WHERE id=?',key);
  if (latest && latest.stamp>=record.updatedAt) return reply({ok:true});
  const [total]=sql.exec('SELECT count(*) AS count,coalesce(sum(length(body)),0) AS size FROM sync_video_records');
  if ((!latest && total.count>=3000) || total.size+body.length-(latest?.size||0)>20_000_000) return reply({error:'视频同步存储已满。'},507);
  sql.exec('INSERT INTO sync_video_records VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET stamp=excluded.stamp,body=excluded.body WHERE excluded.stamp>sync_video_records.stamp',key,record.updatedAt,body);
  return reply({ok:true});
}

function safeLink(value,id) {
  try {
    const item=identifyVideo(value);
    if (item.id===id) return item.canonical;
  } catch {}
  return '';
}

function sanitize(type,record) {
  if (type==='position') {
    if (!Number.isFinite(record.at) || record.at<0 || typeof record.selected!=='string' || record.selected.length>160) return null;
    return {id:record.id,at:record.at,selected:record.selected,updatedAt:record.updatedAt};
  }
  if (!providers.has(record.platform)) return null;
  if (type==='favorite') {
    if (!['sentence','expression','word'].includes(record.kind) || typeof record.video!=='string' ||
      typeof record.text!=='string' || typeof record.cue!=='string' || typeof record.removed!=='boolean') return null;
    return {...record,canonical:safeLink(record.canonical,record.video)};
  }
  if (record.platform==='demo' || !Array.isArray(record.cues) || record.cues.length>12000) return null;
  if (record.platform!=='local' && !safeLink(record.canonical,record.id)) return null;
  if (record.platform==='local' && !/^local:[a-f0-9-]{36}$/i.test(record.id)) return null;
  const {media,...entry}=record;
  return {...entry,canonical:safeLink(record.canonical,record.id)};
}
