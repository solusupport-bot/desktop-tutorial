const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
test('editorial holds cannot be counted as ready stock; recorded success remains counted',()=>{
 const mod={exports:{}};
 const deps={ './queue':{loadQueue:()=>[]}, '../../data/editorial_holds.json':{posts:{blocked:{reason:'Review'}},videos:{'https://example.test/rejected.mp4':{reason:'Rejected'}}}, './guide_destination':{resolveGuide:()=>({check:true})}, '../ingestion/topic_blog_links':{getBlogLinkForTopic:()=>''}, './api_safety':{POLICY:{threads:{minIntervalMs:3600000}}} };
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../lib/scheduler/platform_topic_history.js'),'utf8'),{require:n=>deps[n],module:mod});
 const now=Date.parse('2026-12-12T10:00:00Z');
 const base={platforms:['threads'],status:'pending',approved:true,scheduledAt:'2026-12-12T11:00:00Z',blogUrl:'https://landinkorea.com/posts/test'};
 const rows=[{...base,id:'blocked',topic:'Blocked',text:'Blocked'}, {...base,id:'video',topic:'Video',text:'Video',videoUrl:'https://example.test/rejected.mp4'}, {...base,id:'ready',topic:'Ready',text:'Ready'}, {...base,id:'sent',status:'published',topic:'Published',text:'Published',processedAt:'2026-12-12T09:00:00Z',results:{threads:{id:'existing-id'}}}];
 const result=mod.exports.inventory('threads',rows,now);
 assert.equal(result.published,1);assert.equal(result.waiting,1);assert.equal(result.held,2);assert.equal(result.coverage,2);
 assert.equal(rows[0].status,'pending');assert.equal(rows[3].results.threads.id,'existing-id');
});
