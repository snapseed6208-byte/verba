function ordered(value) {
  if(Array.isArray(value)) return value.map(ordered);
  if(!value || typeof value!=='object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(key=>[key,ordered(value[key])]));
}

export function projectSignature(project) {
  if(!project) return '';
  const {updatedAt,cloudAudioKeys,...content}=project;
  if(!content.categoryManual) {
    delete content.categoryId;
    delete content.categoryEditedAt;
  }
  return JSON.stringify(ordered(content));
}

const groups=[
  ['title'], ['categoryId','categoryManual','categoryEditedAt'], ['disposition'],
  ['practice'], ['lastSegment','lastPracticedAt'], ['chinese'], ['draft','applied','segments','settings','full','pending','generated']
];
const view=(project,keys)=>JSON.stringify(ordered(keys.map(key=>project?.[key])));
function applyGroup(target,source,keys) {
  for(const key of keys) {
    if(source?.[key]===undefined) delete target[key];
    else target[key]=source[key];
  }
}
export function reconcileProject(local,remote,baselineSignature) {
  if(!local || projectSignature(local)===projectSignature(remote)) return {project:remote,copy:false};
  let baseline=null;
  try { baseline=JSON.parse(baselineSignature||'null'); } catch {}
  const project={...remote};
  let copy=false;
  for(const keys of groups) {
    const [type]=keys;
    const category=type==='categoryId';
    const localValue=view(category&&!local.categoryManual?null:local,keys);
    const remoteValue=view(category&&!remote.categoryManual?null:remote,keys);
    if(localValue===remoteValue) continue;
    const baselineValue=view(category&&!baseline?.categoryManual?null:baseline,keys);
    if(baseline && localValue===baselineValue) continue;
    if(baseline && remoteValue===baselineValue) {
      applyGroup(project,local,keys);
      continue;
    }
    if(category) {
      if(local.categoryManual && (!remote.categoryManual || (local.categoryEditedAt||0)>(remote.categoryEditedAt||0))) applyGroup(project,local,keys);
      continue;
    }
    if(type==='practice' || type==='lastSegment') {
      const time=type==='lastSegment'?'lastPracticedAt':'updatedAt';
      if((local[time]||local.updatedAt||0)>(remote[time]||remote.updatedAt||0)) applyGroup(project,local,keys);
      continue;
    }
    copy=true;
  }
  if(projectSignature(project)!==projectSignature(remote)) project.updatedAt=Math.max(local.updatedAt||0,remote.updatedAt||0);
  return {project,copy};
}
