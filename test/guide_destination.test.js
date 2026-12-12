const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const destination = require('../lib/scheduler/guide_destination');

const home = 'https://landinkorea.com/index.html';
const guide = 'https://landinkorea.com/posts/korea-busan';
const publicArticle = {
  status: 200, headers: { 'content-type': 'text/html' },
  data: '<link rel="canonical" href="' + guide + '"><article><h1>Busan</h1></article>'
};

test('homepage variants resolve only to a matching guide and preserve campaign', () => {
  for (const url of [home, 'https://landinkorea.com/']) {
    const blogUrl = url + '?utm_source=facebook&utm_campaign=market';
    const item = { topic: 'Busan', blogUrl, text: 'Read ' + blogUrl, firstComment: blogUrl };
    assert.ok(destination.resolveGuide(item, () => home).hold);
    const resolved = destination.resolveGuide(item, () => guide).item;
    assert.equal(resolved.blogUrl, guide + '?utm_source=facebook&utm_campaign=market');
    assert.equal(resolved.firstComment, resolved.blogUrl);
    assert.equal(resolved.text, 'Read ' + resolved.blogUrl);
  }
});

test('an explicitly queued guide survives missing topic mapping; standalone posts pass', () => {
  assert.equal(destination.resolveGuide({ topic: 'Busan', blogUrl: guide }, () => home).check, true);
  assert.equal(destination.resolveGuide({ text: 'Channel announcement' }, () => home).check, false);
});

test('article check follows canonical article redirects and rejects homepage and outdated content', async () => {
  const requested = [];
  assert.equal(await destination.checkLiveGuide(guide + '.html?utm_source=test', async (url) => {
    requested.push(url);
    return requested.length === 1 ? { status: 301, headers: { location: guide } } : publicArticle;
  }), true);
  assert.deepEqual(requested, [guide + '.html', guide]);
  for (const response of [
    { status: 302, headers: { location: home } },
    { status: 302, headers: { location: 'https://example.org' + new URL(guide).pathname } },
    { ...publicArticle, data: publicArticle.data.replace('korea-busan', 'korea-seoul') },
    { ...publicArticle, data: '<h1>All guides</h1>' }
  ]) assert.equal(await destination.checkLiveGuide(guide, async () => response), false);
});

test('normal dispatch keeps prior platform success and holds an unavailable guide before upload', async () => {
  const item = { id: 'fixture', status: 'claimed', topic: 'Busan', text: 'Busan guide', blogUrl: guide,
    platforms: ['threads', 'bluesky'], results: { threads: { id: 'existing-id' } }, retryCount: 1 };
  const sends = [];
  let live = false;
  const deps = {
    '../logger': { ok() {}, warn() {}, section() {}, err() {} },
    axios: { get: async () => live ? publicArticle : { status: 404, headers: {} } },
    './queue': { loadQueue: () => [item], saveQueue() {} },
    '../publishing': { PLATFORMS: Object.fromEntries(item.platforms.map(p => [p, {
      publish: async () => { sends.push(p); return { id: 'new-id' }; }
    }])) },
    '../ingestion/topic_blog_links': { getBlogLinkForTopic: () => guide, BLOG_HOME_URL: home },
    './content_rules': { applyPlatformLinkRule: (_, text) => text, ensureVideoAttribution: x => x,
      enforceOwnLinks: x => x, dedupeAttribution: x => x, fitCaptionLength: (_, x) => x },
    './api_safety': { recordPublishResult() {} }, '../publishing/last_error': {},
    './paused_platforms': { isPlatformPaused: () => false }, './guide_destination': destination
  };
  const mod = { exports: {} };
  const source = fs.readFileSync(path.join(__dirname, '../lib/scheduler/run.js'), 'utf8');
  vm.runInNewContext(source, { require: name => deps[name], module: mod });
  await mod.exports.publishClaimedPosts();
  assert.equal(item.status, 'partial');
  assert.ok(item.guideHold);
  assert.equal(item.retryCount, 0);
  assert.deepEqual(sends, []);
  item.status = 'claimed';
  live = true;
  await mod.exports.publishClaimedPosts();
  assert.deepEqual(sends, ['bluesky']);
  assert.equal(item.results.threads.id, 'existing-id');
  assert.equal(item.status, 'published');
});

