import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {identifyVideo,bilibiliFrame} from '../public/video-sources.mjs';
import {parseSubtitles,cueAt,activeCueAt,cueRange} from '../public/video-cues.mjs';
import {expandShortLink,ingestVideo,pronunciationForWord} from '../video-ingest.mjs';
import {videoAnalysisInput,analyzeVideo,transcribeVideo} from '../video-analysis.mjs';
import {syncVideoRecords} from '../video-sync.mjs';

test('links normalize video IDs while retaining Bilibili episode and string Douyin IDs',()=>{
  const douyin='7298145681699622182';
  assert.equal(identifyVideo('复制这条视频 https://www.iesdouyin.com/share/video/'+douyin+'/。').id,
    identifyVideo('https://www.douyin.com/video/'+douyin).id);
  assert.equal(identifyVideo('https://www.douyin.com/video/'+douyin).videoId,douyin);
  for (const link of ['https://youtu.be/M7lc1UVf-VE','https://www.youtube.com/shorts/M7lc1UVf-VE','https://youtube.com/watch?v=M7lc1UVf-VE']) {
    assert.equal(identifyVideo(link).id,'youtube:M7lc1UVf-VE');
  }
  assert.notEqual(identifyVideo('https://www.bilibili.com/video/BV1GJ411x7h7/').id,identifyVideo('https://www.bilibili.com/video/BV1GJ411x7h7/?p=2').id);
  assert.throws(()=>identifyVideo('https://www.douyin.com/note/7298145681699622182'),/图文/);
  assert.throws(()=>identifyVideo('https://www.douyin.com/user/a'),/账号主页/);
});

test('expands Douyin and Bilibili redirects only through official HTTPS hosts',async()=>{
  const start=identifyVideo('https://v.douyin.com/demo/');
  const feeds=[
    [start,'https://www.iesdouyin.com/share/video/7298145681699622182/','douyin:7298145681699622182'],
    [identifyVideo('https://b23.tv/demo'),'https://www.bilibili.com/video/BV1GJ411x7h7/?p=2','bilibili:BV1GJ411x7h7:2']
  ];
  for (const [item,target,id] of feeds) {
    const requests=[];
    const result=await expandShortLink(item,async (url,options)=>{
      requests.push(url);
      assert.equal(options.redirect,'manual');
      return new Response(null,{status:302,headers:{Location:target}});
    });
    assert.equal(result.id,id);
    assert.equal(result.original,item.original);
    assert.deepEqual(requests,[item.original]);
  }
  for (const destination of ['https://www.douyin.com.invalid/video/7298145681699622182','http://www.douyin.com','https://127.0.0.1/test']) {
    let requests=0;
    await assert.rejects(expandShortLink(start,async ()=>{
      requests++;
      return new Response(null,{status:302,headers:{Location:destination}});
    }),/不受支持/);
    assert.equal(requests,1);
  }
  await assert.rejects(expandShortLink(start,async()=>new Response(null,{status:429})),/拒绝/);
  await assert.rejects(expandShortLink(start,async()=>new Response(null,{status:404})),/失效/);
});

test('Bilibili metadata pairs the requested CID and only accepts available English captions',async()=>{
  const link='https://www.bilibili.com/video/BV1GJ411x7h7/?p=2';
  const responses=[
    {code:0,data:{title:'A lesson',pages:[{page:1,cid:123},{page:2,cid:456,part:'Part 2',duration:60}],pic:'http://i0.hdslb.com/bfs/archive/example.jpg'}},
    {data:{subtitle:{subtitles:[{lan:'zh-CN'},{lan:'en-US',subtitle_url:'//aisubtitle.hdslb.com/track.json'}]}}},
    {body:[{from:2,to:3.5,content:'Watch this sentence.'}]}
  ];
  const requests=[];
  const result=await ingestVideo(link,async url=>{requests.push(String(url));return Response.json(responses.shift());});
  assert.equal(result.cid,'456');
  assert.equal(result.title,'A lesson / Part 2');
  assert.match(requests[1],/cid=456/);
  const params=new URL(bilibiliFrame(result,9.9)).searchParams;
  assert.equal(params.get('t'),'9');
  assert.equal(params.get('cid'),'456');
  assert.equal(params.get('p'),'2');
  assert.equal(result.cues[0].text,'Watch this sentence.');
});

test('SRT/VTT preserve timings, original text and optional speakers while offsets affect playback only',()=>{
  const srt=parseSubtitles('\uFEFF1\r\n00:00:01,000 --> 00:00:03,000\r\nBreak it down.\r\n把它拆开。\r\n');
  assert.equal(srt[0].translation,'把它拆开。');
  assert.equal(srt[0].raw,'Break it down.\n把它拆开。');
  const vtt=parseSubtitles('WEBVTT\n\nNOTE example\nignore\n\n00:01.500 --> 00:03.000 line:50%\n<v Sam>Pick it up.\n\n00:03.000 --> 00:05.000\nTry again.');
  assert.equal(vtt[0].speaker,'Sam');
  assert.equal(vtt[0].text,'Pick it up.');
  assert.equal(cueAt(vtt,3.1,.2),0);
  assert.equal(cueAt(vtt,3.3,.2),1);
  assert.deepEqual(cueRange(vtt[0],-2),[0,1]);
  assert.equal(cueRange(vtt[0],-4),null);
  assert.equal(vtt[0].start,1.5);
  assert.throws(()=>parseSubtitles('WEBVTT\n\n00:01.500 --> 00:03.000\n纯中文'),/英文字幕/);
});

