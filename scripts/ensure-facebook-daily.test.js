// node --test scripts/ensure-facebook-daily.test.js
const test = require('node:test');
const assert = require('node:assert');
const { isPlaceTopic } = require('./ensure-facebook-daily');
const { rankByLeastRecentlyUsed } = require('../lib/scheduler/topic_rotation');

test('장소 주제 판별: category attraction만', () => {
  assert.strictEqual(isPlaceTopic({ source: 'Gyeongbokgung Palace', category: 'attraction', placeKeyword: '경복궁' }), true);
  assert.strictEqual(isPlaceTopic({ source: 'Mobile payments', category: 'Comparisons', placeKeyword: '카카오페이' }), false);
  assert.strictEqual(isPlaceTopic({ source: 'X', category: 'attraction' }), true);
  assert.strictEqual(isPlaceTopic({ source: 'Tipping in Korea' }), false);
});

test('prefer가 있으면 장소 주제 중 가장 오래된 것을 고른다', () => {
  const topics = [{ source: 'Tipping' }, { source: 'Myeongdong', category: 'attraction' }, { source: 'Haeundae', category: 'attraction' }];
  const ranked = rankByLeastRecentlyUsed(topics, [{ topic: 'Haeundae' }]);
  const pick = ranked.find(({ topic }) => isPlaceTopic(topic)) || ranked[0];
  assert.strictEqual(ranked[0].topic.source, 'Tipping');
  assert.strictEqual(pick.topic.source, 'Myeongdong');
});
