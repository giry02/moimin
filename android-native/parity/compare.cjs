// Run only with the separate -QaPackage build on an Android Studio emulator.
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const {chromium,_android:android}=require(process.env.PLAYWRIGHT_CORE||'D:/Moimin-Android-QA/test-tools/node_modules/playwright-core');
const sameDevice=process.argv.includes('--same-device');
const out=path.join(__dirname,'build','compare');
fs.mkdirSync(out,{recursive:true});
const origin='https://giry02.github.io/moimin/';
const pkg='kr.moimin.android.parityqa';
const seen={}, errors=[];
const tabs=['홈','모임 찾기','내 모임','대화함','마이'];
const button=(p,name)=>p.getByRole('button',{name,exact:true});
const nav=p=>p.getByRole('navigation',{name:'하단 메뉴'});
const sel=(s)=>s.replace(/\s+/g,' ').trim();
async function visit(page,kind) {
  const results=seen[kind]={};
  page.setDefaultTimeout(15500);
  page.on('pageerror',e=>errors.push([kind,e.name]));
  page.on('response',r=>{if(r.url().startsWith(origin)&&r.status()>=400)errors.push([kind,r.status(),new URL(r.url()).pathname])});
  const capture=async(name,locator,wait=410)=>{
    await locator.first().waitFor({state:'visible'});
    await page.waitForTimeout(wait);
    await page.evaluate(()=>Promise.race([document.fonts.ready.then(()=>Promise.all([...document.images].filter(i=>i.complete).map(i=>i.decode().catch(()=>{})))),new Promise(resolve=>setTimeout(resolve,1700))]));
    const snapshot=await page.evaluate(()=>{
      const round=n=>Math.round(n);
      const box=e=>{const b=e.getBoundingClientRect();return [b.x,b.y,b.width,b.height].map(round)};
      const names=[...document.querySelectorAll('nav[aria-label="하단 메뉴"] button')].map(e=>e.querySelector('span').textContent);
      return {width:innerWidth,height:innerHeight,scroll:document.documentElement.scrollWidth-innerWidth,hash:location.hash,
        buttons:names, navBox:[...document.querySelectorAll('nav[aria-label="하단 메뉴"] button')].map(box),
        headings:[...document.querySelectorAll('h1,h2,h3')].map(e=>e.innerText).filter(Boolean).slice(0,12),
        components:[...document.querySelectorAll('.screen-header,.group-home-appointments,.group-site-hero,.group-site-tabbar,.group-site-member,.group-home-appointments__row')].map(e=>[e.className,box(e)]),
        broken:[...document.images].filter(e=>e.complete&&!e.naturalWidth&&e.getBoundingClientRect().height>0).length,
        scripts:[...document.querySelectorAll('script[type="module"][src], link[rel="stylesheet"]')].map(e=>new URL(e.href||e.src).pathname).sort(),
      };
    });
    assert.equal(snapshot.broken,0,'missing pictures on '+name);
    assert.ok(snapshot.scroll<=1,'horizontal overflow on '+name);
    if(snapshot.buttons.length)assert.deepEqual(snapshot.buttons,tabs);
    results[name]=snapshot;
    console.log(kind,name,snapshot.hash,snapshot.headings.slice(0,3).join(' / '));
    await page.screenshot({path:path.join(out,kind+'-'+name+'.png')});
  };
  if(kind==='web'||page.url()!==origin+'#home')await page.goto(origin+'#home',{waitUntil:'domcontentloaded',timeout:30000});
  console.log(kind,'loaded',page.url().split('#')[1]);
  await capture('guest',button(page,'로그인'),900);
  await button(page,'로그인').click();
  const dialog=page.getByRole('dialog').last();
  await capture('login',dialog.getByRole('link',{name:'검수 계정으로 체험하기'}));
  await button(dialog,'이메일로 로그인').click();
  await dialog.locator('input[type=email]').waitFor();
  assert.equal(await dialog.locator('input[type=email]').inputValue(),'');
  assert.equal(await dialog.locator('input[type=password]').inputValue(),'');
  await dialog.getByRole('link',{name:'검수 계정으로 체험하기'}).click();
  await page.waitForURL('**?demo=login#profile');
  await dialog.getByText('화면 확인용 계정',{exact:true}).waitFor();
  assert.ok((await dialog.locator('input[type=email]').inputValue()).endsWith('.test'));
  assert.ok((await dialog.locator('input[type=password]').inputValue()).length>0);
  await button(dialog,'이메일로 로그인').click();
  await button(page,'계정 관리').waitFor();
  await capture('profile',button(page,'계정 관리'));
  const open=async name=>{
    await button(nav(page),name).click();
    await page.waitForFunction(t=>document.querySelector('nav button[aria-current="page"] span')?.textContent===t,name);
  };
  await open('홈');
  const filters=page.getByRole('group',{name:'약속 종류'});
  await capture('home',filters);
  assert.deepEqual((await filters.getByRole('button').allTextContents()).map(sel),['전체','가족','친구','모임','개인','일회성']);
  await button(filters,'가족').click();
  const busan=page.locator('.group-home-appointments__row').filter({hasText:'부산 가족여행'}).first();
  await capture('family',busan);
  await open('모임 찾기');
  await capture('find',page.getByRole('heading',{name:'모임 찾기',exact:true}),900);
  await open('내 모임');
  await capture('mine',page.getByText('우리 가족 여행',{exact:true}),800);
  await open('대화함');
  await capture('inbox',nav(page),600);
  await open('홈');
  await button(filters,'가족').click();
  await busan.click();
  const directions=button(page,'부산역 2번 출구 · 길찾기');
  await capture('trip',directions,1700);
  await page.locator('[data-kakao-map-state="ready"]').first().waitFor();
  await directions.click();
  const panel=page.locator('.google-directions-options');
  await capture('directions',panel.locator('[data-kakao-map-state="ready"]'),600);
  for(const mode of ['대중교통','자동차','도보'])await button(panel,mode).waitFor();
  fs.writeFileSync(path.join(out,kind+'.json'),JSON.stringify(results,null,2));
}
(async()=>{
  const device=(await android.devices()).find(d=>d.serial()===(process.env.ANDROID_SERIAL||'emulator-5566'));
  assert(device&&device.serial().startsWith('emulator-'));
  const browser=sameDevice?null:await chromium.launch({executablePath:process.env.BROWSER_EXE||'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',headless:true});
  try{
    if(sameDevice){
      const ref=await (await device.webView({pkg:'kr.moimin.android.webref'},{timeout:14000})).page();
      await visit(ref,'live');
      seen.web=seen.live;
      seen.apk=JSON.parse(fs.readFileSync(path.join(out,'apk.json'),'utf8'));
    }else{
    const apk=await (await device.webView({pkg},{timeout:14000})).page();
    const settings=await apk.evaluate(()=>({viewport:{width:innerWidth,height:innerHeight},deviceScaleFactor:devicePixelRatio,userAgent:navigator.userAgent}));
    const ref=await browser.newPage({...settings,isMobile:true,hasTouch:true,locale:'ko-KR',timezoneId:'Asia/Seoul'});
    console.log('viewport',settings.viewport);
    const both=await Promise.race([Promise.allSettled([visit(ref,'web'),visit(apk,'apk')]),new Promise((_,reject)=>setTimeout(()=>reject(Error('Comparison timeout')),68000).unref())]);
    for(const result of both)if(result.status==='rejected')console.error(result.reason.stack?.slice(0,850));
    assert(both.every(r=>r.status==='fulfilled'));
    }
    const report=[];
    for(const [name,a] of Object.entries(seen.web)){
      const b=seen.apk[name];
      for(const field of ['hash','buttons','headings','scripts','width','height'])assert.deepEqual(b[field],a[field],name+' '+field);
      const diff=(one,two)=>Math.max(0,...one.map((v,i)=>Math.abs(two[i]-v)));
      const navDelta=diff(a.navBox.flat(),b.navBox.flat());
      assert(navDelta<=2);
      assert.deepEqual(a.components.map(v=>v[0]),b.components.map(v=>v[0]));
      const layoutDelta=diff(a.components.flatMap(v=>v[1]),b.components.flatMap(v=>v[1]));
      report.push({name,navDelta,layoutDelta});
    }
    console.table(report);
    console.log('Errors',errors);assert.equal(errors.length,0);
    fs.writeFileSync(path.join(out,sameDevice?'same-device.json':'compare.json'),JSON.stringify(report,null,2));
  }finally{await device.close();if(browser)await browser.close()}
})().catch(e=>{console.error(e.message);process.exitCode=1});
