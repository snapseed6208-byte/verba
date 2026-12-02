import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Player} from '../public/player.mjs';

class Media extends EventTarget {
  currentTime=0;
  duration=10;
  calls=0;
  get currentSrc(){return this.src;}
  load(){}
  pause(){}
  removeAttribute(){this.src='';}
  play(){this.calls++;this.ended=false;return Promise.resolve();}
  finish(){this.ended=true;this.onended?.();}
}
test('播放保持单实例，3 次循环后进入下一段',()=>{
  globalThis.document=new EventTarget();
  globalThis.window=new EventTarget();
  const audio=new Media();
  const entry={id:'one',blob:new Blob(['x'])}, next={...entry,id:'two'};
  const settings={rate:'0.8',loops:'3',mode:'shadow'};
  const player=new Player(audio,()=>settings,()=>{},id=>id==='one'?next:null);
  player.start(entry,true);
  const stale=audio.onended;
  audio.finish();
  audio.finish();
  assert.equal(player.item.id,'one');
  audio.finish();
  assert.equal(player.item.id,'two');
  stale();
  assert.equal(audio.calls,4);
  assert.equal(audio.playbackRate,0.8);
  player.stop();
});
test('降速留白、暂停继续、切段后清掉旧计时器',async()=>{
  globalThis.document=new EventTarget();
  globalThis.window=new EventTarget();
  const audio=new Media();
  const entry={id:'one',blob:new Blob(['x'])}, next={...entry,id:'two'};
  const settings={rate:'0.8',loops:'1',mode:'recall',gap:'same'};
  const player=new Player(audio,()=>settings,()=>{},()=>next);
  player.start(entry,true);
  audio.finish();
  assert.ok(player.deadline-performance.now()>12400);
  player.pause();
  assert.equal(player.state,'gap-paused');
  player.resume();
  assert.equal(player.state,'gap');
  player.stop();
  settings.gap='custom';
  settings.seconds=0.025;
  player.start(entry,true);
  audio.finish();
  player.start(next);
  await new Promise(resolve=>setTimeout(resolve,65));
  assert.equal(player.item.id,'two');
  assert.equal(audio.calls,3);
  player.stop();
});


test('点词可从词首开播，并保留播放速度',()=>{
  globalThis.document=new EventTarget();
  globalThis.window=new EventTarget();
  const audio=new Media(), entry={id:'words',blob:new Blob(['x'])};
  const player=new Player(audio,()=>({rate:'0.8',loops:'2'}),()=>{},()=>null);
  player.seekTo(entry,2.4);
  assert.equal(audio.currentTime,2.4);
  player.pause();
  player.seekTo(entry,0.6);
  assert.equal(player.state,'playing');
  assert.equal(audio.currentTime,0.6);
  assert.equal(audio.playbackRate,0.8);
  player.stop();
});
test('重听到句尾暂停，不推进到下一段',()=>{
  globalThis.document=new EventTarget();
  globalThis.window=new EventTarget();
  const audio=new Media();
  let moved=false;
  const player=new Player(audio,()=>({rate:'1',loops:'3',mode:'shadow'}),()=>{},()=>{moved=true;});
  player.start({id:'one',blob:new Blob(['x'])},true,0.7,1.4);
  assert.equal(audio.currentTime,.7);
  audio.currentTime=1.4;
  audio.dispatchEvent(new Event('timeupdate'));
  assert.equal(player.state,'paused');
  assert.equal(player.remaining,3);
  assert.equal(moved,false);
  player.resume();
  assert.equal(player.state,'playing');
  player.stop();
});
