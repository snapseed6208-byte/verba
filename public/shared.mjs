export const MODEL = 'speech-2.8-hd';
export const TURBO_MODEL = 'speech-2.8-turbo';
export const VOICE = 'English_expressive_narrator';
export const COSYVOICE_MODEL = 'cosyvoice-v3.5-flash';
export const COSYVOICE_VOICE = 'YOUR_COSYVOICE_VOICE_ID';
export const MAX = 900;
export const EMOTIONS = {auto:'自动', calm:'中性', happy:'高兴', sad:'悲伤', angry:'愤怒', fearful:'害怕', disgusted:'厌恶', surprised:'惊讶'};
export const AUDIO = {format:'mp3', sample_rate:32000, bitrate:128000, channel:1};
export const DEFAULTS = {speed:1, emotion:'auto'};
export const charCount = text=>Array.from(text).reduce((n,c)=>n+(/\p{Script=Han}/u.test(c)?2:1),0);
export function settingsValid(s) {
  return s && Number.isFinite(s.speed) && s.speed >= 0.5 && s.speed <= 2 && typeof s.emotion==='string' && Object.hasOwn(EMOTIONS,s.emotion);
}
export function payload(text, {speed,emotion}, provider) {
  const voice_setting = {voice_id:VOICE, speed, vol:1, pitch:0};
  if (emotion !== 'auto') voice_setting.emotion = emotion;
  return {model:provider==='minimax-turbo'?TURBO_MODEL:MODEL, text, stream:false, output_format:'hex', voice_setting, audio_setting:AUDIO};
}
export function cosyVoicePayload(text,{speed,emotion}) {
  const input={text,voice:COSYVOICE_VOICE,format:'mp3',sample_rate:24000,rate:speed,language_hints:['en']};
  if(emotion!=='auto') input.instruction='Speak with a '+emotion+' tone.';
  return {model:COSYVOICE_MODEL,input};
}
export async function fingerprint(text,s,provider,wordVersion=false) {
  const options=provider==='cosyvoice'?cosyVoicePayload(text,s):payload(text,s,provider);
  const bytes = new TextEncoder().encode(JSON.stringify(wordVersion?{...options,wordVersion:1}:options));
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)), n=>n.toString(16).padStart(2,'0')).join('');
}
export function splitDraft(raw) {
  const segmenter = new Intl.Segmenter('en',{granularity:'sentence'});
  return raw.trim().split(/\r?\n[\t ]*\r?\n(?:[\t ]*\r?\n)*/).flatMap(paragraph=>{
    const result = [];
    let chunk = '';
    let sentence = '';
    for (const {segment} of segmenter.segment(paragraph)) {
      sentence += segment;
      if (/(?:\b(?:Mr|Mrs|Ms|Dr|St|vs|etc|e\.g|i\.e)\.|\b[A-Z]\.)\s*$/i.test(sentence)) continue;
      if (chunk && (chunk+sentence).trim().length>MAX) {
        result.push(chunk.trim());
        chunk = '';
      }
      chunk += sentence;
      sentence = '';
    }
    chunk += sentence;
    if (chunk.trim()) result.push(chunk.trim());
    return result;
  }).filter(Boolean);
}

export function splitParagraphs(raw) {
  return raw.trim().split(/\r?\n[\t ]*\r?\n(?:[\t ]*\r?\n)*/).map(text=>text.trim()).filter(Boolean);
}

export function suppliedChinese(project,segment) {
  const entry=project.chinese?.[segment.id];
  return entry?.source===segment.text && typeof entry.text==='string'?entry.text:'';
}
