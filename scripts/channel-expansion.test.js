const test=require('node:test');
const assert=require('node:assert/strict');
const {build,choose,channel}=require('./channel-expansion');
const html='<h1>Incheon &amp; Seoul</h1><meta name="description" content="A local guide to rail connections and buses across the city.">';
const g=build('korea-airport-transfer-options',html);
test('tracked landing pages',()=>{
 assert.equal(g.title,'Incheon & Seoul');
 assert.equal(Object.keys(g.links).length,6);
 for(const [p,v] of Object.entries(g.links)){
 const u=new URL(v);
 assert.equal(u.origin,'https://landinkorea.com');
 assert.equal(u.searchParams.get('utm_source'),p);
 }
 assert.equal(build('../bad',html),undefined);
 assert.equal(build(g.slug,'<h1>test</h1>'),undefined);
});
test('prevent duplicate, stale and unresolved sends',()=>{
 const d={date:'today',guides:[g]};
 assert.equal(choose(d,[],'today'),g);
 for(const h of [{status:'reserved'},{status:'sent',slug:g.slug},{status:'sent',date:'today'}])
 assert.equal(choose(d,[h],'today'),undefined);
 assert.equal(choose(d,[],'tomorrow'),undefined);
});
test('only verified branded channel admins',async()=>{
 const chat={title:'Land in Korea',type:'channel',username:'example_guide',id:-123};
 const member={status:'administrator',can_post_messages:true};
 const api=async m=>({getMe:{is_bot:true,id:2},getChat:chat,getChatMember:member})[m];
 const check=()=>channel(api,'@example_guide');
 assert.equal(await check(),-123);
 member.can_post_messages=false;
 assert.equal(await check(),false);
 member.can_post_messages=true;
 chat.type='private';
 assert.equal(await check(),false);
 chat.type='channel';chat.title='Unrelated';
 assert.equal(await check(),false);
});