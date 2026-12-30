import { operatorObjectId, operatorPreview, requireOperator as require } from './operator-moderation.mjs';

const kinds=new Set(['LANDMARK','FOOD','CAFE','STAY','SHOP','LEISURE']);
const states=new Set(['ACTIVE','CLOSED','DUPLICATE']);
const initialized=new WeakSet();
const size=25;

export function createPlaceControlSchema(db) {
  if(initialized.has(db))return;
  db.exec(`CREATE TABLE IF NOT EXISTS operator_place_controls(
    id TEXT PRIMARY KEY, state TEXT NOT NULL CHECK(state IN ('ACTIVE','CLOSED','DUPLICATE')),
    replacement_id TEXT, fields TEXT NOT NULL, revision INTEGER NOT NULL, changed_at TEXT NOT NULL,
    CHECK((state='DUPLICATE' AND replacement_id IS NOT NULL AND replacement_id<>id) OR (state<>'DUPLICATE' AND replacement_id IS NULL))
  ) STRICT;
  CREATE INDEX IF NOT EXISTS operator_place_state ON operator_place_controls(state,id);
  CREATE TABLE IF NOT EXISTS operator_review_hides(
    review_id TEXT PRIMARY KEY, hidden_at TEXT NOT NULL
  ) STRICT;`);
  initialized.add(db);
}

function clean(value,max,required=false) {
  require(typeof value==='string'&&value.length<=max&&(!required||value.trim())&&!/[\u0000-\u001f\u007f]/u.test(value),400,'INVALID_CATALOG_CHANGE');
  return value.trim();
}

function filters(params) {
  require([...params.keys()].every(key=>['q','after'].includes(key)&&params.getAll(key).length===1),400,'INVALID_CATALOG_FILTER');
  const q=clean(params.get('q')||'',100).toLocaleLowerCase('ko');
  const after=params.get('after')||'';
  require(!after||operatorObjectId(after),400,'INVALID_CATALOG_FILTER');
  return { q, after };
}

const placeSummary=(place,control)=>({id:place.id,name:place.name,kind:place.kind,area:place.area||'',address:place.address||'',
  state:control?.state||'ACTIVE',replacementId:control?.replacement_id||null,revision:Number(control?.revision||0),
  locationVerified:place.locationVerified===true,source:place.source==='KAKAO'?'KAKAO':'CATALOG'});

