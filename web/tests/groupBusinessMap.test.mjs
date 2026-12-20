import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { hasLocation } from '../src/tripPlan.ts';
import { placeDisplayLabel } from '../src/placeDisplayKind.ts';

const require=createRequire(import.meta.url),ts=require('typescript');
const nodes=value=>Array.isArray(value)?value.flatMap(nodes):value&&typeof value==='object'?[value,...nodes(value.props?.children)]:[];
const text=value=>Array.isArray(value)?value.map(text).join(''):value&&typeof value==='object'?text(value.props?.children):typeof value==='string'||typeof value==='number'?String(value):'';
const tick=async()=>{for(let n=0;n<4;n++)await Promise.resolve();};
const place=(id,extra={})=>({id,kind:'CAFE',name:id,area:'부산 해운대',address:'등록 주소',lat:35.16,lng:129.16,image:'',note:'',description:'',duration:'',...extra});
function mapsFixture(){
 const calls={maps:[],markers:[],bounds:[],removed:0,loads:0};
 class LatLng{constructor(lat,lng){this.lat=lat;this.lng=lng;}}
 class Bounds{points=[];extend(point){this.points.push(point);}}
 class Map{constructor(element,options){this.options=options;calls.maps.push(this);}setBounds(bounds,...padding){calls.bounds.push({bounds,padding});}relayout(){}}
 class Marker{events={};constructor(options){this.options=options;calls.markers.push(this);}setMap(value){if(value===null)calls.removed++;}}
 const maps={LatLng,LatLngBounds:Bounds,Map,Marker,event:{addListener:(target,name,listener)=>target.events[name]=listener,removeListener:(target,name)=>delete target.events[name]}};
 return{maps,calls};
}
function fixture({key='a'.repeat(32),places=[place('카페')],load,onSelectPlace=()=>{}}={}){
 const{maps,calls}=mapsFixture(),states=[],refs=[],effects=[];let stateCursor=0,refCursor=0,effectCursor=0,tree,queued=[],props={places,onSelectPlace};
 const react={Suspense:'Suspense',useMemo:callback=>callback(),
  useState(initial){const index=stateCursor++;if(!(index in states))states[index]=typeof initial==='function'?initial():initial;return[states[index],value=>states[index]=typeof value==='function'?value(states[index]):value];},
  useRef(initial){return refs[refCursor++]??(refs[refCursor-1]={current:initial});},
  useEffect(callback,dependencies){const index=effectCursor++,old=effects[index];if(!old||dependencies.some((value,n)=>!Object.is(value,old.dependencies[n])))queued.push(()=>{old?.cleanup?.();effects[index]={dependencies,cleanup:callback()};});},
 };
 const jsx=(type,props)=>({type,props});const module={exports:{}};
 const source=readFileSync(new URL('../src/together/GroupBusinessMap.tsx',import.meta.url),'utf8').replaceAll('import.meta.env.VITE_KAKAO_MAP_JAVASCRIPT_KEY',JSON.stringify(key));
 const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 const deps={react,'react/jsx-runtime':{jsx,jsxs:jsx},'lucide-react':{ChevronRight:'ChevronRight',MapPin:'MapPin'},'../KakaoDirectionsMap':{loadKakaoMaps:()=>{calls.loads++;return load?load():Promise.resolve(maps);}},'../LazyMaps':{LazyInterestPlacesMap:'FallbackMap'},'../tripPlan':{hasLocation},'../placeDisplayKind':{placeDisplayLabel}};
 vm.runInNewContext(`(function(require,module,exports){${code}\n})`,{window:new EventTarget(),requestAnimationFrame:callback=>{callback();return 1;},cancelAnimationFrame(){}})(name=>name.endsWith('.css')?{}:deps[name]??(()=>{throw Error('Unexpected dependency '+name);})(),module,module.exports);
 return{calls,render(patch={}){props={...props,...patch};stateCursor=refCursor=effectCursor=0;tree=module.exports.default(props);while(typeof tree.type==='function')tree=tree.type(tree.props);for(const node of nodes(tree))if(node.props?.ref&&!node.props.ref.current)node.props.ref.current={replaceChildren(){}};const pending=queued;queued=[];pending.forEach(run=>run());return tree;},all:predicate=>nodes(tree).filter(predicate),text:()=>text(tree),unmount:()=>effects.forEach(effect=>effect?.cleanup?.())};
}

