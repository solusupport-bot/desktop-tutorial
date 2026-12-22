'use strict';
const http=require('axios');
const {article,ask,catalog,keywords}=require('./catalog');
const items=catalog(require('../../data/topic_blog_links.json'));
(async()=>{
 const body=await article('korea-gyeongbokgung-palace',http);
 console.log('Live article verified:',!!body);
 const words=await ask(http,'Return a JSON object with a words array of four Korea travel keywords in zh-TW,zh-CN,ja,en.', 'Seoul').then(r=>r.words);
 console.log('Model locale count:',words.length);
 if(!body||words.length!==4)process.exitCode=1;
})().catch(e=>{console.error('Guide or model failed',e.response?.status||'unknown');process.exitCode=1;});
