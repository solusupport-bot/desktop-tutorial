const {test}=require('node:test');
const assert=require('node:assert/strict');
const {OTHER_COUNTRY,KOREA_SIGNAL}=require('../lib/ingestion/topic_match');
test('explicit Florida location cannot qualify a Korean War memorial clip as a Korea scene',()=>{
 for(const tags of ['American flag, United States, Korean War memorial, Freedom Lake Park, Pinellas Park, Florida','korean war memorial, united states','Korean War, Pinellas Park']){
  assert.equal(KOREA_SIGNAL.test(tags),true);
  assert.equal(OTHER_COUNTRY.test(tags),true);
 }
 assert.equal(OTHER_COUNTRY.test('Seoul, Yongsan, South Korea, war memorial courtyard'),false);
});
