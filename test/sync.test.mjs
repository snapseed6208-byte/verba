import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {SyncStore} from '../sync-store.mjs';
import worker from '../worker.mjs';

test('sync rejects anonymous clients before opening the storage binding',async()=>{
  for(const route of ['list','segment-notes','align-reading']) {
    const response=await worker.fetch(new Request('https://practice.example/api/sync/'+route,{
      method:'POST',headers:{Origin:'https://practice.example'}
    }),{SYNC:{idFromName(){throw Error('Must not open storage');}}});
    assert.equal(response.status,401);
  }
});

test('bilingual alignment returns only a validated plan and group notes keep more than two phrases',async()=>{
  const db=new DatabaseSync(':memory:');
  const sql={exec(query,...params){
    const statement=db.prepare(query);
    if(/^SELECT/i.test(query)) return statement.all(...params);
    statement.run(...params);
    return [];
  }};
  const phrase={expression:'get back on track',meaning:'找回节奏',example:'I am getting back on track.'};
  let plan=[[[2,1,false]]];
  const sync=new SyncStore({storage:{sql}},{AI:{async run(_model,input){
    const task=input.messages[0].content;
    if(task.includes('禁止跨音频段落')) return {response:{plan}};
    assert.match(task,/条数以实际价值为准/);
    return {response:{phrases:[phrase,{...phrase,expression:'build on a win'},{...phrase,expression:'set things in motion'},{...phrase,expression:'Start over'},phrase]}};
  }}});
  const send=(route,body)=>sync.fetch(new Request('https://internal/api/sync/'+route,{method:'POST',body:JSON.stringify(body)}));
  const fixture={english:[['First. ','Second.']],chinese:['这两句要一起看。']};
  assert.deepEqual(await (await send('align-reading',fixture)).json(),{plan});
  plan=[[[1,1,false]]];
  assert.equal((await send('align-reading',fixture)).status,503);
  const result=await (await send('segment-notes',{text:'First. Second.',group:true,phrasesOnly:true})).json();
  assert.equal(result.phrases.length,3);
  assert.equal(Object.hasOwn(result,'translation'),false);
  db.close();
});

test('segment notes generate once across devices and do not reuse outdated text',async()=>{
  const db=new DatabaseSync(':memory:');
  const sql={exec(query,...params){
    const statement=db.prepare(query);
    if(/^SELECT/i.test(query)) return statement.all(...params);
    statement.run(...params);
    return [];
  }};
  let calls=0;
  const store=new SyncStore({storage:{sql}},{AI:{async run(_model,input){
    calls++;
    assert.match(input.messages[0].content,/现实中和人说话|唯一字段为 phrases/);
    return {choices:[{message:{content:JSON.stringify({
      translation:'我给你看看里面。',
      phrases:[{expression:'let me show you',meaning:'我给你看看',example:'Let me show you the pocket.'}]
    })}}]};
  }}});
  const send=(text,device=store,phrasesOnly=false)=>device.fetch(new Request('https://internal/api/sync/segment-notes',{
    method:'POST',body:JSON.stringify({text,phrasesOnly})
  }));
  const results=await Promise.all([send('Let me show you inside.'),send('Let me show you inside.')]);
  const [first,second]=await Promise.all(results.map(result=>result.json()));
  assert.equal(first.translation,'我给你看看里面。');
  assert.equal(first.phrases.length,1);
  assert.deepEqual(first,second);
  assert.deepEqual(await (await send('Let me show you inside.',new SyncStore({storage:{sql}}))).json(),first);
  assert.equal(calls,1);
  await send('Let me show you the lining.');
  assert.equal(calls,2);
  const phraseResult=await send('Thanks for stopping by!',store,true);
  assert.equal(phraseResult.ok,true);
  assert.deepEqual(Object.keys(await phraseResult.json()),['phrases']);
  assert.equal(calls,3);
  await send('Thanks for stopping by!',store,true);
  assert.equal(calls,3);
  await send('Thanks for stopping by!');
  assert.equal(calls,4);
  assert.equal((await send('  ')).status,422);
  db.close();
});

test('confirmed Chinese syncs independently and never follows changed English',async()=>{
  const {projectSignature,reconcileProject}=await import('../public/sync-merge.mjs');
  const {splitParagraphs,suppliedChinese}=await import('../public/shared.mjs');
  assert.deepEqual(splitParagraphs('第一段\r\n接着说\r\n\t\r\n第二段'),['第一段\r\n接着说','第二段']);
  const segment={id:'one',text:'Welcome!',key:'old'};
  const base={id:'draft',segments:[segment]};
  const desktop={...base,chinese:{one:{source:segment.text,text:'欢迎你们！'}}};
  const phone={...base,segments:[{...segment,key:'new'}]};
  const merged=reconcileProject(phone,desktop,projectSignature(base));
  assert.equal(merged.copy,false);
  assert.equal(merged.project.segments[0].key,'new');
  assert.equal(suppliedChinese(merged.project,merged.project.segments[0]),'欢迎你们！');
  assert.equal(suppliedChinese(merged.project,{...segment,text:'Goodbye!'}),'');
});

