const {test}=require('node:test');
const assert=require('node:assert/strict');
const {inventory,recentTopicsFor}=require('../lib/scheduler/platform_topic_history');
const {POLICY}=require('../lib/scheduler/api_safety');
const H=3600000, midnight=Date.parse('2026-12-12T15:00:00Z'), now=midnight-4*H;
const row=(topic,time=now,p='threads')=>({topic,platforms:[p],text:topic,approved:true,status:'pending',
  blogUrl:'https://landinkorea.com/posts/test.html',scheduledAt:new Date(time).toISOString(),
  ...(p==='threads'?{}:{videoUrl:'sample.mp4'})});
const sent=(id,topic,time=now)=>({...row(topic,time),processedAt:new Date(time).toISOString(),status:'published',results:{threads:{id}}});
test('KST rollover separates reservations and deduplicates real IDs',()=>{
 const q=[sent('1','one'),sent('1','alias'),sent('mock_threads_media_id','mock'),row('tomorrow',midnight),row('today',now)];
 const r=inventory('threads',q,now);
 assert.deepEqual([r.published,r.waiting,r.tomorrow,r.coverage],[1,1,1,2]);
 assert.equal(inventory('threads',q,midnight).published,0);
});
test('held, media-less, duplicates and unapproved rows do not cover a slot',()=>{
 const q=[sent('1','old',now-24*H),row('old'),row('unique'),row('unique'),{...row('other'),text:'old'},
 {...row('held'),guideHold:'offline'},{...row('manual'),approved:false}];
 const r=inventory('threads',q,now);
 assert.equal(r.coverage,1);assert.equal(r.held,5);
 for(const p of ['instagram','facebook']) assert.equal(inventory(p,[{...row('a',now,p),videoUrl:null}],now).coverage,0);
});
test('one morning Facebook opener after the last evening window',()=>{
 const f=inventory('facebook',[],now);assert.equal(f.nextSlot,midnight+7*H);
 assert.equal(inventory('facebook',[row('fb',f.nextSlot,'facebook')],now).nextSlot,null);
});
test('first free slot respects spacing and existing reservations',()=>{
 const gap=POLICY.threads.minIntervalMs;
 assert.equal(inventory('threads',[sent('one','a',now-H)],now).nextSlot,now-H+gap);
 assert.equal(inventory('threads',[row('a',now+3*H)],now).nextSlot,now);
 assert.equal(inventory('threads',[row('a',now+H)],now).nextSlot,now+H+gap);
});
test('actual publication date protects a late post from being repeated',()=>{
 const q=[{...sent('1','late'),scheduledAt:new Date(now-40*24*H).toISOString()}];
 assert.ok(recentTopicsFor('threads',{queue:q,now}).has('late'));
});
test('new reservations and restored holds never turn into confirmed sends',()=>{
 const rows=[row('a'),row('b',now+H),{...row('c'),status:'claimed'}];
 assert.equal(inventory('threads',rows,now).published,0);
});
const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
async function prepare(verdict){
 const items=[];
 const deps={
   isPlatformPaused:()=>false,ok(){},warn(){},section(){},err(){},
   topicQueries:()=>['Seoul'],TOPIC_QUERIES:{},getRecentVideoUrls:()=>[],getRecentMusicUrls:()=>[],
   findPartnerVideo:()=>({url:'sample',credit:'credit'}),recordImageUrl(){},recordVideoUrl(){},recordMusicUrl(){},
   curateContent:async()=>({instagram:'guide'}),runPublishGates:async()=>({pass:true}),
   getBlogLinkForTopic:()=> 'https://landinkorea.com/posts/sample.html',videoCaptionLines:()=>[],
   attachTopicMusic:async()=>({videoUrl:'cut.mp4'}),loadQueue:()=>[],inventory:()=>({nextSlot:midnight}),
   ensureVideoAttribution:x=>x,applyPlatformLinkRule:(p,x)=>x,addMultilingual:async x=>x,
   reviewTravelVideo:async()=>verdict,addPost:i=>{items.push(i);return {id:'test'}},
   videoSourceName:()=> 'source'
 };
 const mod={exports:{}};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../lib/scheduler/queue_topic.js'),'utf8'),{require:()=>deps,module:mod,process:{env:{}}});
 await mod.exports.queueOneTopic({topic:{source:'Sample',content:'guide'},seed:1},[0,24],['instagram']);
 return items;
}
test('definite cut rejection does not reserve a slot',async()=>{
 assert.equal((await prepare({pass:false,rejectedCut:true})).length,0);
});
test('a verified cut uses the planned timestamp',async()=>{
 const items=await prepare({pass:true});assert.equal(items.length,1);
 assert.equal(items[0].scheduledAt,new Date(midnight).toISOString());
});