test('an Instagram homepage fallback stays pending while the next ready guide can claim its slot', () => {
  const base = { status: 'pending', approved: true, platforms: ['instagram'], results: {},
    scheduledAt: '2025-01-01T01:00:00Z', text: 'Instagram guide' };
  const held = { ...base, topic: 'unmapped', blogUrl: home };
  const ready = { ...base, topic: 'Busan', blogUrl: guide };
  let saves = 0;
  const mod = { exports: {} };
  const deps = {
    './queue': { loadQueue: () => [held, ready], saveQueue: () => saves++ },
    './guide_destination': destination,
    '../ingestion/topic_blog_links': { getBlogLinkForTopic: () => home },
    './api_safety': { loadState: () => ({}), canPublishNow: () => ({ allowed: true, group: 'meta' }) },
    './paused_platforms': { isPlatformPaused: () => false }
  };
  const source = fs.readFileSync(path.join(__dirname, '../lib/scheduler/run.js'), 'utf8');
  vm.runInNewContext(source, { require: name => deps[name] || {}, module: mod,
    process: { env: { IG_ACCESS_TOKEN: 'fixture', IG_USER_ID: 'fixture' } } });
  assert.equal(mod.exports.claimDuePosts(), true);
  assert.equal(held.status, 'pending');
  assert.ok(held.guideHold);
  assert.equal(ready.status, 'claimed');
  assert.equal(saves, 1);
});

test('a held Facebook video yields the shared Meta slot to a waiting Threads post, then retries', () => {
  const base = { approved: true, blogUrl: guide, text: 'Guide', retryCount: 0 };
  const held = { ...base, status: 'partial', platforms: ['facebook'], scheduledAt: '2025-01-01T01:00:00Z',
    processedAt: '2025-01-01T03:00:00Z', results: { facebook: { error: 'Video held before upload: static shots' } } };
  const ready = { ...base, status: 'pending', platforms: ['threads'], scheduledAt: '2025-01-01T02:00:00Z' };
  const later = { ...ready, scheduledAt: '2025-01-01T04:00:00Z' };
  const queue = [held, ready, later];
  const deps = {
    './queue': { loadQueue: () => queue, saveQueue() {} }, './guide_destination': destination,
    './api_safety': { loadState: () => ({}), canPublishNow: () => ({ allowed: true, group: 'meta' }) },
    './paused_platforms': { isPlatformPaused: () => false }
  };
  const mod = { exports: {} };
  const source = fs.readFileSync(path.join(__dirname, '../lib/scheduler/run.js'), 'utf8');
  vm.runInNewContext(source, { require: name => deps[name] || {}, module: mod, process: { env: {
    FB_PAGE_ACCESS_TOKEN: 'fixture', FB_PAGE_ID: 'fixture', THREADS_ACCESS_TOKEN: 'fixture', THREADS_USER_ID: 'fixture'
  } } });
  assert.equal(mod.exports.claimDuePosts(), true);
  assert.equal(ready.status, 'claimed');
  assert.equal(held.status, 'partial');
  ready.status = 'published';
  assert.equal(mod.exports.claimDuePosts(), true);
  assert.equal(held.status, 'claimed');
  assert.equal(held.retryCount, 1);
  assert.equal(later.status, 'pending');
});

