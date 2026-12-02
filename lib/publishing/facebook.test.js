// 2026-11-18: 블로그 링크는 기본적으로 호출부(queue_topic.js)가 본문에 넣는다.
// 2026-12-03: 링크 위치 A/B 테스트 — firstComment가 넘어오면 발행 직후 첫 댓글로 단다.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const meta = require('./meta_client');

const calls = [];
meta.graphPost = async (p, body) => {
  calls.push([p, body]);
  if (p.endsWith('/comments')) return { id: 'C1' };
  if (p.endsWith('/photos')) return { id: 'PHOTO1', post_id: 'PAGE_POST1' };
  return { id: 'POST1' };
};
const { publishToFacebook } = require('./facebook');

test('publishToFacebook mock mode succeeds', async () => {
  delete process.env.FB_PAGE_ACCESS_TOKEN;
  delete process.env.FB_PAGE_ID;
  const result = await publishToFacebook({ text: 'hello', imageUrl: null });
  assert.equal(result.id, 'mock_fb_post_id');
});

test('posts firstComment on the page post id after a photo post', async () => {
  process.env.FB_PAGE_ACCESS_TOKEN = 't'; process.env.FB_PAGE_ID = 'page';
  calls.length = 0;
  const res = await publishToFacebook({ text: 'cap', imageUrls: ['https://x/a.jpg'], firstComment: '📖 Full guide: https://landinkorea.com/posts/a' });
  assert.deepEqual(calls.at(-1), ['/PAGE_POST1/comments', { message: '📖 Full guide: https://landinkorea.com/posts/a' }]);
  assert.equal(res.firstCommentId, 'C1');
});

test('no comment call without firstComment', async () => {
  calls.length = 0;
  await publishToFacebook({ text: 'cap', imageUrls: ['https://x/a.jpg'] });
  assert.ok(!calls.some(([p]) => p.endsWith('/comments')));
});

test('a failed comment does not fail the post', async () => {
  calls.length = 0;
  const original = meta.graphPost;
  meta.graphPost = async (p) => { if (p.endsWith('/comments')) throw new Error('perm'); return { id: 'POST1' }; };
  const res = await publishToFacebook({ text: 'cap', videoUrl: 'https://x/v.mp4', firstComment: 'x' });
  assert.equal(res.id, 'POST1');
  assert.equal(res.firstCommentError, 'perm');
  meta.graphPost = original;
});
