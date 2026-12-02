const shards=new Map();

export function dictionaryTerm(term) {
  return term.trim().toLowerCase().replaceAll('’',"'");
}

async function loadShard(key) {
  const letter=key[0];
  if (!shards.has(letter)) {
    const work=fetch('/dictionary/'+letter+'.json').then(response=>{
      if (!response.ok) throw Error('Dictionary unavailable');
      return response.json();
    }).catch(error=>{shards.delete(letter);throw error;});
    shards.set(letter,work);
  }
  return shards.get(letter);
}

export async function localDefinition(input) {
  const key=dictionaryTerm(input);
  if (!/^[a-z][a-z'-]{0,47}$/.test(key)) return null;
  const data=await loadShard(key);
  if (!Object.hasOwn(data,key)) return null;
  const [phonetic,senses,definition,form]=data[key];
  const base=form && form!==key?await loadShard(form).catch(()=>null):null;
  const baseEntry=base && Object.hasOwn(base,form)?base[form]:null;
  return {phonetic,definition,form,senses:baseEntry?.[1]||senses};
}
