// 2026-12-26: 번역 AI가 지명을 소리로 지어냈다(성산→胜山/顺桑, 광주→广州). 원문에 나온 지명만 프롬프트에 붙인다.
// [영문, 일본어, 간체, 번체]
const PLACE_NAMES = [
  ['Seongsan', '城山', '城山', '城山'],
  ['Udo', '牛島', '牛岛', '牛島'],
  ['Jeju', '済州', '济州', '濟州'],
  ['Songjeong', '松汀', '松汀', '松汀'],
  ['Gyeongju', '慶州', '庆州', '慶州'],
  ['Donggung', '東宮', '东宫', '東宮'],
  ['Wolji', '月池', '月池', '月池'],
  ['Jeonju', '全州', '全州', '全州'],
  ['Busan', '釜山', '釜山', '釜山'],
  ['Haeundae', '海雲台', '海云台', '海雲臺'],
  ['Incheon', '仁川', '仁川', '仁川'],
  ['Suwon', '水原', '水原', '水原'],
  ['Daegu', '大邱', '大邱', '大邱'],
  ['Daejeon', '大田', '大田', '大田'],
  ['Gangneung', '江陵', '江陵', '江陵'],
  ['Sokcho', '束草', '束草', '束草'],
  ['Chuncheon', '春川', '春川', '春川'],
  ['Cheongnyangni', '清凉里', '清凉里', '清涼里'],
  ['Han River', '漢江', '汉江', '漢江'],
  ['Seoullo 7017', 'ソウル路7017', '首尔路7017', '首爾路7017'],
  ['Namdaemun', '南大門', '南大门', '南大門'],
  ['Myeongdong', '明洞', '明洞', '明洞'],
  ['Gyeongbokgung', '景福宮', '景福宫', '景福宮'],
  ['Changdeokgung', '昌徳宮', '昌德宫', '昌德宮'],
  ['Deoksugung', '徳寿宮', '德寿宫', '德壽宮'],
  ['Namhansanseong', '南漢山城', '南汉山城', '南漢山城'],
  // Camellia Hill captions must keep the plant species, not roses or cherry blossoms.
  ['camellia', 'ツバキ', '山茶花', '山茶花']
];

// 경기도 광주(남한산성)는 실제로 廣州/广州라서 전라도 광주(光州)와 구분한다.
const isGyeonggiGwangju = (text) => /Gyeonggi|Namhansanseong/i.test(text);
const mentions = (text, name) => new RegExp(`\\b${name}\\b`, 'i').test(text);

const glossaryFor = (text) => {
  const rows = PLACE_NAMES.filter(([name]) => mentions(text, name));
  if (mentions(text, 'Gwangju') && !isGyeonggiGwangju(text)) rows.push(['Gwangju', '光州', '光州', '光州']);
  return rows.map(([name, ja, hans, hant]) => `${name} = ${ja} (ja), ${hans} (zh-Hans), ${hant} (zh-Hant)`);
};

module.exports = { glossaryFor, isGyeonggiGwangju };