test('a failed article check yields the shared Meta slot to a waiting Threads post, then retries', () => {
  const base = { approved: true, blogUrl: guide, text: 'Guide', retryCount: 0 };
  const held = { ...base, status: 'pending', platforms: ['facebook'], scheduledAt: '2025-01-01T01:00:00Z',
    guideRetryAfter: '2025-01-01T03:00:00Z' };
  const ready = { ...base, status: 'pending', platforms: ['threads'], scheduledAt: '2025-01-01T02:00:00Z' };
  const later = { ...ready, scheduledAt: '2025-01-01T04:00:00Z' };
  const queue = [held, ready, later];
  const deps = {
    './queue': { loadQueue: () => queue, saveQueue() {} }, './guide_destination': destination,
    './api_safety': { loadState: () => ({}), canPublishNow: () => ({ allowed: true, group: 'meta' }) },
    './paused_platforms': { isPlatformPaused: () => false }
  };
  const mod = { exports: {} };
  const source = fs.readFileSync(path.join(__dirname, '../lib/scheduler/run.js'), 'utf8');
  vm.runInNewContext(source, { require: name => deps[name] || {}, module: mod, process: { env: {
    FB_PAGE_ACCESS_TOKEN: 'fixture', FB_PAGE_ID: 'fixture', THREADS_ACCESS_TOKEN: 'fixture', THREADS_USER_ID: 'fixture'
  } } });
  assert.equal(mod.exports.claimDuePosts(), true);
  assert.equal(ready.status, 'claimed');
  assert.equal(held.status, 'pending');
  ready.status = 'published';
  assert.equal(mod.exports.claimDuePosts(), true);
  assert.equal(held.status, 'claimed');
  assert.equal(held.retryCount, 0);
  assert.equal(later.status, 'pending');
});

const {applyPlatformLinkRule: format,fitCaptionLength: fit}=require('../lib/scheduler/content_rules');
test('replace old queued CTA once and keep it before translations',()=>{
 const topic='Seoraksan National Park from Seoul: winter rules';
 const body='Check the trail.\n#Seoraksan\n\n📖 Open the Land in Korea link in our profile and search “'+topic+'”.\n\n🇯🇵 '+ '山'.repeat(2201);
 const once = format('instagram',body,topic);
 assert.equal(format('instagram',once,topic),once);
 const out=fit('instagram',once);
 assert.match(out,/search “Seoraksan”/);
 assert.equal(out.match(/📖/gu).length,1);
 assert.ok(out.indexOf('📖')<out.indexOf('#'));
 assert.doesNotMatch(out,/winter rules/);
 assert.equal(format('facebook',body,topic),body);
 assert.doesNotMatch(format('threads','Check the trail.',topic),/📖/);
});

test('editorial holds skip only identified posts and rejected cuts without consuming the next channel slot', async () => {
  const base = { status:'pending', approved:true, platforms:['threads'], blogUrl:guide,
    scheduledAt:'2025-01-01T01:00:00Z', text:'Guide', results:{} };
  const blocked={...base,id:'blocked'};
  const cut={...base,id:'cut',videoUrl:'https://landinkorea.com/rejected.mp4'};
  const ready={...base,id:'ready'};
  let calls=0;
  const deps={
    '../../data/editorial_holds.json':{posts:{blocked:{reason:'Needs review'}},videos:{[cut.videoUrl]:{reason:'Rejected'}}},
    './queue':{loadQueue:()=>[blocked,cut,ready],saveQueue(){}},
    './guide_destination':destination,
    './api_safety':{loadState:()=>({}),canPublishNow:()=>({allowed:true,group:'meta'})},
    './paused_platforms':{isPlatformPaused:()=>false},
    '../publishing':{PLATFORMS:{threads:{publish:async()=>{calls++;return {id:'should-not-send'};}}}}
  };
  const mod={exports:{}};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../lib/scheduler/run.js'),'utf8'),{
    require:n=>deps[n]||{},module:mod,process:{env:{THREADS_ACCESS_TOKEN:'fixture',THREADS_USER_ID:'fixture'}}
  });
  assert.equal(mod.exports.claimDuePosts(),true);
  assert.equal(blocked.status,'pending');assert.equal(cut.status,'pending');assert.equal(ready.status,'claimed');
  ready.status='published';blocked.status='claimed';cut.status='claimed';
  await mod.exports.publishClaimedPosts();
  assert.equal(calls,0);assert.equal(ready.status,'published');
});
