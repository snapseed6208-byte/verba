export class Player {
  constructor(audio,settings,update,advance) {
    Object.assign(this,{audio,settings,update,advance});
    this.state = 'idle';
    this.excerptEnd = null;
    this.epoch = 0;
    this.audio.preservesPitch = true;
    this.audio.webkitPreservesPitch = true;
    this.audio.addEventListener('timeupdate',()=>{
      if (this.ab && this.item?.full && this.state==='playing' && this.audio.currentTime>=this.ab[1]) this.audio.currentTime=this.ab[0];
      if(!this.finishExcerpt()) this.update(this);
    });
    this.audio.addEventListener('loadedmetadata',()=>this.update(this));
    document.addEventListener('visibilitychange',()=>{ if(document.hidden) this.pause(); });
    window.addEventListener('pagehide',()=>this.pause());
  }
  stop(message='已停止') {
    this.epoch++;
    clearTimeout(this.timer);
    this.audio.onended = null;
    this.audio.onerror = null;
    this.audio.pause();
    this.audio.removeAttribute('src');
    this.audio.load();
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = null;
    this.item = null;
    this.ab = null;
    this.excerptEnd = null;
    this.state = 'idle';
    this.message = message;
    this.update(this);
  }
  start(item,sequence=false,startAt=0,endAt=null) {
    this.stop();
    this.item = item;
    this.excerptEnd = endAt;
    this.sequence = sequence;
    this.remaining = item.full ? 1 : Number(this.settings().loops);
    this.url = URL.createObjectURL(item.blob);
    this.audio.src = this.url;
    if(startAt>0) this.audio.currentTime=startAt;
    this.playAudio();
  }
  seekTo(item,seconds,endAt=null) {
    if(this.item?.id!==item.id || this.item.full) return this.start(item,false,seconds,endAt);
    clearTimeout(this.timer);
    this.excerptEnd=endAt;
    this.audio.currentTime=seconds;
    this.playAudio();
  }
  finishExcerpt() {
    if(this.state!=='playing' || this.excerptEnd===null || (!this.audio.ended && this.audio.currentTime<this.excerptEnd)) return false;
    this.excerptEnd=null;
    this.pause();
    return true;
  }
  playAudio() {
    const token = ++this.epoch;
    const url = this.url;
    this.audio.playbackRate = Number(this.settings().rate);
    this.state = 'playing';
    this.message = '播放中';
    this.audio.onended = ()=>{ if(this.epoch===token && this.audio.currentSrc===url && this.audio.ended) this.ended(); };
    this.audio.onerror = ()=>{ if(this.epoch===token && this.audio.currentSrc===url && this.audio.error) this.stop('音频无法解码，请重新导入或检查文件格式。'); };
    this.update(this);
    this.audio.play().catch(error=>{
      if (this.epoch!==token) return;
      if (error.name==='NotAllowedError' || error.name==='AbortError') {
        this.state = 'paused';
        this.message = '请点继续播放';
        this.update(this);
      } else this.stop('播放失败，请检查音频格式。');
    });
  }
  ended() {
    if(this.finishExcerpt()) return;
    if (this.ab && this.item.full) {
      this.audio.currentTime = this.ab[0];
      return this.playAudio();
    }
    const s = this.settings();
    if (!this.item.full && s.mode==='recall') {
      const gap = s.gap==='same' ? this.audio.duration/this.audio.playbackRate : Number(s.seconds);
      return this.wait(Number.isFinite(gap) ? gap*1000 : 0);
    }
    this.finishRound();
  }
  finishRound() {
    if (--this.remaining>0) {
      this.audio.currentTime=0;
      return this.playAudio();
    }
    const next = this.sequence ? this.advance(this.item.id,1) : null;
    if (next?.blob) this.start(next,true);
    else this.stop(next ? '下一段缺少音频，已停止。' : '练习完成');
  }
  wait(ms) {
    const token = ++this.epoch;
    this.deadline = performance.now()+ms;
    this.state = 'gap';
    const tick = ()=>{
      if (this.epoch!==token) return;
      const left = this.deadline-performance.now();
      if (left<=0) return this.finishRound();
      this.message = '复述留白 · '+Math.ceil(left/1000)+' 秒';
      this.update(this);
      this.timer=setTimeout(tick,Math.min(200,left));
    };
    tick();
  }
  pause() {
    if (!['playing','gap'].includes(this.state)) return;
    this.epoch++;
    clearTimeout(this.timer);
    if (this.state==='gap') this.gapLeft = Math.max(0,this.deadline-performance.now());
    this.state = this.state==='gap' ? 'gap-paused' : 'paused';
    this.audio.pause();
    this.message = this.state==='gap-paused' ? '留白已暂停' : '播放已暂停';
    this.update(this);
  }
  resume() {
    if (this.state==='gap-paused') this.wait(this.gapLeft);
    else if (this.state==='paused') this.playAudio();
  }
}
