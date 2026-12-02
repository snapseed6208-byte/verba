import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import worker,{Gate} from '../worker.mjs';
import {DEFAULTS, VOICE, COSYVOICE_VOICE, MAX, charCount, splitDraft, fingerprint} from '../public/shared.mjs';

const origin='https://shadow.example.test';
const appPassword='example-only-local-test-password';
const generate={text:'This bag fits a 13.5-inch laptop.',settings:DEFAULTS};
const loginBody={password:appPassword};
function fixture(mock) {
  const db=new DatabaseSync(':memory:');
  const sql={exec(query,...args){
    const stmt=db.prepare(query);
    const params=args.map(arg=>arg instanceof ArrayBuffer?new Uint8Array(arg):arg);
    if(/^SELECT/i.test(query)) return stmt.all(...params);
    stmt.run(...params);
    return [];
  }};
  const env={APP_PASSWORD:appPassword,SESSION_SECRET:'example-testing-only-secret-long-enough',MINIMAX_API_KEY:'simulated-key'};
  let calls=0;
  const storage=new Map();
  const gate=new Gate({storage:{sql,get:key=>storage.get(key),put:(key,value)=>storage.set(key,value),transactionSync(fn){db.exec('BEGIN');try{fn();db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}}},waitUntil(){}},env);
  env.GATE={idFromName:()=>0,get:()=>({fetch:(url,options)=>gate.fetch(new Request(url,options))})};
  mock.method(globalThis,'fetch',()=>{calls++; return providerSuccess();});
  function send(path,data,headers={}) {
    return worker.fetch(new Request(origin+'/api/'+path,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',...headers},body:JSON.stringify(data)}),env);
  }
  async function login() {
    const r=await send('login',loginBody);
    assert.equal(r.status,200);
    assert.match(r.headers.get('Set-Cookie'),/HttpOnly; SameSite=Strict; Max-Age=604800; Secure/);
    return {Cookie:r.headers.get('Set-Cookie').split(';')[0]};
  }
  return {send,login,env,db,get calls(){return calls;}};
}
const providerSuccess=()=>Response.json({data:{audio:'fffb9020'},extra_info:{usage_characters:32,audio_format:'mp3'},base_resp:{status_code:0}});
test('百炼启用后校验服务版本、使用确认音色、保存 MP3 并保留旧任务',async({mock})=>{
  const f=fixture(mock), auth=await f.login();
  const oldKey=await fingerprint(generate.text,DEFAULTS);
  assert.equal((await f.send('generate',generate,auth)).status,200);
  f.env.DASHSCOPE_API_KEY='simulated-bailian-key';
  assert.equal((await (await f.send('session',{},auth)).json()).provider,'cosyvoice');
  assert.equal((await f.send('generate',generate,auth)).status,409);
  const audioUrl='dashscope-result-bj.oss-cn-beijing.aliyuncs.com/test.mp3';
  const mp3=Uint8Array.of(255,251,144,33);
  globalThis.fetch.mock.mockImplementation((url,options)=>{
    if(String(url)==='https://'+audioUrl) {
      assert.equal(options.headers,undefined);
      assert.equal(options.redirect,'manual');
      return new Response(mp3);
    }
    assert.match(String(url),/^https:\/\/ws-vy8pmaozbjin07zl\.cn-beijing\.maas\.aliyuncs\.com\/api\/v1\/services\/audio\/tts\//);
    assert.equal(options.headers.Authorization,'Bearer simulated-bailian-key');
    const body=JSON.parse(options.body);
    if(String(url).endsWith('/customization')) {
      assert.equal(body.input.voice_id,COSYVOICE_VOICE);
      return Response.json({output:{voice_id:COSYVOICE_VOICE,target_model:'cosyvoice-v3.5-flash',status:'OK'}});
    }
    assert.ok(String(url).endsWith('/SpeechSynthesizer'));
    assert.equal(body.input.voice,COSYVOICE_VOICE);
    assert.equal(body.input.text,generate.text);
    assert.equal(body.input.format,'mp3');
    return Response.json({output:{audio:{url:'http://'+audioUrl}},usage:{characters:32}});
  });
  assert.equal((await f.send('diagnose',{},auth)).status,200);
  const input={...generate,provider:'cosyvoice'};
  const response=await f.send('generate',input,auth);
  assert.equal(response.status,200);
  assert.equal(response.headers.get('Content-Type'),'audio/mpeg');
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()),mp3);
  const newKey=await fingerprint(generate.text,DEFAULTS,'cosyvoice');
  assert.notEqual(newKey,oldKey);
  assert.equal((await f.send('result',{key:oldKey},auth)).status,200);
  assert.equal((await f.send('result',{key:newKey},auth)).status,200);
  assert.equal((await f.send('generate',input,auth)).status,200);
  assert.equal(globalThis.fetch.mock.callCount(),4);

  f.env.TTS_PROVIDER='minimax-turbo';
  assert.equal((await (await f.send('session',{},auth)).json()).provider,'minimax-turbo');
  assert.equal((await f.send('generate',input,auth)).status,409);
  globalThis.fetch.mock.mockImplementation((url,options)=>{
    assert.equal(url,'https://api.minimax.cn/v1/t2a_v2');
    const body=JSON.parse(options.body);
    assert.equal(body.model,'speech-2.8-turbo');
    assert.equal(body.voice_setting.voice_id,VOICE);
    return providerSuccess();
  });
  const turboInput={...generate,provider:'minimax-turbo'};
  const turboKey=await fingerprint(generate.text,DEFAULTS,turboInput.provider);
  assert.notEqual(turboKey,oldKey);
  assert.notEqual(turboKey,newKey);
  assert.equal((await f.send('generate',turboInput,auth)).status,200);
  for(const key of [oldKey,newKey,turboKey]) assert.equal((await f.send('result',{key},auth)).status,200);
  assert.equal(globalThis.fetch.mock.callCount(),5);
});
test('保留原稿，长段按句分组，默认情绪参与缓存键但不发送枚举',async()=>{
  const p='This is an everyday tote. '.repeat(32)+'Ask Dr. Smith about the 13.5-inch size.';
  const parts=splitDraft(p+'\n\nAnother paragraph.');
  assert.equal(parts.join(' ').replaceAll(/\s+/g,' '),(p+' Another paragraph.').replaceAll(/\s+/g,' '));
  assert.ok(parts.join('|').includes('Dr. Smith'));
  assert.ok(parts.every(s=>s.length<=MAX));
  assert.equal(charCount('A 中!\n'),6);
  assert.notEqual(await fingerprint('Hello',DEFAULTS),await fingerprint('Hello',{speed:0.9,emotion:'auto'}));
});
test('未授权、伪造身份、跨站请求、无效输入、缺密钥均不会访问上游',async({mock})=>{
  const f=fixture(mock);
  assert.equal((await f.send('generate',generate,{'CF-Access-Authenticated-User-Email':'fake@example.test'})).status,401);
  assert.equal((await f.send('generate',generate,{Cookie:'__Host-shadowing=9999999999999.'+'x'.repeat(43)})).status,401);
  const auth=await f.login();
  assert.equal((await f.send('generate',generate,{...auth,Origin:'https://other.test'})).status,403);
  assert.equal((await f.send('generate',{...generate,text:'a'.repeat(MAX+1)},auth)).status,422);
  assert.equal((await f.send('generate',{...generate,settings:{speed:9,emotion:'whisper'}},auth)).status,422);
  delete f.env.MINIMAX_API_KEY;
  assert.equal((await f.send('generate',generate,auth)).status,503);
  assert.equal(f.calls,0);
});
test('同稿并发去重、全局并发限制、断线取回、缓存命中不出站',async({mock})=>{
  const f=fixture(mock), auth=await f.login();
  let finish;
  let hit;
  const called=new Promise(resolve=>{hit=resolve;});
  const gate=new Promise(resolve=>{finish=resolve;});
  globalThis.fetch.mock.mockImplementation(async(url,options)=>{
    assert.equal(url,'https://api.minimax.cn/v1/t2a_v2');
    assert.equal(options.redirect,'manual');
    const p=JSON.parse(options.body);
    assert.equal(p.voice_setting.voice_id,VOICE);
    assert.equal(p.voice_setting.speed,1);
    assert.equal(p.voice_setting.emotion,undefined);
    hit();
    return gate;
  });
  const original=f.send('generate',generate,auth);
  await called;
  assert.equal((await f.send('generate',generate,auth)).status,409);
  assert.equal((await f.send('generate',{...generate,text:'Another sentence.'},auth)).status,429);
  finish(providerSuccess());
  const response=await original;
  assert.equal(response.headers.get('Content-Type'),'audio/mpeg');
  assert.equal(response.headers.get('X-Usage-Characters'),'32');
  const key=await fingerprint(generate.text,DEFAULTS);
  const recovered=await f.send('result',{key},auth);
  assert.deepEqual(new Uint8Array(await recovered.arrayBuffer()),Uint8Array.of(255,251,144,32));
  assert.equal((await f.send('generate',generate,auth)).status,200);
  assert.equal(globalThis.fetch.mock.callCount(),1);
});
test('上游异常、拒绝、空音频与 MP3 格式异常得到对应状态',async({mock})=>{
  const f=fixture(mock), auth=await f.login();
  globalThis.fetch.mock.mockImplementation(()=>{throw new DOMException('timeout','TimeoutError');});
  const first=await f.send('generate',generate,auth);
  assert.equal((await first.json()).code,'unknown');
  const lookup=await f.send('result',{key:await fingerprint(generate.text,DEFAULTS)},auth);
  assert.equal(lookup.status,409);
  assert.match((await lookup.json()).error,/连接 MiniMax 合成接口失败或超时/);
  assert.equal((await f.send('generate',generate,auth)).status,409);
  assert.equal(globalThis.fetch.mock.callCount(),1);
  globalThis.fetch.mock.mockImplementation(()=>Response.json({base_resp:{status_code:1008,status_msg:'do not return upstream body'}}));
  const balance=await f.send('generate',{...generate,text:'Second.'},auth);
  const message=await balance.json();
  assert.match(message.error,/余额/);
  assert.doesNotMatch(message.error,/upstream/);
  for(const audio of ['', 'not hex','abcd']) {
    globalThis.fetch.mock.mockImplementation(()=>Response.json({base_resp:{status_code:0},data:{audio}}));
    const result=await f.send('generate',{...generate,text:'Third. '+audio},auth);
    assert.equal((await result.json()).code,'unknown');
  }
  globalThis.fetch.mock.mockImplementation(()=>new Response(null,{status:307,headers:{Location:'https://untrusted.example.test'}}));
  const redirect=await f.send('generate',{...generate,text:'Redirect check.'},auth);
  assert.equal((await redirect.json()).code,'unknown');
});
test('音色检查需要认证，只查询音色列表且不回传列表',async({mock})=>{
  const f=fixture(mock);
  assert.equal((await f.send('diagnose',{})).status,401);
  const auth=await f.login();
  globalThis.fetch.mock.mockImplementation((url,options)=>{
    assert.equal(url,'https://api.minimax.cn/v1/get_voice');
    assert.deepEqual(JSON.parse(options.body),{voice_type:'all'});
    return Response.json({base_resp:{status_code:'0'},system_voice:[{voice_id:VOICE,description:'example'}]});
  });
  const result=await f.send('diagnose',{},auth);
  assert.equal(result.status,200);
  const body=await result.text();
  assert.match(body,/包含指定音色/);
  assert.doesNotMatch(body,/private/);
  assert.ok(!body.includes(VOICE));
  assert.equal((await f.send('diagnose',{},auth)).status,429);
  assert.equal(globalThis.fetch.mock.callCount(),1);
});
test('音色查询遇到传输错误可以重试一次',async({mock})=>{
  const f=fixture(mock), auth=await f.login();
  let attempts=0;
  globalThis.fetch.mock.mockImplementation((url,options)=>{
    assert.equal(url,'https://api.minimax.cn/v1/get_voice');
    assert.deepEqual(JSON.parse(options.body),{voice_type:'all'});
    if(++attempts===1) return Promise.reject(new DOMException('timeout','TimeoutError'));
    return Promise.resolve(Response.json({base_resp:{status_code:0},voice_generation:[{voice_id:VOICE}]}));
  });
  const response=await f.send('diagnose',{},auth);
  assert.equal(response.status,200);
  assert.equal(attempts,2);
});
test('新音色不在列表时提示首次合成，仅进行只读查询',async({mock})=>{
  const f=fixture(mock), auth=await f.login();
  globalThis.fetch.mock.mockImplementation((url)=>{
    assert.equal(url,'https://api.minimax.cn/v1/get_voice');
    return Response.json({base_resp:{status_code:0},voice_generation:[]});
  });
  const response=await f.send('diagnose',{},auth);
  assert.equal(response.status,200);
  assert.match((await response.json()).message,/首次合成成功后才会列出/);
  assert.equal(globalThis.fetch.mock.callCount(),1);
});
test('登录限流仍生效，同一天可超过原生成次数和字符上限',async({mock})=>{
  const f=fixture(mock), auth=await f.login();
  for(let i=0;i<7;i++) assert.equal((await f.send('login',{password:'wrong'})).status,401);
  assert.equal((await f.send('login',loginBody)).status,429);
  f.db.exec('CREATE TABLE attempts (at INTEGER, chars INTEGER)');
  const insert=f.db.prepare('INSERT INTO attempts VALUES (?,500)');
  for(let i=0;i<80;i++) insert.run(Date.now());
  for(let i=0;i<81;i++) {
    const response=await f.send('generate',{...generate,text:`Segment ${i}: `+'a'.repeat(500)},auth);
    assert.equal(response.status,200);
  }
  assert.equal(f.calls,81);
});


test('MiniMax 逐词字幕随音频保存并可取回',async({mock})=>{
  const f=fixture(mock), auth=await f.login();
  const text="Let's look inside.";
  const timing=[{word:"Let's",time_begin:20,time_end:170},{word:'look',time_begin:180,time_end:350},{word:'inside',time_begin:410,time_end:930}];
  globalThis.fetch.mock.mockImplementation((url,options)=>{
    const body=JSON.parse(options.body);
    assert.equal(body.stream,true);
    assert.equal(body.subtitle_type,'word');
    const events=[
      {data:{status:1,audio:'fffb',subtitle:{timestamped_words:timing}},base_resp:{status_code:0}},
      {data:{status:2,audio:'fffb9020'},extra_info:{usage_characters:18},base_resp:{status_code:0}}
    ];
    return new Response(events.map(event=>'data: '+JSON.stringify(event)+'\r\n\r\n').join(''),{headers:{'Content-Type':'text/event-stream'}});
  });
  const result=await f.send('generate',{...generate,text},auth);
  assert.equal(result.status,200);
  const expected=[[0,5,20,170],[6,10,180,350],[11,17,410,930]];
  assert.deepEqual(JSON.parse(result.headers.get('X-Word-Timings')),expected);
  assert.deepEqual(new Uint8Array(await result.arrayBuffer()),Uint8Array.of(255,251,144,32));
  const recovered=await f.send('result',{key:await fingerprint(text,DEFAULTS)},auth);
  assert.deepEqual(JSON.parse(recovered.headers.get('X-Word-Timings')),expected);
  const upgraded=await f.send('generate',{...generate,text,wordVersion:true},auth);
  assert.deepEqual(JSON.parse(upgraded.headers.get('X-Word-Timings')),expected);
  assert.equal(globalThis.fetch.mock.callCount(),2);
  const upgradeKey=await fingerprint(text,DEFAULTS,'minimax',true);
  assert.equal((await f.send('result',{key:upgradeKey},auth)).status,200);
  assert.equal((await f.send('result',{key:await fingerprint(text,DEFAULTS)},auth)).status,200);
});
