'use strict';
const {clean}=require('./catalog');
const secrets={
  threads:['THREADS_USER_ID','THREADS_ACCESS_TOKEN'],
  facebook:['FB_PAGE_ID','FB_PAGE_ACCESS_TOKEN'],
  instagram:['IG_USER_ID','IG_ACCESS_TOKEN'],
  bluesky:['BLUESKY_IDENTIFIER','BLUESKY_APP_PASSWORD'],
  mastodon:['MASTODON_INSTANCE','MASTODON_ACCESS_TOKEN']
};
async function connect(p,http,env=process.env){
  const [id,token]=secrets[p].map(k=>env[k]);
  if(!id||!token)throw Error('missing credentials');
  const auth=t=>({headers:{Authorization:'Bearer '+t},timeout:15000,maxRedirects:0});
  if(p==='bluesky'){
    const base='https://bsky.social/xrpc/';
    const {data:me}=await http.post(base+'com.atproto.server.createSession',{identifier:id,password:token},{timeout:15000});
    if(!me?.accessJwt||!me.did) throw Error('session');
    const opts=auth(me.accessJwt);
    const get=async (path,params)=>(await http.get(base+path,{...opts,params})).data;
    return {
      search:async word=>(await get('app.bsky.feed.searchPosts',{q:word,sort:'latest',limit:25})).posts.length,
      list:async()=>{
        const feed=await get('app.bsky.notification.listNotifications',{limit:100});
        return feed.notifications.filter(n=>n.author?.did&&n.record?.text&&n.uri&&n.cid&&
          ((n.reason==='mention'&&n.record.facets?.some(f=>f.features?.some(x=>x.did===me.did)))||
           (n.reason==='reply'&&n.record.reply?.parent?.uri?.startsWith('at://'+me.did+'/app.bsky.feed.post/'))))
          .map(n=>({source:n.reason==='reply'?'own-comment':'mention',id:n.uri,cid:n.cid,root:n.record.reply?.root,author:n.author.did,self:me.did,text:n.record.text,time:n.record.createdAt}));
      },
      send:async(q,d)=>{
        const parent={uri:q.id,cid:q.cid}, text=d.text;
        const record={$type:'app.bsky.feed.post',text,langs:[d.lang],reply:{parent,root:q.root||parent},createdAt:new Date().toISOString()};
        const at=text.indexOf('https://');
        if(at>=0)record.facets=[{index:{byteStart:Buffer.byteLength(text.slice(0,at)),byteEnd:Buffer.byteLength(text)},features:[{$type:'app.bsky.richtext.facet#link',uri:text.slice(at)}]}];
        return (await http.post(base+'com.atproto.repo.createRecord',{repo:me.did,collection:'app.bsky.feed.post',record},opts)).data.uri;
      }
    };
  }
  if(p==='mastodon'){
    const u=new URL(id.includes('://')?id:'https://'+id);
    if(u.protocol!=='https:')throw Error('invalid instance');
    const base=u.origin+'/api/v1/',opts=auth(token);
    const get=async(path,params)=>(await http.get(base+path,{...opts,params})).data;
    const me=await get('accounts/verify_credentials');
    if(!me.id)throw Error('identity');
    async function mentions(){
      try{
        return (await get('notifications',{'types[]':'mention',limit:40})).map(n=>n.status);
      }catch(e){
        if(e.response?.status!==403)throw e;
        if(process.env.REPLY_REPORT_FILE)require('node:fs').appendFileSync(process.env.REPLY_REPORT_FILE,'mastodon public-only\n');
        console.log('mastodon notification scope unavailable, checking public replies on own posts');
        const pub=async path=>(await http.get(base+path,{timeout:15000,maxRedirects:0})).data;
        const posts=await pub('accounts/'+me.id+'/statuses?limit=25&exclude_reblogs=true&exclude_replies=true');
        const replies=[];
        for(const post of posts.filter(s=>s.visibility==='public'&&s.replies_count>0)){
          const ctx=await pub('statuses/'+post.id+'/context');
          replies.push(...ctx.descendants.filter(s=>s.in_reply_to_id===post.id));
        }
        return replies;
      }
    }
    return {
      search:async word=>(await http.get(base+'timelines/tag/'+encodeURIComponent(word.replace(/[^\p{L}\p{N}]/gu,'')),{params:{limit:25},timeout:15000,maxRedirects:0})).data.length,
      list:async()=>(await mentions())
        .filter(s=>s?.visibility==='public'&&!s.sensitive&&!s.reblog&&!s.account?.bot&&s.mentions?.some(m=>m.id===me.id)&&/^[\w.-]+(@[\w.-]+)?$/.test(s.account?.acct||''))
        .map(s=>({source:'mention',id:s.id,author:s.account.id,acct:s.account.acct,self:me.id,text:clean(s.content),time:s.created_at})),
      send:async(q,d)=>(await http.post(base+'statuses',{status:'@'+q.acct+' '+d.text,in_reply_to_id:q.id,visibility:'unlisted',language:d.lang.split('-')[0]},
        {...opts,headers:{...opts.headers,'Idempotency-Key':'lik-'+q.id}})).data.id
    };
  }
  const th=p==='threads',ig=p==='instagram';
  const meta=require('../publishing/meta_client');
  const graph=ig?meta.instagramGraphGet:meta.graphGet;
  const get=async(path,params)=>th?(await http.get('https://graph.threads.com/v1.0'+path,{...auth(token),params})).data:graph(path,params,token);
  const self=th||ig?(await get('/'+id,{fields:'username'})).username:id;
  if(!self)throw Error('identity');
  return {
    list:async()=>{
      const posts=await get('/'+id+'/'+(th?'threads':ig?'media':'posts'),{fields:th?'id,text':ig?'id,caption':'id,message',limit:25});
      const out=[];
      for(const post of posts.data){
        const opts=th?{fields:'id,text,username,timestamp'}:ig?{fields:'id,text,username,timestamp,hidden'}:{fields:'id,message,from,created_time',filter:'toplevel'};
        let after;
        for(let page=0;page<5;page++){
          const result=await get('/'+post.id+'/'+(th?'replies':'comments'),{...opts,limit:50,...(after?{after}:{})});
          for(const c of result.data){
            if(!c.hidden)out.push({id:c.id,source:'own-comment',author:th||ig?c.username:c.from?.id,self,text:c.text||c.message,time:c.timestamp||c.created_time,parent:post.text||post.caption||post.message});
          }
          after=result.paging?.next && result.paging?.cursors?.after;
          if(!after)break;
        }
      }
      return out;
    },
    send:async(q,d)=>{
      if(th)return require('../publishing/threads').publishTextReply({userId:id,accessToken:token,text:d.text,replyToId:q.id});
      const publish=ig?meta.instagramGraphPost:meta.graphPost;
      return (await publish('/'+q.id+'/'+(ig?'replies':'comments'),{message:d.text},token)).id;
    }
  };
}
module.exports={connect,secrets};
