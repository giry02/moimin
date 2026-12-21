import test from 'node:test';
import assert from 'node:assert/strict';
import {
  automaticBudgetQuantity, calculateBudgetEstimate, classifyBudgetPrompt, collectBudgetEvidence,
  getSettlementHistory, isBudgetEvidence, isHistoryEntry, validSettlementMonth,
} from '../src/settlementEstimate.ts';
import { createSettlementLedger, finalizeSettlement, saveSettlementExpense, saveSettlementDeposit,
  setSettlementTransferPaid, reopenSettlement } from '../src/settlementModel.ts';

test('Korean prompts preserve distinct food categories and avoid substituted or excluded items',()=>{
  assert.deepEqual(classifyBudgetPrompt('8명 삼겹살 먹고 카페'),{people:8,categories:['PORK','CAFE'],uncertain:false});
  assert.deepEqual(classifyBudgetPrompt('6명 한우와 소주, 주차'),{people:6,categories:['BEEF','DRINK','PARKING'],uncertain:false});
  assert.deepEqual(classifyBudgetPrompt('3명 2박 숙소와 회'),{people:3,categories:['FISH','STAY'],nights:2,uncertain:false});
  assert.deepEqual(classifyBudgetPrompt('4명 회와 카페, 교통, 2박 숙박'),{people:4,categories:['FISH','CAFE','TRANSIT','STAY'],nights:2,uncertain:false});
  assert.deepEqual(classifyBudgetPrompt('4명 회를 빼고 카페'),{people:4,categories:['CAFE'],uncertain:true});
  assert.deepEqual(classifyBudgetPrompt('4명 회식과 카페'),{people:4,categories:['MEAL','CAFE'],uncertain:false});
  assert.deepEqual(classifyBudgetPrompt('4명 회의실 2회 대관'),{people:4,categories:['VENUE'],uncertain:false});
  assert.deepEqual(classifyBudgetPrompt('고기 대신 회'),{categories:['FISH'],uncertain:true});
  assert.deepEqual(classifyBudgetPrompt('카페 없이 점심 식사'),{categories:['MEAL'],uncertain:true});
});

test('recent cost evidence uses weighted per-person average and ignores mixed, future, outdated, and invented current prices',()=>{
  const expense=(title,amount,participantIds,date='2026-12-14',receipt)=>({title,amount,participantIds,date,receipt});
  const receipts=[
    expense('삼겹살',50000,['a','b'],'2026-11-01',{url:'receipt',name:'식사'}),
    expense('돼지고기',90000,['a','b','c','d'],'2026-12-10'),
    expense('[예시] 삼겹살',5000,['a']),
    expense('[예시] 횟집',84000,['a','b']),
    expense('삼겹살과 카페',80000,['a','b']),
    expense('삼겹살',10000,['a'],'2026-12-19'),
    expense('삼겹살',10000,['a'],'2025-12-01'),
    expense('호텔',180000,['a','b']),
  ];
  const evidence=collectBudgetEvidence(receipts,'2026-12-18');
  assert.ok(isBudgetEvidence(evidence));
  assert.deepEqual(evidence.PORK,{low:22500,mid:23333,high:25000,count:2,people:6,receipts:1,examples:0});
  assert.equal(evidence.FISH.examples,1);
  assert.equal(evidence.FISH.mid,42000);
  assert.equal(evidence.CAFE,undefined);
  assert.equal(evidence.STAY,undefined);
  assert.equal(isBudgetEvidence({...evidence,PORK:{...evidence.PORK,examples:100}}),false);
});

test('budget arithmetic exposes quantity, reference assumptions, manually supplied rates and precise reserve',()=>{
  const people=5;
  assert.equal(automaticBudgetQuantity('PARKING',people),2);
  assert.equal(automaticBudgetQuantity('STAY',people,2),6);
  const subtotal=5*25000+6*130000+2*8000+1*20000;
  const result=calculateBudgetEstimate({people,lines:[{id:'PORK'},{id:'STAY',quantity:6},{id:'PARKING'},{id:'VENUE',rate:20000}],reservePercent:10});
  assert.equal(result.subtotal.mid,subtotal);
  assert.equal(result.total.mid,subtotal+Math.ceil(subtotal/10));
  assert.equal(result.perPerson.mid,Math.ceil(result.total.mid/people));
  assert.equal(result.lines[0].source,'reference');
  assert.equal(result.lines[3].source,'manual');
  assert.throws(()=>calculateBudgetEstimate({people,lines:[{id:'PORK',rate:0}],reservePercent:10}));
  assert.throws(()=>calculateBudgetEstimate({people:501,lines:[{id:'PORK'}],reservePercent:10}));
  assert.throws(()=>calculateBudgetEstimate({people,lines:[{id:'PORK'},{id:'PORK'}],reservePercent:10}));
});

test('history shows expense dates and payment confirmation on the Korean calendar without repeated transfers',()=>{
  let ledger=createSettlementLedger([{id:'a',name:'가족'},{id:'b',name:'친구'}]);
  ledger=saveSettlementExpense(ledger,{id:'meal',title:'삼겹살',date:'2026-11-30',payerId:'a',participantIds:['a','b'],amount:60000});
  ledger=saveSettlementDeposit(ledger,{id:'deposit',memberId:'b',amount:10000,date:'2026-12-01'});
  ledger=finalizeSettlement(ledger,'2026-11-30T15:01:00Z');
  assert.ok(validSettlementMonth('2026-12'));
  assert.equal(validSettlementMonth('2026-00'),false);
  const november=getSettlementHistory(ledger,'2026-11','약속','room');
  assert.equal(november[0].spent,60000);
  assert.equal(november[0].batches.length,0);
  const december=getSettlementHistory(ledger,'2026-12','약속','room');
  assert.ok(december.every(isHistoryEntry));
  assert.equal(december[0].date,'2026-12-01');
  assert.equal(december[0].depositTotal,10000);
  assert.equal(december[0].batches[0].paidCount,0);
  const first=ledger.final.transfers[0];
  ledger=reopenSettlement(setSettlementTransferPaid(ledger,first.id,true));
  const reopened=getSettlementHistory(ledger,'2026-12','약속','room');
  assert.equal(reopened[0].batches.length,1);
  assert.equal(reopened[0].batches[0].paidCount,1);
  assert.equal(reopened[0].batches[0].paidAmount,first.amount);
});
