'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const sharp = require('sharp');
const { acceptPhoto, provider, parseOrder, chooseScenes, render } = require('./photo_motion');

const a = 'https://images.pexels.com/photos/111/a.jpg';
const b = 'https://cdn.pixabay.com/photo/b.jpg#pixabay=42';
const verdict = { order:[2,1], realPhotos:true, korea:true, topicMatch:true, distinctScenes:true,
  progression:true, evidence:'Overview followed by the destination.' };

test('only supported stock origins and unique, verified selections', () => {
  const hit = {photographer:'Test',url:'https://www.pexels.com/photo/1',alt:'Seoul, South Korea'};
  assert.equal(acceptPhoto(hit),true);
  for (const patch of [{alt:'Korean food'},{alt:'Seoul AI-generated image'},{is_ai_generated:true},{photographer:''}])
    assert.equal(acceptPhoto({...hit,...patch}),false);
  assert.equal(provider(a),'Pexels');
  assert.equal(provider(b),'Pixabay');
  for (const url of ['https://landinkorea.com/sns-media/images/ai-1.jpg',a.replace('.com/','.com.evil/'),a.replace('https','http'),null])
    assert.equal(provider(url),null);
  for (const patch of [{order:[1]}, {order:[2,2]}, {order:[1,3]}, {realPhotos:false}, {korea:false},
    {topicMatch:false},{progression:false},{evidence:''},{distinctScenes:false}])
    assert.equal(parseOrder(JSON.stringify({...verdict,...patch}),2),null);
});

test('skip used, rejected and identical pixels, respect reviewed sequence and fail closed', async () => {
  const picture = background => sharp({create:{width:1200,height:800,channels:3,background}}).jpeg().toBuffer();
  const red = await picture('red'), blue = await picture('blue');
  const deps = {
    isUsed:(seen,url)=>seen.includes(url), verifyMedia: async()=>true,
    download:async url=>url===a?red:blue,
    verifyImageDetailed:async (_,topic,{parse})=>({judged:true,pass:parse(JSON.stringify(verdict))})
  };
  const select = (overrides={},used=[])=>chooseScenes([a,a,b],'Jeju',used,{...deps,...overrides});
  assert.deepEqual((await select()).photos.map(p=>p.url),[b,a]);
  assert.equal(await select({},[b]),null);
  assert.equal(await select({download:async()=>red}),null);
  assert.equal(await select({verifyMedia:async()=>false}),null);
  assert.equal(await select({verifyImageDetailed:async()=>({judged:false})}),null);
  await assert.rejects(render([]), /two or three/);
});

// Exercise the actual production queue router without publishing or using a token.
async function route({clip=false,photos=true,quality=true,review=true,platform='instagram',failHost=false}={}) {
  const rows=[], calls=[];
  const deps = {
    ok(){},warn(){}, isPlatformPaused:()=>false, getRecentVideoUrls:()=>[], getRecentMusicUrls:()=>[],
    findPartnerVideo:()=>clip?{url:'real.mp4',credit:'Partner'}:null, TOPIC_QUERIES:{Jeju:['Jeju']},
    findCuratedVideo:()=>null,findKoreaVideo:async()=>null,findKoreaVideoVimeo:async()=>null,
    findKoreaVideoCommons:async()=>null,findKoreaVideoPixabay:async()=>null,findKoreaVideoCoverr:async()=>null,
    recordImageUrl:u=>calls.push(u), recordVideoUrl(){},recordMusicUrl(){},
    preparePhotoMotion:async()=>{calls.push('photos');return photos?{photos:[{url:a,source:'Pexels'},{url:b,source:'Pixabay'}],evidence:'Test'}:null},
    generateAiImage(){throw Error('never generate')},hostPhotoMotion:async()=>{if(failHost)throw Error('upload failed');return 'motion.mp4'},
    attachTopicMusic:async()=>({videoUrl:'real-cut.mp4'}),videoCaptionLines:()=>[],
    curateContent:async()=>({instagram:'Jeju',facebook:'Jeju'}),runPublishGates:async()=>quality===null?null:{pass:quality},
    getBlogLinkForTopic:()=>'/posts/jeju',withUtm:s=>s,inventory:()=>({nextSlot:Date.now()}),loadQueue:()=>[],
    applyPlatformLinkRule:(_,s)=>s,ensureVideoAttribution:s=>s,videoSourceName:()=>null,
    addMultilingual:async x=>x,reviewTravelVideo:async()=>{calls.push('review');return {pass:review}},
    addPost:row=>{rows.push(row);return {id:'test'}}
  };
  const scope={require:()=>deps,module:{exports:{}},process:{env:{}}};
  vm.runInNewContext(fs.readFileSync(require.resolve('../scheduler/queue_topic'),'utf8'),scope);
  await scope.module.exports.queueOneTopic({topic:{source:'Jeju'},seed:0},[0,24],[platform]);
  return {rows,calls};
}
test('live clip wins without touching photos',async()=>{
  const {rows,calls}=await route({clip:true});
  assert.equal(rows[0].videoUrl,'real-cut.mp4');
  assert.ok(!calls.includes('photos'));
});
test('both Meta routes accept only a rendered, credited, reviewed cut',async()=>{
  for (const platform of ['instagram','facebook']) {
    const {rows,calls}=await route({platform});
    assert.equal(rows.length,1);
    assert.equal(rows[0].videoUrl,'motion.mp4');
    assert.equal(rows[0].mediaType,'photo-motion');
    assert.equal(rows[0].sourceVideoUrl,null);
    assert.match(rows[0].text,/Pexels \/ Pixabay/);
    assert.deepEqual(calls,['photos',a,b,'review']);
  }
});
test('insufficient media, missing approval, upload failure or closed review never enqueue',async()=>{
  for(const opts of [{photos:false},{quality:null},{quality:false},{failHost:true},{review:false}])
    assert.equal((await route(opts)).rows.length,0);
});
