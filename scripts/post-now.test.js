const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const statePath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lik-postnow-')), 'state.json');
process.env.API_SAFETY_STATE_PATH = statePath;
Object.assign(process.env, { FB_PAGE_ID: 'x', FB_PAGE_ACCESS_TOKEN: 'x' });
const queue = [];
const queuePath = require.resolve('../lib/scheduler/queue');
require.cache[queuePath] = { id: queuePath, filename: queuePath, loaded: true, exports: { loadQueue: () => queue, saveQueue: () => {} } };
const { claimDuePosts } = require('../lib/scheduler/run');

const ago = (minutes) => new Date(Date.now() - minutes * 60000).toISOString();
const claim = (facebook, ids) => {
  fs.writeFileSync(statePath, JSON.stringify({ version: 1, platforms: { facebook } }));
  process.env.POST_NOW_IDS = ids;
  queue.splice(0, queue.length, ...['chosen', 'other'].map((id) => ({
    id, text: `Reel ${id}`, videoUrl: 'https://landinkorea.com/v.mp4', platforms: ['facebook'], topic: 'Namdaemun Market',
    scheduledAt: ago(id === 'chosen' ? -60 : 60), status: 'pending', results: {}, approved: true,
    blogUrl: 'https://landinkorea.com/posts/korea-namdaemun-market.html'
  })));
  claimDuePosts();
  return queue.filter((p) => p.status === 'claimed').map((p) => p.id);
};

test('without an ID the rest interval holds everything', () => assert.deepEqual(claim({ lastAttemptAt: ago(30) }, ''), []));
test('only the named post skips the rest interval', () => assert.deepEqual(claim({ lastAttemptAt: ago(30) }, 'chosen'), ['chosen']));
test('the error block still holds a named post', () => assert.deepEqual(claim({ lastAttemptAt: ago(30), blockedUntil: ago(-60) }, 'chosen'), []));
test('the daily limit still holds a named post', () => assert.deepEqual(claim({ lastAttemptAt: ago(30), successes: Array(12).fill(ago(60)) }, 'chosen'), []));
test('after the rest interval the normal order applies', () => assert.deepEqual(claim({ lastAttemptAt: ago(180) }, ''), ['other']));
