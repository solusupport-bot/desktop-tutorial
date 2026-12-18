const test=require('node:test');const assert=require('node:assert/strict');
const {recoveryReceiptGroups,canAttemptRecovery}=require('./recover-december');
test('separates live recovery from legacy coverage and excludes errors, skips and mocks',()=>{
 const receipt=(id,r,b)=>({id,recoveryBatch:b,results:{threads:r}});
 const rows=[receipt('a',{id:'R'},'2026-12-12..16'),receipt('b',{id:'R'},'2026-12-12..16'),
 receipt('68fef1c1-e051-4329-ac3f-9fdaac43eed8',{id:'N'}),receipt('x',{id:'unrelated'}),
 receipt('c',{id:'bad',error:'uncertain'},'2026-12-12..16'),receipt('d',{id:'skip',skipped:true},'2026-12-12..16'),
 receipt('e',{id:'mock_1'},'2026-12-12..16')];
 const g=recoveryReceiptGroups(rows,'threads');assert.deepEqual(g.confirmedRecovery,['R']);assert.deepEqual(g.confirmedReserved,['N']);
 assert.deepEqual(recoveryReceiptGroups(rows,'facebook').confirmedRecovery,[]);
});
test('an old final visual rejection never reuses the same source clip',()=>{
 const now=100*3600000;
 assert.equal(canAttemptRecovery({at:0,count:1,reason:'cut rejected'},'video',now),false);
 assert.equal(canAttemptRecovery(undefined,'video',now),true);
});
test('temporary failures retain twelve-hour spacing and the three-attempt limit',()=>{
 const prev={at:0,count:1,reason:'clip download: timeout'};
 assert.equal(canAttemptRecovery(prev,'video',11*3600000),false);
 assert.equal(canAttemptRecovery(prev,'video',12*3600000),true);
 assert.equal(canAttemptRecovery({...prev,count:3},'video',24*3600000),false);
 assert.equal(canAttemptRecovery({...prev,reason:'no fresh track'},'video',1000),true);
 assert.equal(canAttemptRecovery({at:0,count:1,reason:'photo mismatch'},'photo',13*3600000),true);
});
