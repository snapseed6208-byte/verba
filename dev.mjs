import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import worker from './worker.mjs';

const port = Number(process.env.SHADOWING_PREVIEW_PORT || 8790);
const base = 'http://127.0.0.1:'+port;
const assets = Object.fromEntries(['video-study.html','video-study.css','workspace-navigation.css','video-study.mjs','video-sources.mjs','video-cues.mjs','video-media.mjs','video-storage.mjs','video-demo.mjs','video-dictionary.mjs','recording-mic.mjs','demo/study-poster.jpg','demo/study-voice.mp4','style.css','app.mjs','shared.mjs','reading.mjs','reading-notes.mjs','categories.mjs','player.mjs','storage.mjs','sync.mjs','sync-merge.mjs','manifest.webmanifest','sw.js','icons/app-192.png','icons/app-512.png','icons/apple-touch.png'].map(file=>['/'+file,file]));
assets['/']='index.html';
assets['/video-study']='video-study.html';
const types = {html:'text/html; charset=utf-8',css:'text/css; charset=utf-8',mjs:'text/javascript; charset=utf-8',js:'text/javascript; charset=utf-8',webmanifest:'application/manifest+json',png:'image/png',jpg:'image/jpeg',mp4:'video/mp4',json:'application/json; charset=utf-8',txt:'text/plain; charset=utf-8'};
const env = {ASSETS:{async fetch(request) {
  const path = new URL(request.url).pathname;
  const dictionary=/^\/dictionary\/(?:[a-z]\.json|LICENSE\.txt)$/.test(path);
  if (!dictionary && !Object.hasOwn(assets,path)) return new Response(null,{status:404});
  const file = dictionary?path.slice(1):assets[path], extension=file.split('.').at(-1);
  const data=await readFile(new URL('./public/'+file,import.meta.url));
  const headers={'Content-Type':types[extension],'Content-Length':data.length};
  if (extension==='mp4') {
    headers['Accept-Ranges']='bytes';
    const range=request.headers.get('Range')?.match(/^bytes=(\d+)-(\d*)$/);
    if (range) {
      const start=Number(range[1]),end=Math.min(data.length-1,range[2]?Number(range[2]):data.length-1);
      if (start>end) return new Response(null,{status:416,headers:{'Content-Range':'bytes */'+data.length}});
      return new Response(data.subarray(start,end+1),{status:206,headers:{...headers,
        'Content-Length':end-start+1,'Content-Range':'bytes '+start+'-'+end+'/'+data.length}});
    }
  }
  return new Response(data,{headers});
}}};
createServer(async (incoming,outgoing)=>{
  try {
    if(!incoming.url.startsWith('/') || incoming.url.startsWith('//') || incoming.headers.host!=='127.0.0.1:'+port) {
      outgoing.writeHead(400).end();
      return;
    }
    const method=incoming.method;
    const request=new Request(base+incoming.url,{
      method,headers:incoming.headers,
      ...(!['GET','HEAD'].includes(method)?{body:incoming,duplex:'half'}:{})
    });
    const response=await worker.fetch(request,env);
    outgoing.writeHead(response.status,Object.fromEntries(response.headers));
    outgoing.end(method==='HEAD'?undefined:Buffer.from(await response.arrayBuffer()));
  } catch { outgoing.writeHead(500).end(); }
}).listen(port,'127.0.0.1',()=>console.log('导入练习预览 '+base));
