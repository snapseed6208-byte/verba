import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mergeCategories,suggestCategory} from '../public/categories.mjs';
import {activeWord,miniMaxTimings,wholeWordTimings,sentenceAt,sentences,chineseSentences,alignmentRows,readingGroups} from '../public/reading.mjs';

test('完整意思可以由两句英文对应一个中文句子，旧译文保持整段',()=>{
  const en='It is not about a perfect start. It’s about finding a place to begin.';
  const zh='重点是先找到一个起点，不必追求完美开局。';
  const lines=[...sentences(en)];
  const english=[lines.map(row=>row.segment),['Keep going.']];
  const chinese=chineseSentences(zh+'\n\n继续做下去。');
  const rows=alignmentRows(english,chinese,[[[2,1,false]],[[1,1,false]]]);
  assert.deepEqual(rows[0],[{start:0,end:2,en,zh,review:false}]);
  assert.equal(rows[1][0].zh,'继续做下去。');
  assert.deepEqual(readingGroups(lines,{text:zh}),[{start:0,end:2,zh}]);
  assert.deepEqual(readingGroups(lines,{groups:rows[0]}),rows[0]);
  assert.deepEqual(readingGroups(lines),[{start:0,end:2,zh:''}]);
  assert.throws(()=>alignmentRows(english,chinese,[[[3,1,false]],[[1,1,false]]]));
  assert.throws(()=>alignmentRows(english,chinese,[[[2,0,true]],[[1,1,false]]]));
});

test('旧整段中文和过宽的历史配对都不能把英文粘成一组',()=>{
  const text='My routine was slipping. I stayed up too late. I had assignments to finish. But instead of starting, I kept thinking about everything at once. I felt overwhelmed.';
  const lines=[...sentences(text)];
  const zh='旧稿只保存了整段中文。';
  const expected=[[0,1],[1,2],[2,4],[4,5]];
  for(const entry of [{text:zh},{text:zh,groups:[{start:0,end:5,zh}]}]){
    const groups=readingGroups(lines,entry);
    assert.deepEqual(groups.map(({start,end})=>[start,end]),expected);
    assert.ok(groups.every(group=>group.zh==='' && group.contextZh===zh));
  }
  assert.throws(()=>alignmentRows([lines.map(line=>line.segment)],[zh],[[[3,1,true],[2,0,true]]]));
});

test('跟读光标按媒体时间定位，停顿和间隙不点亮',()=>{
  const cues=miniMaxTimings("Let's look inside.",[{timestamped_words:[
    {word:'Let’s',time_begin:20,time_end:170},{word:'look',time_begin:180,time_end:350},{word:'inside',time_begin:410,time_end:930}
  ]}]);
  assert.equal(activeWord(cues,0.411),2);
  assert.equal(activeWord(cues,0.36),-1);
  assert.equal(activeWord(cues,0.025),0);
  assert.equal(activeWord(cues,0.930),-1);
});

test('按原稿合并音节、缩写和连字符，同一词只有一个点击区域',()=>{
  const text='We’re looking inside a zip-top bag.';
  const fragments=[
    [0,2,20,70],[2,5,70,160],[6,10,180,300],[10,13,300,400],
    [14,16,450,520],[16,20,520,700],[21,22,740,800],
    [23,26,830,900],[27,30,900,980],[31,35,1040,1250]
  ];
  const words=wholeWordTimings(text,fragments);
  assert.deepEqual(words.map(([start,end])=>text.slice(start,end)),['We’re','looking','inside','a','zip-top','bag']);
  assert.deepEqual(words[2],[14,20,450,700]);
  assert.equal(activeWord(words,0.455),2);
  assert.equal(activeWord(words,0.521),2);
  assert.deepEqual(wholeWordTimings(text,words),words);
});

test('自动归类英文稿，重命名或删除时保留分类 ID',()=>{
  assert.equal(suggestCategory('',"If you're just joining us, welcome!"),'live');
  assert.equal(suggestCategory('Daily journal','I walked to the library.'),'daily');
  const live={id:'live',name:'Live scripts',changed:10};
  const removed={...live,name:'',changed:12};
  assert.deepEqual(mergeCategories([live],[removed])[0],removed);
  assert.deepEqual(mergeCategories([removed],[live])[0],removed);
});
test('重听按当前句的首尾时间定位，旧音频可按段重听',()=>{
  const text='First sentence. The next one.';
  const cues=[[0,5,0,180],[6,14,200,650],[16,19,900,1020],[20,24,1060,1250],[25,28,1300,1510]];
  assert.deepEqual(sentenceAt(text,cues,0.4),[0,.65]);
  assert.deepEqual(sentenceAt(text,cues,0.8),[0,.65]);
  assert.deepEqual(sentenceAt(text,cues,1.09),[.9,1.51]);
  assert.equal(sentenceAt(text,[],0),null);
});
