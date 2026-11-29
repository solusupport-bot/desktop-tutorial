// node --test scripts/ensure-facebook-daily.test.js
const test = require('node:test');
const assert = require('node:assert');
const { isPlaceTopic } = require('./ensure-facebook-daily');
const { rankByLeastRecentlyUsed } = require('../lib/scheduler/topic_rotation');

test('장소 주제 판별: placeKeyword 또는 attraction', () => {
  assert.strictEqual(isPlaceTopic({ source: 'Gyeongbokgung Palace', placeKeyword: '경복궁' }), true);
  assert.strictEqual(isPlaceTopic({ source: 'X', category: 'attraction' }), true);
  assert.strictEqual(isPlaceTopic({ source: 'Tipping in Korea' }), false);
});

test('prefer가 있으면 장소 주제 중 가장 오래된 것을 고른다', () => {
  const topics = [{ source: 'Tipping' }, { source: 'Myeongdong', placeKeyword: '명동' }, { source: 'Haeundae', placeKeyword: '해운대' }];
  const ranked = rankByLeastRecentlyUsed(topics, [{ topic: 'Haeundae' }]);
  const pick = ranked.find(({ topic }) => isPlaceTopic(topic)) || ranked[0];
  assert.strictEqual(ranked[0].topic.source, 'Tipping');
  assert.strictEqual(pick.topic.source, 'Myeongdong');
});
