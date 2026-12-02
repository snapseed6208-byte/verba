const rows=[
  ['Start with the one thing you want people to remember.','先想清楚你最希望大家记住哪一点。'],
  ['A complex idea often feels hard because it’s all mixed together.','复杂的想法常让人觉得难懂，因为各种信息都混在一起。'],
  ['Break it down into steps people can follow.','把它拆成别人能照着做的步骤。'],
  ['Then it becomes much easier to understand and put into practice.','这样一来，它就更容易理解，也更容易用起来。'],
  ['Give people one example they can picture.','给大家举一个能想象出来的例子。'],
  ['End by asking what they would do next.','最后问问他们接下来会怎么做。']
];

export const demo={
  id:'demo:explaining',platform:'demo',title:'怎样把复杂的想法讲清楚',duration:25.2,playback:'native',
  thumb:'/demo/study-poster.jpg',media:'/demo/study-voice.mp4',offset:0,
  cues:rows.map(([text,translation],i)=>({id:'demo:'+i,start:i*4.2,end:(i+1)*4.2,text,translation,source:'demo'}))
};

export const demoAnalysis={
  translation:rows[2][1],
  explanation:'Break it down 在这里指把复杂的事拆成更容易处理的小部分。People can follow 修饰 steps，表示这些步骤能让听众照着做。',
  groups:[{text:'Break it down',translation:'把它拆开'},{text:'into steps',translation:'分成几个步骤'},{text:'people can follow.',translation:'让人能照着做'}],
  expressions:[{quote:'Break it down',expression:'break something down',meaning:'把复杂的事拆解开',
    usage:'讲解一个概念或安排一项复杂任务时，可以用它引出几个简单的步骤。',
    example:'Let’s break the problem down into three parts.',exampleZh:'我们把这个问题拆成三个部分吧。'}]
};

export const demoWord={pos:'短语动词',phonetic:'/breɪk daʊn/',definition:'拆分、分解；也可指设备出故障。',
  meaning:'把复杂的想法拆成几个小步骤。',explanation:'这里的 it 指前面提到的复杂想法。用代词作宾语时，把它放在 break 和 down 之间，如 break it down。',example:demoAnalysis.expressions[0].example};
