const {test}=require('node:test');
const assert=require('node:assert/strict');
const {hasCorruptRailNames,hasCorruptPlaceNames,hasMismatchedTimes,hasMismatchedYears}=require('./run');
test('observed Chuncheon station and line corruptions are blocked',()=>{
 const source='ITX from Yongsan or Gyeongchun from Cheongnyangni to Chuncheon?';
 for(const bad of ['🇯🇵 経営中線から清涼院に行くか？','🇨🇳 从清凉院出发','🇹🇼 從清涼院出發'])
  assert.equal(hasCorruptRailNames(source+'\n\n'+bad),true);
});
test('AM/PM hours match equivalent 24-hour translations, not a changed closing time',()=>{
 const source='General fish runs from 1:30 AM to 10 PM.';
 assert.equal(hasMismatchedTimes(source+' 🇯🇵 1:30～22:00 🇨🇳 01:30-22:00 🇹🇼 01:30-22:00'),false);
 assert.equal(hasMismatchedTimes(source+' 🇯🇵 1:30～10:00'),true);
 assert.equal(hasMismatchedTimes('12 AM to 12 PM 🇯🇵 00:00～12:00'),false);
 assert.equal(hasMismatchedTimes('after 5 pm 🇯🇵 10:00'),true);
 assert.equal(hasMismatchedTimes('after 5 pm 🇯🇵 17:00'),false);
 assert.equal(hasMismatchedTimes('08:00 to 18:00 🇯🇵 08:00～10:00'),true);
});
test('observed Han River corruptions are held without blocking valid names',()=>{
 const source='Sunshade tents at Han River in Seoul';
 for(const bad of ['🇯🇵 ハンナイル','🇨🇳 汉拿利河','🇹🇼 漢拿利河'])
  assert.equal(hasCorruptPlaceNames(source+'\n\n'+bad),true);
 for(const good of ['🇯🇵 漢江（ハンガン）','🇨🇳 汉江','🇹🇼 漢江','🇯🇵 Han River'])
  assert.equal(hasCorruptPlaceNames(source+'\n\n'+good),false);
 assert.equal(hasCorruptPlaceNames('Cheongnyangni 🇯🇵 清涼院'),true);
 assert.equal(hasCorruptPlaceNames('Jeju guide 🇯🇵 済州の案内'),false);
});
test('valid local names or preserved romanization remain eligible',()=>{
 const source='Gyeongchun Line from Cheongnyangni';
 for(const good of ['🇯🇵 清凉里から京春線','🇨🇳 清凉里站的京春线','🇹🇼 清涼里站的京春線','🇯🇵 CheongnyangniからGyeongchun Line'])
  assert.equal(hasCorruptRailNames(source+'\n\n'+good),false);
 assert.equal(hasCorruptRailNames('Jeju guide 🇯🇵 済州の案内'),false);
});

test('observed Seongsan corruption is held only for that landmark',()=>{
 const source='Planning a sunrise hike at Seongsan Ilchulbong.';
 for(const bad of ['🇨🇳 仙岩日出峰','🇹🇼 仙巖日出峰'])
  assert.equal(hasCorruptPlaceNames(source+'\n\n'+bad),true);
 for(const good of ['🇨🇳 城山日出峰','🇹🇼 城山日出峰','🇯🇵 城山日出峰','🇯🇵 Seongsan Ilchulbong'])
  assert.equal(hasCorruptPlaceNames(source+'\n\n'+good),false);
 assert.equal(hasCorruptPlaceNames('Seonamsa Temple 🇨🇳 仙岩寺'),false);
});

test('dated facts retain the explicit year across localized captions',()=>{
 const reference='2026-12-19T06:25:41.554Z';
 assert.equal(hasMismatchedYears('From Oct 27 2024 🇨🇳 去年10月27日 🇹🇼 去年10月27日',reference),true);
 assert.equal(hasMismatchedYears('From Oct 27 2024 🇯🇵 2024年10月27日 🇨🇳 2024年10月27日',reference),false);
 assert.equal(hasMismatchedYears('From Oct 27 2025 🇯🇵 昨年10月27日',reference),false);
 assert.equal(hasMismatchedYears('From Oct 27 2024 🇨🇳 2026年10月27日',reference),true);
 assert.equal(hasMismatchedYears('Gates open early 🇨🇳 去年开放',reference),false);
});