test('sync keeps audio intact and rejects conflicting revisions',async()=>{
  const db=new DatabaseSync(':memory:');
  const sql={exec(query,...params){
    const stmt=db.prepare(query);
    if(/^SELECT/i.test(query)) return stmt.all(...params);
    stmt.run(...params.map(arg=>arg instanceof ArrayBuffer?new Uint8Array(arg):arg));
    return [];
  }};
  const sync=new SyncStore({storage:{sql}});
  const id='628a6735-6f67-46b6-843d-d5d7b512d036';
  const key='local-'+id;
  const send=(route,key,body,part)=>sync.fetch(new Request('https://internal/api/sync/'+route,{
    method:'POST',headers:{'X-Sync-Id':key,'X-Sync-Part':String(part)},
    body:body instanceof Uint8Array?body:body===undefined?undefined:JSON.stringify(body)
  }));
  const draft={project:{id,draft:'First',categoryId:'live'},base:0,audioKeys:[key]};
  const group={id:'live',name:'直播话术',changed:20};
  assert.deepEqual((await (await send('categories','',[group])).json())[0],group);
  assert.deepEqual((await (await send('categories','',[{...group,name:'旧名称',changed:19}])).json())[0],group);
  assert.equal((await send('put-project',id,draft)).status,422);
  assert.equal((await send('start-audio',key,{size:4,mime:'audio/mpeg',extension:'mp3',timings:[[0,5,0,1000]]})).status,200);
  assert.equal((await send('put-part',key,Uint8Array.of(1,2,3),0)).status,400);
  assert.equal((await send('put-part',key,Uint8Array.of(255,251,144,32),0)).status,200);
  assert.equal((await (await send('put-project',id,draft)).json()).revision,1);
  assert.equal((await (await send('put-project',id,draft)).json()).revision,1);
  assert.equal((await send('put-project',id,{...draft,project:{id,draft:'Overwritten'}})).status,409);
  assert.equal((await (await send('get-project',id)).json()).body.project.draft,'First');
  assert.deepEqual((await (await send('get-audio',key)).json()).timings,[[0,5,0,1000]]);
  assert.equal((await (await send('get-project',id)).json()).body.project.categoryId,'live');
  assert.deepEqual(new Uint8Array(await (await send('get-part',key,undefined,0)).arrayBuffer()),Uint8Array.of(255,251,144,32));
  db.close();
});

test('sync merges category changes and practice progress without a duplicate draft',async()=>{
  const {projectSignature,reconcileProject}=await import('../public/sync-merge.mjs');
  const base={id:'draft',title:'One',draft:'Original text',categoryId:'live',practice:{rate:'1'},lastSegment:null};
  assert.equal(projectSignature(base),projectSignature({categoryId:'daily',...Object.fromEntries(Object.entries(base).filter(([key])=>key!=='categoryId'))}));
  const desktop={...base,categoryId:'daily',categoryManual:true,categoryEditedAt:50};
  const phone={...base,practice:{rate:'0.8'},lastSegment:'part-2'};
  const merged=reconcileProject(phone,desktop,projectSignature(base));
  assert.equal(merged.copy,false);
  assert.equal(merged.project.categoryId,'daily');
  assert.equal(merged.project.practice.rate,'0.8');
  assert.equal(merged.project.lastSegment,'part-2');
  for(const value of [
    reconcileProject({...desktop,categoryId:'live',categoryEditedAt:40},desktop,projectSignature(base)),
    reconcileProject(desktop,phone,'')
  ]) assert.equal(value.project.categoryId,'daily');
});

test('sync keeps local text as a copy only when both devices changed the same content',async()=>{
  const {projectSignature,reconcileProject}=await import('../public/sync-merge.mjs');
  const base={id:'one',draft:'base'};
  const local={...base,draft:'phone'};
  const remote={...base,draft:'computer'};
  assert.deepEqual(reconcileProject(local,remote,projectSignature(base)),{project:remote,copy:true});
  const independent=reconcileProject(local,{...base,disposition:'archived'},projectSignature(base));
  assert.equal(independent.project.draft,'phone');
  assert.equal(independent.project.disposition,'archived');
  assert.equal(independent.copy,false);
});
