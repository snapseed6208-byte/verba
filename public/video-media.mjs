import {bilibiliFrame} from './video-sources.mjs';

let youtubeApi;
function loadYouTube() {
  if (globalThis.YT?.Player) return Promise.resolve(globalThis.YT);
  if (!youtubeApi) {
    youtubeApi = new Promise((resolve,reject)=>{
      const script=document.createElement('script');
      script.src='https://www.youtube.com/iframe_api';
      const finish=(error)=>{
        clearTimeout(timer);
        script.onerror=null;
        if (error) {
          script.remove();
          reject(Error('YouTube 播放器连接失败。'));
        } else resolve(globalThis.YT);
      };
      const timer=setTimeout(()=>finish(true),9000);
      globalThis.onYouTubeIframeAPIReady=()=>finish(false);
      script.onerror=()=>finish(true);
      document.head.append(script);
    }).catch(error=>{youtubeApi=null;throw error;});
  }
  return youtubeApi;
}

export function mountVideo(host,item,file,position,notify) {
  let disposed=false, player, interval, url, readyTimeout;
  const emit=(...args)=>{if(!disposed) notify(...args);};
  const adapter={
    kind:'external',ready:false,time:()=>0,duration:()=>item.duration||0,playing:()=>false,
    play:()=>{},pause:()=>{},seek:()=>{},speed:()=>{},rates:()=>[],
    dispose(){
      disposed=true;
      clearInterval(interval);
      clearTimeout(readyTimeout);
      if (player) player.destroy();
      if (adapter.video) {
        adapter.video.pause();
        adapter.video.removeAttribute('src');
        adapter.video.load();
      }
      if (url) URL.revokeObjectURL(url);
      host.replaceChildren();
    }
  };
  if (file || item.media) {
    const video=document.createElement('video');
    if (item.thumb) video.poster=item.thumb;
    video.preload='metadata';
    video.playsInline=true;
    video.disablePictureInPicture=true;
    if (file) url=URL.createObjectURL(file);
    video.src=url||item.media;
    Object.assign(adapter,{
      kind:'native',video,time:()=>video.currentTime,duration:()=>Number.isFinite(video.duration)?video.duration:(item.duration||0),
      playing:()=>!video.paused&&!video.ended,
      play:()=>video.play().catch(()=>emit('notice','浏览器暂停了自动播放，请点播放。')),
      pause:()=>video.pause(),seek:seconds=>{video.currentTime=seconds;},
      speed:rate=>{video.playbackRate=rate;},rates:()=>[.5,.75,1,1.25,1.5,2]
    });
    video.addEventListener('loadedmetadata',()=>{
      adapter.ready=true;
      if (position) adapter.seek(Math.min(position,Math.max(0,video.duration-.1)));
      emit('ready');
    });
    const frame=()=>{
      if (disposed || video.paused) return;
      emit('tick');
      if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(frame);
    };
    video.addEventListener('play',()=>{
      emit('tick');
      if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(frame);
    });
    for (const event of ['timeupdate','seeked','ended','volumechange']) video.addEventListener(event,()=>emit('tick'));
    video.addEventListener('pause',()=>emit('pause'));
    video.addEventListener('error',()=>{
      adapter.ready=false;
      emit('error','浏览器无法读取这个视频，可重新关联兼容的 MP4 或 WebM。');
    });
    video.addEventListener('click',()=>adapter.playing()?adapter.pause():adapter.play());
    host.replaceChildren(video);
  } else if (item.platform==='youtube' && item.playback==='embed') {
    adapter.kind='youtube';
    const container=document.createElement('div');
    host.replaceChildren(container);
    const fail=message=>{
      clearTimeout(readyTimeout);
      adapter.ready=false;
      emit('error',message);
    };
    loadYouTube().then(YT=>{
      if (disposed) return;
      readyTimeout=setTimeout(()=>fail('YouTube 尚未响应，可重试或打开原页。'),9000);
      player=new YT.Player(container,{
        videoId:item.videoId,playerVars:{playsinline:1,origin:location.origin,start:Math.floor(position)},
        events:{
          onReady(){
            if (disposed) return;
            clearTimeout(readyTimeout);
            adapter.ready=true;
            Object.assign(adapter,{
              time:()=>player.getCurrentTime()||0,duration:()=>player.getDuration()||item.duration||0,
              playing:()=>player.getPlayerState()===YT.PlayerState.PLAYING,
              play:()=>player.playVideo(),pause:()=>player.pauseVideo(),seek:seconds=>player.seekTo(seconds,true),
              speed:rate=>player.setPlaybackRate(rate),rates:()=>player.getAvailablePlaybackRates()||[1]
            });
            emit('ready');
            interval=setInterval(()=>emit('tick'),90);
          },
          onStateChange:event=>emit(event.data===YT.PlayerState.PAUSED?'pause':'tick'),
          onError(event){
            fail([101,150].includes(event.data)?'此视频禁止站外嵌入。可打开原页或关联有权使用的本地视频。':
              'YouTube 无法播放此视频（'+event.data+'）。请确认视频和网络状态。');
          }
        }
      });
    }).catch(error=>fail(error.message));
  } else if (item.platform==='bilibili' && item.playback==='embed') {
    adapter.kind='bilibili';
    const frame=document.createElement('iframe');
    frame.title='B 站站外播放器';
    frame.allow='fullscreen; picture-in-picture';
    frame.allowFullscreen=true;
    frame.src=bilibiliFrame(item,position);
    frame.addEventListener('error',()=>emit('error','B 站播放器未能载入，可打开原页。'));
    adapter.seek=seconds=>{frame.src=bilibiliFrame(item,seconds);};
    host.replaceChildren(frame);
  }
  return adapter;
}

export async function audioForTranscription(file) {
  if (!file || file.size>100_000_000) throw Error('请选择 100 MB 以下的本地视频，或导入已有字幕。');
  const ctx=new AudioContext();
  let decoded;
  try { decoded=await ctx.decodeAudioData(await file.arrayBuffer()); }
  catch { throw Error('浏览器无法提取此视频的音轨，请使用兼容格式或补传字幕。'); }
  finally { await ctx.close(); }
  if (decoded.duration>240) throw Error('单次支持 4 分钟以内的音轨。较长视频可补传已有字幕。');
  const offline=new OfflineAudioContext(1,Math.ceil(decoded.duration*16000),16000);
  const source=offline.createBufferSource();
  source.buffer=decoded;
  source.connect(offline.destination);
  source.start();
  const signal=(await offline.startRendering()).getChannelData(0);
  const wav=new ArrayBuffer(44+signal.length*2);
  const view=new DataView(wav);
  for (const [offset,text] of [[0,'RIFF'],[8,'WAVEfmt '],[36,'data']]) {
    for (let i=0;i<text.length;i++) view.setUint8(offset+i,text.charCodeAt(i));
  }
  for (const [offset,value] of [[4,wav.byteLength-8],[16,16],[24,16000],[28,32000],[40,signal.length*2]]) view.setUint32(offset,value,true);
  for (const [offset,value] of [[20,1],[22,1],[32,2],[34,16]]) view.setUint16(offset,value,true);
  for (let i=0;i<signal.length;i++) view.setInt16(44+i*2,Math.max(-1,Math.min(1,signal[i]))*32767,true);
  let binary='';
  const bytes=new Uint8Array(wav);
  for (let i=0;i<bytes.length;i+=0x4000) binary+=String.fromCharCode(...bytes.subarray(i,i+0x4000));
  return btoa(binary);
}