test('AI analysis keeps reliable translation, filters unanchored expressions and does not rewrite source timing',async()=>{
  const cue={id:'A',start:1,end:4,text:'Break it down into steps people can follow.',translation:'把它拆成别人能照着做的步骤。'};
  const input=videoAnalysisInput({kind:'sentence',cue,context:[{...cue,id:'B',text:'Context',start:90,end:91}]});
  assert.deepEqual(input.context,[]);
  let received;
  const result=await analyzeVideo({run:async (_,options)=>{
    received=options.messages;
    return {response:JSON.stringify({translation:'另一种译文。',explanation:'把复杂的事拆成小部分。',groups:[{text:'Rewrite the line'}],
      expressions:[{quote:'Break it down',expression:'break something down',meaning:'拆解',example:'Break the project down into three parts.'},
        {quote:'figure out',expression:'figure out',meaning:'弄明白',example:'We can figure out the problem.'}]})};
  }},input);
  assert.equal(result.translation,cue.translation);
  assert.equal(result.expressions.length,1);
  assert.deepEqual(result.groups,[]);
  assert.equal(JSON.parse(received[1].content).cue.start,1);
  assert.equal(videoAnalysisInput({kind:'word',cue,term:'outside'}),null);
  const cues=await transcribeVideo({run:async()=>({segments:[{start:3.25,end:7,text:'Learn through context.'}]})},'fixture');
  assert.equal(cues[0].start,3.25);
});

test('video sync keeps position records independent and preserves later updates',async()=>{
  const db=new DatabaseSync(':memory:');
  const sql={exec(sql,...args){return db.prepare(sql).all(...args);}};
  const id='douyin:7298145681699622182', stamp=Date.now();
  const send=(type,record)=>syncVideoRecords(sql,'video-record',{type,record}).json();
  const read=type=>syncVideoRecords(sql,'video-record',{type,id,read:true}).json();
  const entry={id,platform:'douyin',canonical:'https://www.douyin.com/video/7298145681699622182',cues:[],updatedAt:stamp};
  assert.equal((await send('entry',entry)).ok,true);
  await send('position',{id,updatedAt:stamp,at:15,selected:'cue-A'});
  await send('position',{id,updatedAt:stamp-1,at:1,selected:'old'});
  assert.equal((await read('entry')).record.platform,'douyin');
  assert.equal((await read('position')).record.at,15);
  const index=await syncVideoRecords(sql,'video-index',{records:[]}).json();
  assert.equal(index.pull.length,2);
  db.close();
});

test('pronunciation links to the public recording and its original source page',async()=>{
  const pronunciation=await pronunciationForWord('Break',async url=>{
    assert.match(url,/commons\.wikimedia\.org.*En-us-break/);
    return Response.json({query:{pages:[{imageinfo:[{mime:'audio/ogg',
      url:'https://upload.wikimedia.org/wikipedia/commons/e/e6/En-us-break.ogg?extra=1',
      descriptionurl:'https://commons.wikimedia.org/wiki/File:En-us-break.ogg'}]}]}});
  });
  assert.match(pronunciation.audio,/En-us-break\.ogg$/);
  assert.match(pronunciation.credit,/\/wiki\/File:/);
  assert.equal(await pronunciationForWord('../../wrong',()=>{throw Error('Unexpected network request');}),null);
});

test('playback highlights cue times including overlap and leaves silent gaps unhighlighted',()=>{
  const cues=[{start:1,end:5},{start:2,end:3},{start:6,end:7}];
  assert.equal(activeCueAt(cues,0.9),-1);
  assert.equal(activeCueAt(cues,2.5),1);
  assert.equal(activeCueAt(cues,3.5),0);
  assert.equal(activeCueAt(cues,5),-1);
  assert.equal(activeCueAt(cues,6.2,.4),-1);
  assert.equal(activeCueAt(cues,6.4,.4),2);
  assert.equal(activeCueAt(cues,7.4,.4),-1);
});

test('WebVTT provides word highlighting only with valid individual timing markers',()=>{
  const [timed]=parseSubtitles('WEBVTT\n\n00:01.000 --> 00:03.000\n<v Sam>Make <00:01.350>it <00:01.600>clear.');
  assert.equal(timed.text,'Make it clear.');
  assert.deepEqual(timed.words,[[0,4,1000,1350],[5,7,1350,1600],[8,13,1600,3000]]);
  const [grouped]=parseSubtitles('WEBVTT\n\n00:01.000 --> 00:03.000\nMake it <00:01.600>clear.');
  assert.equal(grouped.words,undefined);
  const [srt]=parseSubtitles('1\n00:00:01,000 --> 00:00:03,000\nMake it clear.');
  assert.equal(srt.words,undefined);
});
