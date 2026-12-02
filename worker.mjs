import {ingestVideo,lookupWord,pronunciationForWord} from './video-ingest.mjs';
import {analyzeVideo,videoAnalysisInput,transcribeVideo} from './video-analysis.mjs';
import {MAX, VOICE, COSYVOICE_MODEL, COSYVOICE_VOICE, settingsValid, fingerprint, payload, cosyVoicePayload} from './public/shared.mjs';
import {miniMaxTimings} from './public/reading.mjs';
export {SyncStore} from './sync-store.mjs';

const DAY = 86_400_000;
const KEEP = DAY * 7;
const LIMIT = 1_850_000;
const MINIMAX = 'https://api.minimax.cn/v1/';
const BAILIAN = 'https://ws-vy8pmaozbjin07zl.cn-beijing.maas.aliyuncs.com/api/v1/services/audio/tts/';
function synthesisProvider(env) {
  if(env.TTS_PROVIDER==='minimax-turbo') return env.MINIMAX_API_KEY ? 'minimax-turbo' : null;
  return env.DASHSCOPE_API_KEY ? 'cosyvoice' : env.MINIMAX_API_KEY ? 'minimax' : null;
}
const headers = {'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
const json = (data,status=200,extra={}) => Response.json(data,{status,headers:{...headers,...extra}});
const err = (error,status=400,code='') => json({error,code},status);
const bytes = s => new TextEncoder().encode(s);
const dev = url => url.protocol==='http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname);
const cookieName = url => dev(url) ? 'local_session' : '__Host-shadowing';
const cookie = (url,value,age) => `${cookieName(url)}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${dev(url)?'':'; Secure'}`;
const hmacKey = secret => crypto.subtle.importKey('raw',bytes(secret),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
const encode = b => btoa(String.fromCharCode(...new Uint8Array(b))).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
const decode = s => Uint8Array.from(atob(s.replaceAll('-','+').replaceAll('_','/')),c=>c.charCodeAt(0));

async function readJson(request,max=10000,checkType=true) {
  if (!request.body || (checkType && request.headers.get('Content-Type')?.split(';')[0]!=='application/json')) throw Error('JSON');
  return JSON.parse(new TextDecoder().decode(await readBytes(request,max)));
}

async function readBytes(request,max) {
  const reader = request.body.getReader();
  const data = new Uint8Array(max);
  let length = 0;
  while (true) {
    const {value,done} = await reader.read();
    if (done) break;
    if (length+value.length>max) {
      void reader.cancel().catch(()=>{});
      throw Error('size');
    }
    data.set(value,length);
    length += value.length;
  }
  return data.slice(0,length);
}

async function sessionValid(request,url,secret) {
  const value = (request.headers.get('Cookie')||'').split(';').map(v=>v.trim()).find(v=>v.startsWith(cookieName(url)+'='))?.split('=')[1];
  if (!/^\d{13}\.[A-Za-z0-9_-]{43}$/.test(value||'')) return false;
  const [expires,signature] = value.split('.');
  return Number(expires)>Date.now() && crypto.subtle.verify('HMAC',await hmacKey(secret),decode(signature),bytes('session:'+expires));
}

async function api(request,env,url) {
  const path = url.pathname;
  if (path.startsWith('/api/video/')) {
    if (request.method!=='POST' || request.headers.get('Origin')!==url.origin) return err('请求来源无法验证。',403);
    if (path==='/api/video/resolve') {
      const {input}=await readJson(request,6000);
      if (typeof input!=='string' || input.length>2200) return err('链接内容过长。');
      try { return json({item:await ingestVideo(input)}); }
      catch(error) { return err(error.name==='TypeError' || error.name==='TimeoutError' ? '暂时无法连接平台，请重试或复制完整链接。' : error.message,422); }
    }
    if (path==='/api/video/dictionary') {
      const {term}=await readJson(request,1000);
      return json({definitions:await lookupWord(term)});
    }
    if (path==='/api/video/pronunciation') {
      const {term}=await readJson(request,1000);
      const pronunciation=await pronunciationForWord(term).catch(()=>null);
      return json({pronunciation});
    }
    if (!['/api/video/analyze','/api/video/transcribe'].includes(path)) return err('接口不存在。',404);
    if (!env.AI) return err('本地预览未连接 Workers AI，可继续播放、查词或补传字幕。',503);
    if (!(env.SESSION_SECRET?.length>=32 && env.APP_PASSWORD?.length>=24) ||
      !await sessionValid(request,url,env.SESSION_SECRET)) return err('请先在声读中登录，再使用 AI。',401);
    if (path.endsWith('/transcribe')) {
      const {audio}=await readJson(request,11_000_000);
      if (typeof audio!=='string' || audio.length<100 || !/^[A-Za-z0-9+/]+={0,2}$/.test(audio)) return err('音轨格式或大小无效。',422);
      try { return json({cues:await transcribeVideo(env.AI,audio)}); }
      catch { return err('转录失败，可重试或补传 SRT / VTT。',502); }
    }
    const input=videoAnalysisInput(await readJson(request,35000));
    if (!input) return err('无法确认选句或选词。',422);
    try { return json({notes:await analyzeVideo(env.AI,input)}); }
    catch { return err('AI 暂未返回可用结果，可以重试。',502); }
  }
  if(path.startsWith('/api/sync/')) {
    if(request.method!=='POST' || request.headers.get('Origin')!==url.origin) return err('请求来源无法验证。',403);
    if(!(env.SESSION_SECRET?.length>=32 && env.APP_PASSWORD?.length>=24) || !await sessionValid(request,url,env.SESSION_SECRET)) return err('请先登录后同步。',401);
    const sync=env.SYNC.get(env.SYNC.idFromName('personal'));
    return sync.fetch(new Request('https://internal'+path,request));
  }
  if (request.method !== 'POST' || !['/api/login','/api/logout','/api/session','/api/generate','/api/result','/api/diagnose'].includes(path)) return err('接口不存在。',404);
  if (request.headers.get('Origin')!==url.origin) return err('请求来源无法验证，请从工具页面操作。',403);
  if (path==='/api/logout') return json({ok:true},200,{'Set-Cookie':cookie(url,'',0)});
  const configured = env.APP_PASSWORD?.length>=24 && env.SESSION_SECRET?.length>=32;
  const provider = synthesisProvider(env);
  if (path==='/api/session') return json({configured, authenticated:configured ? await sessionValid(request,url,env.SESSION_SECRET) : false, synthesis:Boolean(provider), provider});
  const gate = env.GATE.get(env.GATE.idFromName('personal'));
  if (path==='/api/login') {
    if (!configured) return err('管理员尚未配置访问保护。',503);
    const body = await readJson(request,2048);
    if (typeof body?.password!=='string' || body.password.length>256) return err('口令格式不正确。');
    return gate.fetch('https://internal/login',{method:'POST',body:JSON.stringify({password:body.password,origin:url.origin,ip:request.headers.get('CF-Connecting-IP')||'local'})});
  }
  if (!configured || !await sessionValid(request,url,env.SESSION_SECRET)) return err('请先登录后再生成或取回音频。',401);
  if (path==='/api/diagnose') {
    if (!provider) return err('当前未配置语音服务密钥。',503);
    return gate.fetch('https://internal/diagnose',{method:'POST'});
  }
  const body = await readJson(request);
  if (path==='/api/result') {
    if (!/^[a-f0-9]{64}$/.test(body?.key||'')) return err('音频标识无效。');
    return gate.fetch('https://internal/result?key='+body.key);
  }
  if (!provider) return err('当前未配置语音服务密钥。你仍可导入音频练习。',503);
  if ((body?.provider??'minimax')!==provider) return err('生成服务已更新，请刷新页面后再确认费用。',409,'rejected');
  if (typeof body?.text!=='string' || !body.text.trim() || body.text.length>MAX) return err(`每段需在 1–${MAX} 字符内，超长段请拆分。`,422);
  if (!settingsValid(body.settings)) return err('生成语速或情绪无效。',422);
  const wordVersion=provider!=='cosyvoice' && body.wordVersion===true;
  return gate.fetch('https://internal/generate',{method:'POST',body:JSON.stringify({text:body.text,settings:body.settings,provider,wordVersion})});
}

export default {async fetch(request,env) {
  const url = new URL(request.url);
  if (url.pathname.startsWith('/api/')) {
    try { return await api(request,env,url); }
    catch (error) {
      if (error instanceof SyntaxError || ['size','JSON'].includes(error.message)) return err('请求格式或大小无效。',400);
      return err('服务暂时不可用。若已经提交生成，请先取回结果。',503,'unknown');
    }
  }
  const response = await env.ASSETS.fetch(request);
  const result = new Response(response.body,response);
  result.headers.set('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; media-src 'self' blob:; img-src 'self' data:; manifest-src 'self'; worker-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
  const videoPage=['/video-study','/video-study/','/video-study.html'].includes(url.pathname);
  if (videoPage) {
    result.headers.set('Content-Security-Policy',"default-src 'none'; script-src 'self' https://www.youtube.com; style-src 'self'; connect-src 'self' https://www.youtube.com https://www.youtube-nocookie.com; media-src 'self' blob: https://upload.wikimedia.org; img-src 'self' blob: https://i.ytimg.com https://*.hdslb.com; frame-src https://www.youtube.com https://www.youtube-nocookie.com https://player.bilibili.com; manifest-src 'self'; worker-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
  }
  if (url.pathname==='/sw.js') result.headers.set('Cache-Control','no-cache');
  if (url.pathname==='/manifest.webmanifest' && result.ok) result.headers.set('Content-Type','application/manifest+json');
  result.headers.set('X-Content-Type-Options','nosniff');
  result.headers.set('Referrer-Policy',videoPage?'strict-origin-when-cross-origin':'no-referrer');
  return result;
}};

function providerError(status,code) {
  const mapped = {
    1002:'上游请求频率受限，请稍后手动处理。',1004:'MiniMax 鉴权失败，请检查国内站密钥。',
    1008:'MiniMax 余额不足，请检查账户余额。',1026:'稿件可能触发上游内容限制。',
    1039:'MiniMax 触发用量限制。',1042:'上游检测到过多不可见或非法字符。',1045:'MiniMax 并发超限。',
    2013:'MiniMax 拒绝了请求参数。',20132:'MiniMax 拒绝了音色 ID。',2014:'MiniMax 判定稿件为空。',
    2022:'MiniMax 模型不存在或当前账户无权使用。',2038:'MiniMax 音色功能不可用，请查看账户认证状态。',
    2042:'当前 MiniMax 账户无权使用该音色。',2043:'MiniMax 模型不支持该音色。',
    2045:'MiniMax 请求频率增长超限。',2046:'MiniMax 用量增长超限。',2047:'MiniMax 连接数增长超限。',
    2049:'MiniMax API Key 无效。',2053:'MiniMax 积分不足。',2054:'MiniMax 音色不存在或已过期。',
    2061:'当前 MiniMax 套餐不支持该模型。',2062:'MiniMax 套餐限流。',2067:'MiniMax 套餐额度用完。',
    2068:'当前 MiniMax 套餐等级不支持该模型。',2069:'MiniMax 模型已下线。'
  };
  if (mapped[code]) return mapped[code];
  if ([401,403].includes(status)) return 'MiniMax 鉴权或音色权限校验失败。';
  if (status===402) return 'MiniMax 账户余额不足。';
  if (status===429) return 'MiniMax 限流，请稍后手动处理。';
  return '';
}

function miniMaxRequest(env,operation,body,timeout) {
  return fetch(MINIMAX+operation,{
    method:'POST',redirect:'manual',signal:AbortSignal.timeout(timeout),
    headers:{Authorization:'Bearer '+env.MINIMAX_API_KEY,'Content-Type':'application/json'},
    body:JSON.stringify(body)
  });
}

function statusCode(body) {
  const value=body?.base_resp?.status_code;
  if(Number.isSafeInteger(value)) return value;
  if(typeof value==='string' && /^\d{1,6}$/.test(value)) return Number(value);
}

function bailianRequest(env,operation,body,timeout) {
  return fetch(BAILIAN+operation,{
    method:'POST',redirect:'manual',signal:AbortSignal.timeout(timeout),
    headers:{Authorization:'Bearer '+env.DASHSCOPE_API_KEY,'Content-Type':'application/json'},
    body:JSON.stringify(body)
  });
}

function bailianError(status) {
  return {
    400:'阿里云百炼拒绝了合成参数或稿件。',
    401:'阿里云百炼鉴权失败，请检查北京业务空间的 API Key。',
    402:'阿里云百炼余额不足。',
    403:'阿里云百炼未授权，或免费额度已经用完。',
    404:'阿里云百炼找不到接口、模型或音色。',
    429:'阿里云百炼限流，请稍后手动处理。'
  }[status]||'';
}

function bailianAudioUrl(raw) {
  const url = new URL(raw);
  if (!['http:','https:'].includes(url.protocol) || url.hostname!=='dashscope-result-bj.oss-cn-beijing.aliyuncs.com' || url.username || url.password || url.port) throw Error('audio host');
  url.protocol='https:';
  return url;
}

async function readMiniMaxSpeech(response,text) {
  if(!response.headers.get('Content-Type')?.startsWith('text/event-stream')) {
    return {body:await readJson(response,LIMIT*2+65536,false),timings:[]};
  }
  const stream=new TextDecoder().decode(await readBytes(response,LIMIT*4+524288));
  const subtitles=[];
  let final, latest;
  for(const event of stream.split(/\r?\n\r?\n/)) {
    const data=event.split(/\r?\n/).filter(line=>line.startsWith('data:')).map(line=>line.slice(5).trim()).join('\n');
    if(!data || data==='[DONE]') continue;
    const frame=JSON.parse(data);
    latest=frame;
    const code=statusCode(frame);
    if(code!==undefined && code!==0) return {body:frame,timings:[]};
    if(Array.isArray(frame.data?.subtitle)) subtitles.push(...frame.data.subtitle);
    else if(frame.data?.subtitle) subtitles.push(frame.data.subtitle);
    if(frame.data?.status===2) final=frame;
  }
  if(!final) throw Error('incomplete audio');
  return {
    body:{...final,base_resp:final.base_resp||latest?.base_resp,extra_info:final.extra_info||latest?.extra_info},
    timings:miniMaxTimings(text,subtitles)
  };
}

export class Gate {
  constructor(ctx,env) {
    this.ctx = ctx;
    this.env = env;
    this.sql = ctx.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, at INTEGER, state TEXT, audio BLOB, usage INTEGER, message TEXT)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS job_timings (id TEXT PRIMARY KEY, at INTEGER, body TEXT)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS logins (at INTEGER, ip TEXT)');
  }
  row(query,...args) { return [...this.sql.exec(query,...args)][0]; }
  audio(row) {
    const timing=row.id && this.row('SELECT body FROM job_timings WHERE id=?',row.id)?.body;
    return new Response(row.audio,{headers:{...headers,'Content-Type':'audio/mpeg','X-Usage-Characters':String(row.usage??''),...(timing?{'X-Word-Timings':timing}:{})}});
  }
  result(row) {
    if (!row) return err('服务器未找到近期任务。若此前连接中断，请先核对语音服务用量。',404,'missing');
    if (row.state==='done') return this.audio(row);
    if (row.state==='pending' && Date.now()-row.at<120000) return err('任务仍在处理。稍后点「取回结果」。',409,'pending');
    if (row.state==='failed') return err(row.message,422,'rejected');
    const detail=row.state==='unknown' && row.message ? row.message+' ' : '';
    return err(detail+'生成结果无法确认，请查看语音服务用量。同稿七天内不会再次提交。',409,'unknown');
  }
  async diagnose(now) {
    const previous=await this.ctx.storage.get('lastVoiceCheck');
    if(previous && now-previous<15000) return err('检查过于频繁，请等待 15 秒后再试。',429);
    await this.ctx.storage.put('lastVoiceCheck',now);
    if(synthesisProvider(this.env)==='cosyvoice') {
      try {
        const response=await bailianRequest(this.env,'customization',{model:'voice-enrollment',input:{action:'query_voice',voice_id:COSYVOICE_VOICE}},18000);
        if(!response.ok) return err(bailianError(response.status)||'阿里云百炼音色查询失败。',502);
        const {output}=await readJson(response,65536,false);
        if(output?.voice_id!==COSYVOICE_VOICE || output.target_model!==COSYVOICE_MODEL || output.status!=='OK') return err('阿里云百炼音色尚不可用，请在该业务空间核对音色状态。',502);
        return json({message:'阿里云百炼鉴权通过，已确认你选定的 CosyVoice 音色可用。'});
      } catch { return err('Worker 无法完成阿里云百炼音色查询。',502); }
    }
    const query=async()=>miniMaxRequest(this.env,'get_voice',{voice_type:'all'},18000);
    let response;
    try {
      // Only the read-only voice lookup may retry. Synthesis is submitted once.
      response=await query().catch(query);
    } catch(error) {
      const reason=error?.name==='TimeoutError' || error?.name==='AbortError' ? '两次查询后仍未得到响应，最后一次超时' : '两次查询后仍未得到响应，最后一次连接失败';
      return err('Worker 无法完成 MiniMax 音色查询（'+reason+'）。',502);
    }
    let body;
    try { body=await readJson(response,1_000_000,false); } catch {}
    const code=statusCode(body);
    if(!response.ok || code!==0) {
      const detail=providerError(response.status,code)||'MiniMax 音色查询返回异常。';
      return err(detail+`（HTTP ${response.status}${code===undefined?'':' / MiniMax '+code}）`,502);
    }
    const voices=[body.system_voice,body.voice_generation,body.voice_cloning].flatMap(group=>Array.isArray(group)?group:[]);
    const available=voices.some(item=>item?.voice_id===VOICE);
    return json({message:available
      ? 'MiniMax 鉴权通过，当前账户的音色列表包含指定音色。'
      : 'MiniMax 鉴权通过。列表暂未显示当前音色。新设计音色首次合成成功后才会列出。若这是刚创建的音色，可点「生成本段」，确认费用后完成首次合成。'});
  }
  async login(request,now) {
    const {password,origin,ip} = await request.json();
    this.sql.exec('DELETE FROM logins WHERE at < ?',now-900000);
    const count = this.row('SELECT count(*) AS n FROM logins WHERE ip=?',ip).n;
    if (count>=8 || this.row('SELECT count(*) AS n FROM logins').n>=100) return err('登录尝试过多，15 分钟后再试。',429);
    this.sql.exec('INSERT INTO logins VALUES (?,?)',now,ip);
    const key = await hmacKey(this.env.SESSION_SECRET);
    const expected = await crypto.subtle.sign('HMAC',key,bytes('password:'+this.env.APP_PASSWORD));
    if (!await crypto.subtle.verify('HMAC',key,expected,bytes('password:'+password))) return err('访问口令不正确。',401);
    const expires = String(now+DAY*7);
    const signature = encode(await crypto.subtle.sign('HMAC',key,bytes('session:'+expires)));
    return json({ok:true},200,{'Set-Cookie':cookie(new URL(origin),expires+'.'+signature,DAY*7/1000)});
  }
  async fetch(request) {
    const url = new URL(request.url);
    const now = Date.now();
    if (url.pathname==='/login') return this.login(request,now);
    if (url.pathname==='/diagnose') return this.diagnose(now);
    if (url.pathname==='/result') return this.result(this.row('SELECT * FROM jobs WHERE id=? AND at>=?',url.searchParams.get('key'),now-KEEP));
    const {text,settings,provider,wordVersion} = await request.json();
    if(provider!==synthesisProvider(this.env)) return err('生成服务已更新，请刷新页面后再确认费用。',409,'rejected');
    const id = await fingerprint(text,settings,provider,wordVersion);
    this.sql.exec('DELETE FROM jobs WHERE at < ?',now-KEEP);
    this.sql.exec('DELETE FROM job_timings WHERE at < ?',now-KEEP);
    const old = this.row('SELECT * FROM jobs WHERE id=?',id);
    if (old && old.state!=='failed') return this.result(old);
    if (this.row("SELECT id FROM jobs WHERE state='pending' AND at>?",now-120000)) return err('另一段仍在生成，请稍后手动处理。',429,'busy');
    this.sql.exec("INSERT OR REPLACE INTO jobs VALUES (?,?,'pending',NULL,NULL,NULL)",id,now);
    const task = provider==='cosyvoice' ? this.synthesizeCosyVoice(id,text,settings) : this.synthesize(id,text,settings,provider);
    this.ctx.waitUntil(task.then(()=>{},()=>{}));
    return task;
  }
  async synthesize(id,text,settings,provider) {
    let detail='Worker 连接 MiniMax 合成接口失败或超时。';
    try {
      const options={...payload(text,settings,provider),stream:true,subtitle_enable:true,subtitle_type:'word'};
      const response=await miniMaxRequest(this.env,'t2a_v2',options,55000);
      detail=`MiniMax 返回异常（HTTP ${response.status}）。`;
      if (response.status>=300 && response.status<400) throw Error('redirect');
      let body, timings;
      try { ({body,timings}=await readMiniMaxSpeech(response,text)); } catch {}
      const code=statusCode(body);
      if (!response.ok || code!==0) {
        const message = providerError(response.status,code);
        if (message) {
          this.sql.exec("UPDATE jobs SET state='failed', message=? WHERE id=?",message,id);
          return err(message,[1002,1039,1045,2045,2046,2047,2062].includes(code) || response.status===429 ? 429 : 422,'rejected');
        }
        if(code!==undefined) detail=`MiniMax 返回异常（HTTP ${response.status} / MiniMax ${code}）。`;
        throw Error('upstream');
      }
      detail='MiniMax 已响应，但返回的 MP3 数据为空或格式无效。';
      const hex = body.data?.audio;
      if (typeof hex!=='string' || !hex.length) throw Error('上游返回了空音频。');
      if (hex.length>LIMIT*2 || hex.length%2 || /[^0-9a-f]/i.test(hex) || (body.extra_info?.audio_format && body.extra_info.audio_format!=='mp3')) throw Error('上游返回了无效的 MP3 数据。');
      let audio;
      if (Uint8Array.fromHex) audio = Uint8Array.fromHex(hex);
      else {
        audio = new Uint8Array(hex.length/2);
        for(let i=0;i<audio.length;i++) audio[i]=Number.parseInt(hex.slice(i*2,i*2+2),16);
      }
      const tag = audio[0]===73 && audio[1]===68 && audio[2]===51;
      const sync = audio[0]===255 && (audio[1]&224)===224;
      if (!tag && !sync) throw Error('上游音频缺少 MP3 文件标记。');
      const usage = body.extra_info?.usage_characters;
      const count = Number.isSafeInteger(usage) && usage>=0 ? usage : null;
      detail='MiniMax 已返回音频，但 Worker 未能保存结果。';
      this.ctx.storage.transactionSync(()=>{
        if(timings?.length) this.sql.exec('INSERT OR REPLACE INTO job_timings VALUES (?,?,?)',id,Date.now(),JSON.stringify(timings));
        this.sql.exec("UPDATE jobs SET state='done', audio=?, usage=? WHERE id=?",audio.buffer,count,id);
      });
      return this.audio({id,audio,usage:count});
    } catch {
      this.sql.exec("UPDATE jobs SET state='unknown', message=? WHERE id=?",detail,id);
      return err(detail+' 请核对 MiniMax 用量，本工具不会自动重发。',502,'unknown');
    }
  }
  async synthesizeCosyVoice(id,text,settings) {
    let detail='Worker 连接阿里云百炼合成接口失败或超时。';
    try {
      const response=await bailianRequest(this.env,'SpeechSynthesizer',cosyVoicePayload(text,settings),55000);
      detail=`阿里云百炼返回异常（HTTP ${response.status}）。`;
      if(!response.ok) {
        const message=bailianError(response.status);
        void response.body?.cancel().catch(()=>{});
        if(!message) throw Error('upstream');
        this.sql.exec("UPDATE jobs SET state='failed', message=? WHERE id=?",message,id);
        return err(message,response.status===429?429:422,'rejected');
      }
      const body=await readJson(response,65536,false);
      detail='阿里云百炼已响应，但 Worker 无法取得有效的 MP3。';
      const audioResponse=await fetch(bailianAudioUrl(body.output?.audio?.url),{redirect:'manual',signal:AbortSignal.timeout(30000)});
      if(!audioResponse.ok) {
        void audioResponse.body?.cancel().catch(()=>{});
        throw Error('audio download');
      }
      const audio=await readBytes(audioResponse,LIMIT);
      const tag=audio[0]===73 && audio[1]===68 && audio[2]===51;
      const sync=audio[0]===255 && (audio[1]&224)===224;
      if(!tag && !sync) throw Error('mp3');
      const usage=body.usage?.characters;
      const count=Number.isSafeInteger(usage) && usage>=0 ? usage : null;
      detail='阿里云百炼已返回音频，但 Worker 未能保存结果。';
      this.sql.exec("UPDATE jobs SET state='done', audio=?, usage=? WHERE id=?",audio.buffer,count,id);
      return this.audio({audio,usage:count});
    } catch {
      this.sql.exec("UPDATE jobs SET state='unknown', message=? WHERE id=?",detail,id);
      return err(detail+' 请核对阿里云百炼用量，本工具不会自动重发。',502,'unknown');
    }
  }
}
