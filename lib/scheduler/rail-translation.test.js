const {test}=require('node:test');
const assert=require('node:assert/strict');
const {hasCorruptRailNames,hasCorruptPlaceNames,hasMismatchedWeekdayOrder,hasMismatchedTimes,hasMismatchedYears}=require('./run');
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

test('observed Gwangju and Seongsan corruptions are held, Gyeonggi Gwangju is not',()=>{
 assert.equal(hasCorruptPlaceNames('Gwangju 1913 Songjeong Station Market 🇨🇳 广州1913新田站市场'),true);
 assert.equal(hasCorruptPlaceNames('Gwangju 1913 Songjeong Station Market 🇨🇳 光州1913松汀站市场'),false);
 assert.equal(hasCorruptPlaceNames('Namhansanseong in Gwangju, Gyeonggi 🇨🇳 京畿道广州市'),false);
 for(const bad of ['🇨🇳 从胜山港出发','🇹🇼 從順桑到烏多島','🇯🇵 セソンサン港'])
  assert.equal(hasCorruptPlaceNames('Ferry from Seongsan to Udo '+bad),true);
 assert.equal(hasCorruptPlaceNames('Ferry from Seongsan to Udo 🇨🇳 从城山港到牛岛'),false);
});

test('second and fourth Monday may not become dates or months',()=>{
 const source='The market is closed on the second and fourth Monday of each month.';
 for(const bad of ['🇯🇵 市場は毎月2日と4日曜日に休み','🇯🇵 毎月2日と4日の月曜日は営業停止です','🇯🇵 2、4月の月曜日閉鎖','🇨🇳 市场每月2号和4号星期一休市','🇨🇳 2、4月的星期一闭门','🇹🇼 月初二和初四的星期一則會關閉'])
  assert.equal(hasMismatchedWeekdayOrder(source+' '+bad),true,bad);
 for(const good of ['🇯🇵 毎月第2・第4月曜日は休み','🇯🇵 第2、第4月曜日','🇨🇳 每月第二和第四个星期一休市','🇹🇼 每月第二、第四個星期一休市','🇨🇳 周一到周四11:00-22:00'])
  assert.equal(hasMismatchedWeekdayOrder(source+' '+good),false,good);
 assert.equal(hasMismatchedWeekdayOrder('Closed Mondays 🇯🇵 1月2日の月曜日'),false);
});

test('glossary lists only the places the draft mentions',()=>{
 const {glossaryFor}=require('../curation/place_names');
 assert.deepEqual(glossaryFor('Ferry from Seongsan'),['Seongsan = 城山 (ja), 城山 (zh-Hans), 城山 (zh-Hant)']);
 assert.equal(glossaryFor('Namhansanseong in Gwangju').some(r=>r.startsWith('Gwangju')),false);
 assert.deepEqual(glossaryFor('Ordering coffee'),[]);
});
