import {syncVideoRecords} from './video-sync.mjs';
import {mergeCategories} from './public/categories.mjs';
import {validTimings,alignmentRows} from './public/reading.mjs';
import {generateNotes,NOTES_LIMIT,suggestAlignment} from './segment-notes.mjs';

const MAX_PROJECT=1_000_000;
const CHUNK=524288;
const MAX_AUDIO=20_000_000;
const STORAGE_LIMIT=250_000_000;
const id=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const audioId=/^(?:[a-f0-9]{64}|local-[0-9a-f-]{36})$/;
const answer=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store'}});
const error=(message,status=400)=>answer({error:message},status);

async function readBounded(request,limit) {
  if(!request.body) throw Error('empty');
  const reader=request.body.getReader();
  const data=new Uint8Array(limit);
  let size=0;
  while(true) {
    const {value,done}=await reader.read();
    if(done) return data.slice(0,size);
    if(size+value.length>limit) {
      void reader.cancel().catch(()=>{});
      throw Error('limit');
    }
    data.set(value,size);
    size+=value.length;
  }
}

export class SyncStore {
  constructor(ctx,env) {
    this.sql=ctx.storage.sql;
    this.ai=env?.AI;
    this.pendingNotes=new Map();
    this.sql.exec('CREATE TABLE IF NOT EXISTS sync_projects (id TEXT PRIMARY KEY, revision INTEGER, body TEXT)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS sync_audio (id TEXT PRIMARY KEY, size INTEGER, mime TEXT, extension TEXT, usage TEXT)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS sync_categories (id INTEGER PRIMARY KEY, body TEXT)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS sync_audio_timings (id TEXT PRIMARY KEY, body TEXT)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS sync_segment_notes (id TEXT PRIMARY KEY, body TEXT)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS sync_parts (id TEXT, part INTEGER, data BLOB, PRIMARY KEY(id, part))');
  }
  one(sql,...args) { return [...this.sql.exec(sql,...args)][0]; }
  async segmentNotes(request) {
    let data;
    try { data=JSON.parse(new TextDecoder().decode(await readBounded(request,50000))); }
    catch { return error('释义请求格式无效。'); }
    const text=typeof data?.text==='string'?data.text.trim():'';
    if(!text || text.length>NOTES_LIMIT) return error('请用不超过 8,000 字符的英文段落查看释义。',422);
    const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
    const hash=Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
    const phrasesOnly=data.phrasesOnly===true;
    const group=data.group===true && phrasesOnly;
    const row=group?null:this.one('SELECT body FROM sync_segment_notes WHERE id=?',hash);
    if(row) {
      const notes=JSON.parse(row.body);
      return answer(phrasesOnly?{phrases:notes.phrases}:notes);
    }
    const key=group?hash+':group-v2':phrasesOnly?hash+':phrases':hash;
    if(phrasesOnly) {
      const cached=this.one('SELECT body FROM sync_segment_notes WHERE id=?',key);
      if(cached) return answer(JSON.parse(cached.body));
    }
    if(!this.ai) return error('释义服务暂未启用。',503);
    if(!this.pendingNotes.has(key)) {
      this.pendingNotes.set(key,(async()=>{
        const notes=await generateNotes(this.ai,text,phrasesOnly);
        this.sql.exec('INSERT OR REPLACE INTO sync_segment_notes VALUES (?,?)',key,JSON.stringify(notes));
        return notes;
      })().finally(()=>this.pendingNotes.delete(key)));
    }
    try { return answer(await this.pendingNotes.get(key)); }
    catch { return error('暂时没能生成释义，点原按钮重试。',503); }
  }
  async align(request) {
    let data;
    try { data=JSON.parse(new TextDecoder().decode(await readBounded(request,220000))); }
    catch { return error('稿件太长或格式无效，可分篇配对。',422); }
    const {english,chinese}=data??{};
    const valid=units=>Array.isArray(units) && units.length>0 && units.every(text=>typeof text==='string' && text.trim());
    if(!Array.isArray(english) || !english.length || !english.every(valid) || !valid(chinese)) return error('请先准备两份原稿。',422);
    const lines=english.flat();
    if(lines.length>350 || chinese.length>350 ||
      [...lines,...chinese].reduce((length,text)=>length+text.length,0)>58000) return error('稿件较长，请分篇对齐，或按已有段落配对。',422);
    if(!this.ai) return error('自动对齐暂不可用，可按段配对。',503);
    try {
      const plan=await suggestAlignment(this.ai,english,chinese);
      alignmentRows(english,chinese,plan);
      return answer({plan});
    } catch { return error('这次没能可靠对齐。可以重试，或在中英段数相同的情况下按段配对。',503); }
  }
  async fetch(request) {
    const path=new URL(request.url).pathname.split('/').at(-1);
    if (path==='video-index' || path==='video-record') {
      let data;
      try { data=JSON.parse(new TextDecoder().decode(await readBounded(request,path==='video-index'?500_000:2_500_000))); }
      catch { return error('视频同步请求无效。',422); }
      return syncVideoRecords(this.sql,path,data);
    }
    if(path==='segment-notes') return this.segmentNotes(request);
    if(path==='align-reading') return this.align(request);
    if(path==='list') return answer([...this.sql.exec('SELECT id,revision FROM sync_projects ORDER BY id')]);
    if(path==='categories') {
      let entries;
      try { entries=JSON.parse(new TextDecoder().decode(await readBounded(request,65536))); }
      catch { return error('分类格式无效。'); }
      if(!Array.isArray(entries)) return error('分类格式无效。');
      const saved=this.one('SELECT body FROM sync_categories WHERE id=1');
      const merged=mergeCategories(saved?JSON.parse(saved.body):[],entries);
      const body=JSON.stringify(merged);
      if(body.length>32768) return error('分类数据过大。',413);
      if(body!==saved?.body) this.sql.exec('INSERT OR REPLACE INTO sync_categories VALUES (1,?)',body);
      return answer(merged);
    }
    const key=request.headers.get('X-Sync-Id')||'';
    if(path==='get-project' || path==='put-project') {
      if(!id.test(key)) return error('稿件 ID 无效。');
      const old=this.one('SELECT revision,body FROM sync_projects WHERE id=?',key);
      if(path==='get-project') return old ? answer({revision:old.revision,body:JSON.parse(old.body)}) : error('找不到云端稿件。',404);
      let data;
      try { data=JSON.parse(new TextDecoder().decode(await readBounded(request,MAX_PROJECT))); }
      catch { return error('稿件太大或格式无效。',413); }
      if(!data?.project || data.project.id!==key || !Number.isSafeInteger(data.base) || !Array.isArray(data.audioKeys) || data.audioKeys.length>501 || !data.audioKeys.every(v=>typeof v==='string' && audioId.test(v))) return error('稿件格式无效。');
      const latest=this.one('SELECT revision,body FROM sync_projects WHERE id=?',key);
      const body=JSON.stringify({project:data.project,audioKeys:data.audioKeys});
      const revision=latest?.revision||0;
      if(latest?.body===body) return answer({revision});
      if(data.base!==revision) return error('稿件在另一台设备更新过。',409);
      for(const audio of new Set(data.audioKeys)) {
        const ready=this.one('SELECT size,(SELECT count(*) FROM sync_parts WHERE id=?) AS parts FROM sync_audio WHERE id=?',audio,audio);
        if(!ready || ready.parts!==Math.ceil(ready.size/CHUNK)) return error('稿件音频尚未上传完整。',422);
      }
      if(!latest && this.one('SELECT count(*) AS n FROM sync_projects').n>=600) return error('云端已有 600 篇稿件。',507);
      if(this.one('SELECT coalesce(sum(length(body)),0) AS n FROM sync_projects').n+body.length-(latest?.body.length||0)>30_000_000) return error('云端稿件容量已满。',507);
      this.sql.exec('INSERT OR REPLACE INTO sync_projects VALUES (?,?,?)',key,revision+1,body);
      return answer({revision:revision+1});
    }
    if(!audioId.test(key)) return error('音频 ID 无效。');
    if(path==='get-audio') {
      const row=this.one('SELECT * FROM sync_audio WHERE id=?',key);
      const parts=[...this.sql.exec('SELECT part FROM sync_parts WHERE id=? ORDER BY part',key)].map(r=>r.part);
      const cues=this.one('SELECT body FROM sync_audio_timings WHERE id=?',key);
      return answer(row ? {...row,parts,...(cues?{timings:JSON.parse(cues.body)}:{})} : null);
    }
    if(path==='start-audio') {
      let meta;
      try { meta=JSON.parse(new TextDecoder().decode(await readBounded(request,32768))); }
      catch { return error('音频信息无效。'); }
      if(!meta || !Number.isSafeInteger(meta.size) || meta.size<1 || meta.size>MAX_AUDIO || !/^audio\/[a-z0-9.+-]+$/i.test(meta.mime) || !/^[a-z0-9]{1,8}$/.test(meta.extension)) return error('音频信息无效。');
      const old=this.one('SELECT size FROM sync_audio WHERE id=?',key);
      if(old) return old.size===meta.size ? answer({ok:true}) : error('云端已有不同的音频文件。',409);
      if(this.one('SELECT coalesce(sum(size),0) AS n FROM sync_audio').n+meta.size>STORAGE_LIMIT) return error('云端音频已达到 250 MB 上限。',507);
      this.sql.exec('INSERT INTO sync_audio VALUES (?,?,?,?,?)',key,meta.size,meta.mime,meta.extension,/^\d+$/.test(meta.usage)?String(meta.usage):'');
      const timings=validTimings(meta.timings);
      if(timings.length) this.sql.exec('INSERT INTO sync_audio_timings VALUES (?,?)',key,JSON.stringify(timings));
      return answer({ok:true});
    }
    if(path==='get-part' || path==='put-part') {
      const rawPart=request.headers.get('X-Sync-Part')||'';
      if(!/^\d{1,2}$/.test(rawPart)) return error('无效的音频分片。');
      const part=Number(rawPart);
      const row=this.one('SELECT size FROM sync_audio WHERE id=?',key);
      if(!row || part*CHUNK>=row.size) return error('找不到该音频分片。',404);
      if(path==='get-part') {
        const stored=this.one('SELECT data FROM sync_parts WHERE id=? AND part=?',key,part);
        return stored ? new Response(stored.data,{headers:{'Content-Type':'application/octet-stream','Cache-Control':'no-store'}}) : error('音频分片尚未上传。',404);
      }
      const size=Math.min(CHUNK,row.size-part*CHUNK);
      let bytes;
      try { bytes=await readBounded(request,size); } catch { return error('音频分片大小不符。',413); }
      if(bytes.length!==size) return error('音频分片大小不符。');
      this.sql.exec('INSERT OR IGNORE INTO sync_parts VALUES (?,?,?)',key,part,bytes.buffer);
      return answer({ok:true});
    }
    return error('接口不存在。',404);
  }
}
