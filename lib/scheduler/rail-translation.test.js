const {test}=require('node:test');
const assert=require('node:assert/strict');
const {hasCorruptRailNames}=require('./run');
test('observed Chuncheon station and line corruptions are blocked',()=>{
 const source='ITX from Yongsan or Gyeongchun from Cheongnyangni to Chuncheon?';
 for(const bad of ['🇯🇵 経営中線から清涼院に行くか？','🇨🇳 从清凉院出发','🇹🇼 從清涼院出發'])
  assert.equal(hasCorruptRailNames(source+'\n\n'+bad),true);
});
test('valid local names or preserved romanization remain eligible',()=>{
 const source='Gyeongchun Line from Cheongnyangni';
 for(const good of ['🇯🇵 清凉里から京春線','🇨🇳 清凉里站的京春线','🇹🇼 清涼里站的京春線','🇯🇵 CheongnyangniからGyeongchun Line'])
  assert.equal(hasCorruptRailNames(source+'\n\n'+good),false);
 assert.equal(hasCorruptRailNames('Jeju guide 🇯🇵 済州の案内'),false);
});
