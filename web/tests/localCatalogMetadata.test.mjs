import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { projectPublicPlanningCatalog, loadPublicPlanningCatalog } from '../server/publicPlanningCatalog.mjs';
import { seedPublicPlaces } from '../server/local/catalog.mjs';
import { createVenueAnswer } from '../server/local/venue-answer.mjs';
import { selectCreationAiCandidates } from '../src/together/creationAiCandidates.ts';
import { interpretCreationPrompt } from '../src/together/creationPlanner.ts';

test('a fresh and a legacy local place catalog preserve verified public addresses and coordinates', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'moimin-catalog-metadata-'));
  const file = join(dir, 'catalog.json');
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE sample_catalog(section TEXT PRIMARY KEY,payload TEXT NOT NULL)');
    const cafe = { id:'cafe', name:'비비비당', kind:'CAFE', area:'부산 해운대', address:'부산 해운대구 달맞이길 239-16',
      locationVerified:true, lat:35.16249, lng:129.18504, description:'가볼 찻집' };
    const privatePlace = { ...cafe, id:'private', personal:true, address:'private address' };
    const unverified = { ...cafe, id:'unknown', locationVerified:false };
    const rows = projectPublicPlanningCatalog([cafe, privatePlace, unverified], () => '부산');
    assert.equal(rows.length, 2);
    assert.equal(rows[0].address, cafe.address);
    assert.equal(rows[0].locationVerified, true);
    assert.equal(rows[1].lat, undefined);
    writeFileSync(file, JSON.stringify(rows));
    assert.deepEqual(await loadPublicPlanningCatalog(file), rows);
    seedPublicPlaces(db, file);
    const read = () => JSON.parse(db.prepare("SELECT payload FROM sample_catalog WHERE section='places'").get().payload);
    assert.equal(read()[0].address, cafe.address);
    assert.equal(read()[0].locationVerified, true);
    const legacy = read().map(place=>place.id==='cafe'?{...place,address:'',locationVerified:false}:place);
    legacy.push({id:'extra',name:'Other source',kind:'FOOD',address:'Existing record'});
    db.prepare("UPDATE sample_catalog SET payload=? WHERE section='places'").run(JSON.stringify(legacy));
    seedPublicPlaces(db, file);
    assert.equal(read()[0].address, cafe.address);
    assert.equal(read()[0].locationVerified, true);
    assert.equal(read().at(-1).address, 'Existing record');
  } finally { db.close(); rmSync(dir,{recursive:true,force:true}); }
});

test('place answer never describes a nonexistent place using a budget-only source', async () => {
  const ranked = { criteria:{issues:[],question:'카페 추천',budgetPerPerson:null}, candidates:[], budget:[{category:'CAFE',label:'카페'}] };
  const service = createVenueAnswer({generate:async()=>{ throw new Error('Budget-only should not call a model'); }});
  assert.equal(service.canAnswer(ranked), false);
  assert.equal((await service.answer(ranked,new AbortController().signal)).ai.reason, 'INSUFFICIENT_EVIDENCE');
});

test('district-scoped appointment drafts include eligible cafes without treating generic meeting verbs as names', () => {
  const cafe = { id:'haeundae-cafe', name:'비비비당', kind:'CAFE', area:'부산 해운대', address:'부산 해운대구 달맞이길 239-16',
    locationVerified:true, lat:35.16249, lng:129.18504, description:'가볼 찻집' };
  const elsewhere = {...cafe,id:'other-cafe',area:'부산 수영구',address:'부산 수영구 광안로 1'};
  const restaurant = {...cafe,id:'food',name:'갈비집',kind:'FOOD'};
  const brief = interpretCreationPrompt('부산 해운대구에서 4명과 카페에 모이는 약속, 1인 예산 2만원',{purpose:'MEETUP'});
  assert.deepEqual(selectCreationAiCandidates(brief, [cafe, elsewhere, restaurant]).map(place => place.id), ['haeundae-cafe']);
});