export function createOperatorPlaces(db,{moderation,now=Date.now}) {
  createPlaceControlSchema(db);
  const publicSource=db.prepare("SELECT payload FROM sample_catalog WHERE section='places' AND length(payload)<=2000000");
  const registered=db.prepare('SELECT payload FROM registered_business_places WHERE id=?');
  const readControl=db.prepare('SELECT * FROM operator_place_controls WHERE id=?');
  const controls=db.prepare('SELECT * FROM operator_place_controls');
  const allPublic=()=>JSON.parse(publicSource.get()?.payload||'[]');
  const rowFor=id=>{
    const row=registered.get(id);
    return row ? JSON.parse(row.payload) : allPublic().find(place=>place.id===id);
  };

  function applyFields(place,control) {
    if(!control)return place;
    const fields=JSON.parse(control.fields);
    if(fields.address!==undefined&&fields.address!==place.address)fields.locationVerified=false;
    return {...place,...fields};
  }
  function projectPlace(place) {
    const control=readControl.get(place.id);
    return control&&control.state!=='ACTIVE' ? null : applyFields(place,control);
  }
  function projectList(places) {
    const configured=new Map(controls.all().map(row=>[row.id,row]));
    return places.flatMap(place=>{
      const control=configured.get(place.id);
      return !control||control.state==='ACTIVE'?[applyFields(place,control)]:[];
    });
  }
  function transaction(work) {
    db.exec('BEGIN IMMEDIATE');
    try { const result=work();db.exec('COMMIT');return result; }
    catch(error){db.exec('ROLLBACK');throw error;}
  }
  function permitted(actor){moderation.assertRole(actor,'OWNER','MODERATOR');}
  function list(params,actor) {
    permitted(actor);
    const {q,after}=filters(params);
    const configured=new Map(controls.all().map(item=>[item.id,item]));
    const publicPlaces=allPublic().filter(item=>operatorObjectId(item.id)&&item.id>after);
    const escaped='%'+q.replace(/[!%_]/g,char=>'!'+char)+'%';
    const providerIds=db.prepare(`SELECT id,payload FROM registered_business_places b LEFT JOIN operator_place_controls o USING(id)
      WHERE b.id>? AND (?='' OR b.id LIKE ? ESCAPE '!' OR b.payload LIKE ? ESCAPE '!' OR o.fields LIKE ? ESCAPE '!')
      ORDER BY b.id LIMIT ?`).all(after,q,escaped,escaped,escaped,250);
    const places=new Map([...publicPlaces,...providerIds.map(item=>JSON.parse(item.payload))].map(item=>[item.id,item]));
    const items=[...places.values()].map(item=>placeSummary(applyFields(item,configured.get(item.id)),configured.get(item.id)))
      .filter(item=>!q||[item.id,item.name,item.area,item.address].some(value=>String(value).toLocaleLowerCase('ko').includes(q)))
      .sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
    return {items:items.slice(0,size),next:items.length>size?items[size-1].id:null};
  }
  function detail(id,actor) {
    permitted(actor);require(operatorObjectId(id),400,'INVALID_CATALOG_PLACE');
    const source=rowFor(id);
    require(source,404,'CATALOG_PLACE_NOT_FOUND');
    const control=readControl.get(id);
    moderation.record(actor,'VIEW_PLACE','CATALOG',id);
    return {place:placeSummary(applyFields(source,control),control)};
  }
  function change(id,input,actor) {
    require(operatorObjectId(id)&&input&&Object.keys(input).every(key=>['name','kind','area','address','state','replacementId','revision','note'].includes(key)),400,'INVALID_CATALOG_CHANGE');
    const state=input.state;
    const replacement=input.replacementId||null;
    const fields={name:clean(input.name,120,true),area:clean(input.area,100),address:clean(input.address,300),kind:input.kind};
    const note=clean(input.note,500,true);
    require(states.has(state)&&kinds.has(fields.kind)&&Number.isSafeInteger(input.revision)&&input.revision>=0
      && (state==='DUPLICATE'?(operatorObjectId(replacement)&&replacement!==id):replacement===null),400,'INVALID_CATALOG_CHANGE');
    return transaction(()=>{
      permitted(actor);
      const source=rowFor(id);
      require(source,404,'CATALOG_PLACE_NOT_FOUND');
      const current=readControl.get(id);
      require(Number(current?.revision||0)===input.revision,409,'CATALOG_CHANGED');
      if(replacement)require(rowFor(replacement)&&(!readControl.get(replacement)||readControl.get(replacement).state==='ACTIVE'),400,'INVALID_CATALOG_REPLACEMENT');
      if(state!=='ACTIVE')require(!db.prepare("SELECT 1 FROM operator_place_controls WHERE replacement_id=? AND state='DUPLICATE'").get(id),409,'CATALOG_IS_REPLACEMENT');
      const patch=Object.fromEntries(Object.entries(fields).filter(([key,value])=>String(source[key]||'')!==value));
      const stamp=new Date(now()).toISOString();
      db.prepare(`INSERT INTO operator_place_controls VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
        state=excluded.state,replacement_id=excluded.replacement_id,fields=excluded.fields,revision=excluded.revision,changed_at=excluded.changed_at`)
        .run(id,state,replacement,JSON.stringify(patch),input.revision+1,stamp);
      moderation.record(actor,'CHANGE_PLACE','CATALOG',id,null,`${state} · ${operatorPreview(note,500)}`,stamp);
      const control=readControl.get(id);
      return {place:placeSummary(applyFields(source,control),control)};
    });
  }
  const reviewRow=`SELECT r.post AS id,r.gid,r.title,r.excerpt,r.published_at,
    json_extract(g.profile,'$.name') AS group_name,h.hidden_at
    FROM public_review_previews r JOIN clubs g ON g.id=r.gid
    LEFT JOIN operator_review_hides h ON h.review_id=r.post WHERE g.published=1`;
  const reviewSummary=row=>({id:row.id,title:operatorPreview(row.title,180),group:operatorPreview(row.group_name,120),createdAt:row.published_at,hidden:!!row.hidden_at});
  function reviews(params,actor) {
    permitted(actor);
    const {q,after}=filters(params);
    const pattern='%'+q.replace(/[!_%]/g,char=>'!'+char)+'%';
    const rows=db.prepare(reviewRow+` AND r.post>? AND (?='' OR r.title LIKE ? ESCAPE '!' OR json_extract(g.profile,'$.name') LIKE ? ESCAPE '!')
      ORDER BY r.post LIMIT ?`).all(after,q,pattern,pattern,size+1);
    return {items:rows.slice(0,size).map(reviewSummary),next:rows.length>size?rows[size-1].id:null};
  }
  function review(id,actor) {
    permitted(actor);require(operatorObjectId(id),400,'INVALID_CATALOG_REVIEW');
    const row=db.prepare(reviewRow+' AND r.post=?').get(id);
    require(row,404,'CATALOG_REVIEW_NOT_FOUND');
    moderation.record(actor,'VIEW_PUBLIC_REVIEW','CATALOG',id);
    return {review:{...reviewSummary(row),excerpt:operatorPreview(row.excerpt,240)}};
  }
  function changeReview(id,input,actor) {
    require(operatorObjectId(id)&&input&&Object.keys(input).sort().join(',')==='hidden,note'&&typeof input.hidden==='boolean',400,'INVALID_CATALOG_REVIEW');
    const note=clean(input.note,500,true);
    return transaction(()=>{
      permitted(actor);
      const row=db.prepare(reviewRow+' AND r.post=?').get(id);
      require(row,404,'CATALOG_REVIEW_NOT_FOUND');
      require(!!row.hidden_at!==input.hidden,409,'CATALOG_CHANGED');
      const stamp=new Date(now()).toISOString();
      if(input.hidden)db.prepare('INSERT INTO operator_review_hides VALUES(?,?)').run(id,stamp);
      else db.prepare('DELETE FROM operator_review_hides WHERE review_id=?').run(id);
      moderation.record(actor,input.hidden?'HIDE_PUBLIC_REVIEW':'RESTORE_PUBLIC_REVIEW','CATALOG',id,null,operatorPreview(note,500),stamp);
      return {review:{...reviewSummary(row),hidden:input.hidden,excerpt:operatorPreview(row.excerpt,240)}};
    });
  }
  function visible(id) {return !readControl.get(id)||readControl.get(id).state==='ACTIVE';}
  return {list,detail,change,reviews,review,changeReview,projectPlace,projectList,visible,
    hiddenIds:()=>db.prepare("SELECT id FROM operator_place_controls WHERE state<>'ACTIVE' ORDER BY id").all().map(row=>row.id)};
}
