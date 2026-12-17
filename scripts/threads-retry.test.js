const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

async function simulate(failure, failures = 1) {
  const containers = new Map(), sent = [], receipts = [], waits = [];
  let next = 0, failed = 0;
  const axios = {
    get: async () => ({data: {status: 'FINISHED'}}),
    post: async (url, body) => {
      const params = new URLSearchParams(body);
      if (url.endsWith('/threads')) {
        const id = 'container-' + (++next);
        containers.set(id, params.get('text'));
        return {data: {id}};
      }
      const text = containers.get(params.get('creation_id'));
      sent.push(text);
      if (text === 'English details.' && failed++ < failures) throw failure;
      return {data: {id: 'published-' + next}};
    }
  };
  const m = {exports: {}};
  const source = fs.readFileSync(path.join(__dirname, '../lib/publishing/threads.js'), 'utf8');
  vm.runInNewContext(source, {
    module: m, URL, URLSearchParams,
    process: {env: {THREADS_ACCESS_TOKEN: 'fake', THREADS_USER_ID: 'test-account'}},
    setTimeout: (resolve, ms) => {waits.push(ms); resolve();},
    require: key => key === 'axios' ? axios : key === '../logger' ?
      {warn() {}, ok() {}, err() {}} : {setLastError() {}}
  });
  const result = await m.exports.publishToThreads({
    text: 'Seoul packing?\n\nEnglish details.\n\n🇯🇵 日本語の案内。',
    blogUrl: 'https://landinkorea.com/posts/korea-seasonal-packing-weather-tips.html?utm_source=threads&utm_campaign=auto_post',
    onReceipt: delta => receipts.push(delta)
  });
  return {result, receipts, sent, waits};
}

test('uncertain publish is attempted once; confirmed root and other parts survive', async () => {
  const run = await simulate(Object.assign(new Error('timeout'), {code: 'ECONNABORTED'}));
  assert.equal(run.sent.filter(t => t === 'English details.').length, 1);
  assert.equal(run.sent.filter(t => t.startsWith('Seoul packing?')).length, 1);
  assert.equal(run.sent.filter(t => t.startsWith('🇯🇵')).length, 1);
  assert.ok(run.result.id);
  assert.ok(run.result.linkReplyId);
  assert.equal(run.result.expectedReplies, 2);
  assert.equal(run.result.replyIds.length, 1);
  assert.equal(run.result.replyIds[0].part, 3);
  assert.ok(run.receipts.some(r => r.id === run.result.id));
  assert.equal(run.waits.includes(60000), false);
});

test('explicit not-ready rejection retains bounded retries and the existing delay', async () => {
  const error = Object.assign(new Error('not ready'), {response: {data: {error: {code: 24}}}});
  const run = await simulate(error, 3);
  assert.equal(run.sent.filter(t => t === 'English details.').length, 4);
  assert.equal(run.waits.filter(ms => ms === 60000).length, 1);
  assert.equal(run.result.replyIds.length, 2);
});

test('other API rejection and missing reply ID do not trigger the extra send', async () => {
  for (const error of [Object.assign(new Error('rejected'), {response: {data: {error: {code: 190}}}}),
    new Error('Missing reply ID')]) {
    const run = await simulate(error);
    assert.equal(run.sent.filter(t => t === 'English details.').length, 1);
    assert.equal(run.waits.includes(60000), false);
    assert.ok(run.result.id);
  }
});
