import {readFile,writeFile,mkdir} from 'node:fs/promises';

const [source,out='public/dictionary']=process.argv.slice(2);
if (!source) throw Error('Usage: node scripts/build-video-dictionary.mjs <ECDICT CSV>');
const input=await readFile(source,'utf8');
const header='word,phonetic,definition,translation,pos,collins,oxford,tag,bnc,frq,exchange,detail,audio';
if (!input.replace(/^\uFEFF/,'').startsWith(header)) throw Error('Unexpected ECDICT columns.');
const ranked=[];
const accepted=/^[a-z][a-z'-]{0,47}$/;
const toLines=text=>text.split(/\\n|\r?\n/g).map(line=>line.trim()).filter(line=>line && !line.startsWith('[网络]'));
const digits=value=>Number(value)||Infinity;

for (const row of csvRows(input)) {
  const key=row[0]?.trim().toLowerCase();
  if (!accepted.test(key||'') || row.length!==13) continue;
  const [,ipa,definition,translation,,,oxford,tag,bnc,frq,exchange]=row;
  const senses=toLines(translation).slice(0,5).map(line=>line.slice(0,180));
  if (!senses.length || !senses.some(line=>/\p{Script=Han}/u.test(line))) continue;
  const exampleDefinition=toLines(definition)[0]?.slice(0,180)||'';
  const lemma=exchange.match(/(?:^|\/)0:([a-z'-]+)(?:\/|$)/i)?.[1]?.toLowerCase()||'';
  const level=oxford==='1'||/\b(?:gre|toefl|ielts|cet6|cet4|ky)\b/.test(tag)?0:1;
  const rank=Math.min(digits(bnc),digits(frq));
  if (rank===Infinity && level===1) continue;
  ranked.push({key,rank,level,entry:[ipa.trim().slice(0,80),senses,exampleDefinition,lemma]});
}
ranked.sort((a,b)=>a.level-b.level || a.rank-b.rank || a.key.localeCompare(b.key,'en'));
const shards=new Map(Array.from('abcdefghijklmnopqrstuvwxyz',letter=>[letter,Object.create(null)]));
let count=0;
for (const {key,entry} of ranked) {
  if (count>=60000) break;
  const shard=shards.get(key[0]);
  if (!Object.hasOwn(shard,key)) {
    shard[key]=entry;
    count++;
  }
}
await mkdir(out,{recursive:true});
for (const [letter,content] of shards) await writeFile(out+'/'+letter+'.json',JSON.stringify(content));
console.log('Wrote '+count+' English–Chinese entries in '+shards.size+' shards.');

function* csvRows(text) {
  let row=[],field='',quoted=false;
  for (let i=0;i<text.length;i++) {
    const char=text[i];
    if (char==='"' && (!field || quoted)) {
      if (quoted && text[i+1]==='"') {field+='"';i++;}
      else quoted=!quoted;
    } else if (quoted) field+=char;
    else if (char===',') {row.push(field);field='';}
    else if (char==='\n') {
      row.push(field.replace(/\r$/,''));
      yield row;
      row=[];field='';
    } else field+=char;
  }
  if (row.length || field) yield [...row,field.replace(/\r$/,'')];
}
