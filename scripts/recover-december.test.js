const test=require('node:test');const assert=require('node:assert/strict');
const {recoveryReceiptGroups}=require('./recover-december');
test('separates live recovery from legacy coverage and excludes errors, skips and mocks',()=>{
 const receipt=(id,r,b)=>({id,recoveryBatch:b,results:{threads:r}});
 const rows=[receipt('a',{id:'R'},'2026-12-12..16'),receipt('b',{id:'R'},'2026-12-12..16'),
 receipt('68fef1c1-e051-4329-ac3f-9fdaac43eed8',{id:'N'}),receipt('x',{id:'unrelated'}),
 receipt('c',{id:'bad',error:'uncertain'},'2026-12-12..16'),receipt('d',{id:'skip',skipped:true},'2026-12-12..16'),
 receipt('e',{id:'mock_1'},'2026-12-12..16')];
 const g=recoveryReceiptGroups(rows,'threads');assert.deepEqual(g.confirmedRecovery,['R']);assert.deepEqual(g.confirmedReserved,['N']);
 assert.deepEqual(recoveryReceiptGroups(rows,'facebook').confirmedRecovery,[]);
});
