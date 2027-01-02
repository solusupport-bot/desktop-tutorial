const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { contentHash, GROQ_REVIEWERS } = require('../lib/publishing/blog_quality');
const source = fs.readFileSync(path.join(__dirname, '../lib/publishing/ai_review.js'), 'utf8');
const post = { title: 'Full draft', description: 'Decision guide', body: 'FULL DRAFT '.repeat(500), faq: [{ question: 'Q?', answer: 'Full answer.' }] };
const catalog = Array.from({ length: 120 }, (_, i) => ({ title: 'Existing article ' + i, description: 'Complete comparison context '.repeat(6) }));
function harness(verdict) {
  const calls = [];
  const module = { exports: {} };
  const sandbox = { module, exports: module.exports, process: { env: { GROQ_API_KEY: 'test-only-no-network' } }, Date, Map, setTimeout,
    require: (p) => { assert.equal(p, './blog_quality'); return { contentHash, GROQ_REVIEWERS }; },
    fetch: async (_, options) => { const request = JSON.parse(options.body); calls.push(request);
      return { status: 200, ok: true, json: async () => ({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(verdict(calls.length)) } }] }) }; }
  };
  vm.runInNewContext(source, sandbox, { filename: 'ai_review.js' });
  return { api: module.exports, calls, sandbox };
}
test('all catalog entries and the entire draft survive bounded review requests', async () => {
  const h = harness(() => ({ pass: true, issues: [] }));
  assert.equal((await h.api.reviewPost(post, GROQ_REVIEWERS[1], { existingPosts: catalog })).pass, true);
  assert.ok(h.calls.length > 1);
  for (const call of h.calls) {
    const p = call.messages[0].content;
    assert.ok(p.length <= 14000);
    assert.ok(p.includes(post.body));
    assert.ok(p.includes(post.faq[0].answer));
    assert.equal(call.max_tokens, 4096);
  }
  for (const entry of catalog) assert.ok(h.calls.some(c => c.messages[0].content.includes('- ' + entry.title + ' | ' + entry.description)));
});
test('a failure in a later catalog part rejects the model review', async () => {
  const h = harness(n => ({ pass: n !== 2, issues: n === 2 ? ['Actual failing comparison'] : [] }));
  const r = await h.api.reviewPost(post, GROQ_REVIEWERS[0], { existingPosts: catalog });
  assert.equal(r.pass, false); assert.equal(h.calls.length, 2);
  assert.equal(r.issues[0], 'Actual failing comparison');
});
test('invalid verdict JSON never becomes a completed review', async () => {
  const h = harness(() => ({ pass: 'true', issues: [] }));
  let errors = 0;
  const r = await h.api.addReviews(post, { existingPosts: catalog }, () => errors++);
  assert.equal(r.reviews.length, 0); assert.equal(errors, 2);
});
test('a truncated response containing valid JSON is still deferred', async () => {
  const h = harness(() => ({ pass: true, issues: [] }));
  h.sandbox.fetch = async () => ({ status: 200, ok: true, json: async () => ({ choices: [{ finish_reason: 'length', message: { content: '{"pass":true,"issues":[]}' } }] }) });
  await assert.rejects(h.api.reviewPost(post, GROQ_REVIEWERS[1]), /잘림/);
});
test('stored rejection is preserved and its reviewer is not called again', async () => {
  const h = harness(() => ({ pass: true, issues: [] }));
  const rejected = { reviewer: GROQ_REVIEWERS[0], hash: contentHash(post), pass: false, issues: ['Keep actual reason'], at: '2026-12-21T00:00:00Z' };
  const r = await h.api.addReviews({ ...post, reviews: [rejected] }, {}, () => assert.fail('Unexpected call error'));
  assert.equal(r.reviews[0], rejected); assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].model, GROQ_REVIEWERS[1]);
});
test('oversized evidence is held rather than truncated or omitted', async () => {
  const h = harness(() => ({ pass: true, issues: [] }));
  await assert.rejects(h.api.reviewPost({ ...post, body: 'X'.repeat(20000) }, GROQ_REVIEWERS[0]), /한도/);
  await assert.rejects(h.api.reviewPost(post, GROQ_REVIEWERS[0], { existingPosts: [{ title: 'Huge', description: 'Y'.repeat(20000) }] }), /한도/);
  assert.equal(h.calls.length, 0);
});

test('retry hints in milliseconds are parsed without shortening Retry-After', () => {
  const {sandbox}=harness(()=>({pass:true,issues:[]}));
  const parse=vm.runInNewContext('retryDelayMs',sandbox);
  assert.equal(parse({},'Please try again in 847.5ms.'),847.5);
  assert.equal(parse({headers:{get:()=> '2'}},'try again in 500ms'),2000);
  assert.equal(parse({},'try again in 17.79s.'),17790);
});

test('two short 429s wait and recover without changing a verdict', async () => {
  const {sandbox}=harness(()=>({}));
  const delays=[];
  sandbox.setTimeout=(fn,ms)=>{ delays.push(ms); fn(); };
  let calls=0;
  sandbox.fetch=async()=>++calls<3 ? {status:429,json:async()=>({error:{message:'try again in 1.245s'}})} : {status:200,ok:true,json:async()=>({pass:false})};
  const request=vm.runInNewContext('requestVerdict',sandbox);
  assert.equal((await request('test',{})).pass,false);
  assert.deepEqual(delays,[2245,2245]);
});
test('a long quota limit defers, malformed output retries once only',async()=>{
  const {sandbox}=harness(()=>({}));
  const request=vm.runInNewContext('requestVerdict',sandbox);
  let calls=0;
  sandbox.fetch=async()=>({status:429,json:async()=>({error:{message:'try again in 3m'}})});
  await assert.rejects(request('long',{}),/보류/);
  sandbox.fetch=async()=>{calls++;return {status:400,json:async()=>({error:{code:'json_validate_failed'}})};};
  await assert.rejects(request('broken',{}),/실패/);
  assert.equal(calls,2);
});