test('missing/invalid Kakao keys use the existing map with the actual OpenStreetMap provider and exact callbacks',async()=>{
 for(const key of ['', 'not-a-key']){
  const target=place('등록 카페'),selected=[],app=fixture({key,places:[target],onSelectPlace:value=>selected.push(value)});
  app.render();await tick();app.render();assert.equal(app.calls.loads,0);assert.match(app.text(),/OpenStreetMap/);assert.doesNotMatch(app.text(),/카카오맵/);
  const fallback=app.all(node=>node.type==='FallbackMap')[0];assert.equal(fallback.props.places[0],target);fallback.props.onSelectPlace(target);assert.deepEqual(selected,[target]);
 }
});
test('a single verified place keeps a sensible zoom and selects the canonical place only on click',async()=>{
 const selected=[],target=place('비비비당'),app=fixture({places:[target],onSelectPlace:value=>selected.push(value)});
 app.render();await tick();app.render();assert.equal(app.calls.maps.length,1);assert.equal(app.calls.maps[0].options.level,3);assert.equal(app.calls.bounds.length,0);assert.equal(selected.length,0);assert.match(app.text(),/카카오맵 · 1곳/);
 app.calls.markers[0].events.click();assert.deepEqual(selected,[target]);app.unmount();assert.equal(app.calls.removed,1);assert.equal(app.calls.markers[0].events.click,undefined);
});
test('multi-place bounds contain only unique verified coordinates, while unverified records remain in the separate list',async()=>{
 const first=place('카페'),second=place('음식점',{kind:'FOOD',lat:35.18,lng:129.12}),unknown=place('좌표 확인 전',{locationVerified:false});
 const app=fixture({places:[first,first,second,unknown]});app.render();await tick();app.render();
 assert.equal(app.calls.markers.length,2);assert.equal(app.calls.bounds.length,1);assert.equal(app.calls.bounds[0].bounds.points.length,2);assert.deepEqual([...app.calls.bounds[0].padding],[36,36,36,36]);assert.match(app.text(),/위치 확인이 필요한 장소 · 1곳/);app.unmount();
});
test('an SDK failure falls back honestly and missing coordinates never invoke Kakao',async()=>{
 const failed=fixture({load:()=>Promise.reject(new Error('SDK unavailable'))});failed.render();await tick();failed.render();assert.match(failed.text(),/OpenStreetMap/);assert.doesNotMatch(failed.text(),/카카오맵/);
 const unknown=fixture({places:[place('정보 확인 전',{lat:NaN})]});unknown.render();await tick();unknown.render();assert.equal(unknown.calls.loads,0);assert.match(unknown.text(),/OpenStreetMap/);
});
test('a late SDK response after closing cannot build a map and existing markers use the newest callback/record',async()=>{
 let finish;const pending=new Promise(resolve=>{finish=resolve;});const closed=fixture({load:()=>pending});closed.render();closed.unmount();finish(mapsFixture().maps);await tick();assert.equal(closed.calls.maps.length,0);
 const previous=[],current=[],target=place('같은 장소'),app=fixture({places:[target],onSelectPlace:value=>previous.push(value)});
 app.render();await tick();app.render();const updated={...target,description:'새 등록 소개'};app.render({places:[updated],onSelectPlace:value=>current.push(value)});app.calls.markers[0].events.click();assert.deepEqual(previous,[]);assert.deepEqual(current,[updated]);assert.equal(app.calls.maps.length,1);app.unmount();
});


test('saved culture appears with its verified subtype in the map list',async()=>{
 const target=place('문화 장소',{kind:'LEISURE',source:'KAKAO',description:'문화,예술 > 문화시설 > 공연장,연극극장'});
 const app=fixture({places:[target]});app.render();await tick();app.render();
 assert.match(app.text(),/문화시설 · 공연장/);assert.doesNotMatch(app.text(),/레저/);app.unmount();
});
