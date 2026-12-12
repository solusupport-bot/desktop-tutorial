const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'), path=require('node:path'), vm=require('node:vm');
const read=p=>fs.readFileSync(path.join(__dirname,'..',p),'utf8');
const {rankByLeastRecentlyUsed}=require('../lib/scheduler/topic_rotation');
async function simulate(platform, names, recent=[]) {
  const seen=[];
  const history=recent.map(topic=>({topic,at:new Date().toISOString(),source:platform+'-fill'}));
  const mock={
    config(){}, ok(){}, warn(){}, section(){}, loadQueue:()=>[],loadState:()=>({history}),
    fetchKoreaTravelTopics:async()=>names.map(source=>({source,category:'attraction'})),
    withoutRecentTopics:t=>t, hasGuide:()=>true, inventory:()=>({coverage:0}),
    TARGETS:{instagram:2,facebook:2},rankByLeastRecentlyUsed,
    createBudget:()=>({exhausted:()=>false,withinBudget:async p=>{await p;return {timedOut:false}}}),
    getRecentVideoUrls:()=>[],findCuratedVideo:t=>t==='A',findPartnerVideo:()=>null,
    pickNextTopic:pool=>({topic:pool[0]}),queueOneTopic:async({topic})=>seen.push(topic.source)
  };
  const js=read('scripts/ensure-'+platform+'-daily.js').split(/^(?:if \(require.main === module\) )?main\(\)\.then/m)[0];
  await vm.runInNewContext(js+'\nmain()', {require:()=>mock,module:{exports:{}}});
  return seen;
}
test('Instagram moves past a blocked curated clip',async()=>{
  assert.deepEqual(await simulate('instagram',['A','A','B','C','D','E','F']),['A','B','C','D','E']);
});
test('recently tried curated clip does not displace fresh candidates',async()=>{
  assert.deepEqual(await simulate('instagram',['A','B','C','D','E','F'],['A']),['B','C','D','E','F']);
});
test('both channels stop when distinct topics run out',async()=>{
  for(const p of ['instagram','facebook'])assert.deepEqual(await simulate(p,['A','A']),['A']);
});
test('Facebook uses three distinct topics',async()=>{
  assert.deepEqual(await simulate('facebook',['A','A','B','C']),['A','B','C']);
});
async function check(url, decode=true, verdict=false) {
  const requests=[],frames=[],cleared=[];
  const deps={
    path,fs:{},axios:{get:async(u,opts)=>{requests.push(u);return {data:Buffer.from('video')}}},
    '../logger':{warn(){}},'./topic_match':{OTHER_COUNTRY:/foreign/},'../ai/quota_state':{isExhausted:()=>true},
    'node:os':{tmpdir:()=>'/tmp'},'node:fs/promises':{mkdtemp:async()=>'/tmp/mock',writeFile:async()=>{},rm:async d=>cleared.push(d)},
    'node:util':{promisify:f=>f},'node:child_process':{execFile:async()=>({stdout:Buffer.from(decode?[255,216,255]:[])})}
  };
  const js=read('lib/ingestion/media_guard.js').replace('const verifyImageDetailed = async','const unusedVision = async');
  const result=await vm.runInNewContext(js+'\nverifyMediaUncached(url,"Seoul",{isVideo:true})',{
    __dirname,require:k=>deps[k],process:{env:{}},module:{exports:{}},URL,AbortSignal,url,
    verifyImageDetailed:async(_,topic,review)=>{frames.push(review.jpeg); return {pass:verdict,judged:true}}
  });
  return [result.pass,result.judged,requests.length,frames.length,cleared.length];
}
test('depleted metadata quota still requires visual verification',async()=>{
  assert.deepEqual(await check('https://videos.pexels.com/video-files/1/a.mp4'),[false,true,1,1,1]);
  assert.deepEqual(await check('https://upload.wikimedia.org/a.webm',true,true),[true,true,1,1,1]);
});
test('bad media fails closed and cleans up, unknown hosts get no request',async()=>{
  assert.deepEqual(await check('https://cdn.coverr.co/a.mp4',false),[false,false,1,0,1]);
  assert.deepEqual(await check('https://videos.pexels.com.example.org/a.mp4'),[false,false,0,0,0]);
});
