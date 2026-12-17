/**
 * Optional mobile integration check. From repository root run
 * npm install --no-save --package-lock=false playwright
 * npx playwright install chromium
 * node scripts/verify-local-feed.mjs
 * A preinstalled runner can also be given via MOIMIN_PLAYWRIGHT_MODULE (file URL)
 * and MOIMIN_CHROMIUM (browser executable). Only disposable local accounts are used.
 */
import { createLocalApi } from '../web/server/local/server.mjs';
import { createServer } from 'vite';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';

const { chromium } = await import(process.env.MOIMIN_PLAYWRIGHT_MODULE || 'playwright');
const root = realpathSync(tmpdir());
const directory = mkdtempSync(join(root, 'moimin-feed-'));
const origin = 'http://127.0.0.1:5309';
const pages = [], calls = [[], []], errors = [];
let api, server, browser;
try {
  // The runner owns the API target, database and all external-provider settings.
  Object.assign(process.env, {
    VITE_MOIMIN_BACKEND: 'local', VITE_ACCOUNT_REVIEW_MODE: '0',
    SPOTLOG_GROUP_BASE: '/', SPOTLOG_PLANNING_AI_DEV_TARGET: '',
  });
  api = createLocalApi({ directory, origin, key: '', onError: e => errors.push(e.message) });
  const name='서울 동네 대화 모임', groupId='e2e-paging-room', activityId='e2e-appointment';
  const pass=randomUUID();
  const users = await Promise.all(['owner','member'].map((item,i)=>api.auth.provision({displayName:i?'테스트참가자':'테스트모임장',email:item+'@moimin.test',password:pass})));
  const command=(i,p_action,p_data)=>api.groups.command(users[i],{p_group_id:groupId,p_action,p_data});
  command(0,'publish',{revision:0,name,kind:'HOBBY',region:'서울',introduction:'우리 동네 대화 모임입니다.',cover:'',publicActivities:[],discovery:{topics:['BOOK'],district:'',style:'NEIGHBORHOOD',recruitment:'OPEN',welcome:'',joinGuide:'',joinMode:'DIRECT'}});
  command(1,'join',{nickname:'참가자',joinMode:'DIRECT',revision:1});
  command(0,'create-appointment',{id:activityId,title:'대화하는 날',date:new Date(Date.now()+7*86400000).toISOString().slice(0,10),endDate:'',kind:'MEETUP',description:'우리 잠깐 만나요.',meetingPoint:'시청'});
  for(let i=1;i<=37;i++){
    command(i%2,'send',{id:randomUUID(),body:'그룹 메시지 '+i});
    command(i%2,'send',{id:randomUUID(),body:'약속 메시지 '+i,activityId});
    command(i%2,'post',{id:'board-'+i,title:'게시글 '+i,body:'함께 읽어요 '+i,category:'FREE'});
  }
  await new Promise(resolve=>api.server.listen(0,'127.0.0.1',resolve));
  process.env.SPOTLOG_DEV_API_TARGET='http://127.0.0.1:'+api.server.address().port;
  server=await createServer({configFile:'web/vite.groups.config.ts',server:{hmr:false,watch:null,port:5309,strictPort:true,host:'127.0.0.1'},logLevel:'error'});
  await server.listen();
  browser = await chromium.launch({ headless: true, executablePath: process.env.MOIMIN_CHROMIUM || undefined });
  for (let i=0;i<2;i++) {
    const context=await browser.newContext({viewport:{width:i?360:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:1,locale:'ko-KR'});
    const login=await context.request.post(origin+'/api/account/email/sign-in',{headers:{Origin:origin,'X-Requested-With':'Spotlog'},data:{email:users[i].email,password:pass}});
    assert.equal(login.status(),200);
    await context.route('**/*',route=>new URL(route.request().url()).origin === origin||route.request().url().startsWith('data:')?route.continue():route.abort());
    const page=await context.newPage();
    pages.push(page); page.setDefaultTimeout(10000);
    page.on('response',res=>{
      const path=res.url().replace(origin,'');
      if(path.startsWith('/api/')){ calls[i].push(path.split('?')[0]); if(res.status()>=400) errors.push(path.split('?')[0] + ' HTTP ' + res.status())}
    });
    page.on('pageerror',e=>{console.error(e.stack);errors.push(e.message);});
    await page.goto(origin+'/#groupchat-'+groupId,{waitUntil:'domcontentloaded'});
    await page.locator('#tg-chat-input').waitFor({timeout:25000});
    await page.getByText('그룹 메시지 37',{exact:true}).waitFor();
    assert.equal(await page.locator('[data-message]').count(),30);
    await page.getByText('이전 대화 불러오기',{exact:true}).click();
    await page.getByText('그룹 메시지 1',{exact:true}).waitFor();
    assert.equal(await page.locator('[data-message]').count(),37);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth), true);
    console.log('loaded 37 messages, no horizontal overflow',i, await page.evaluate(()=>[document.documentElement.scrollWidth,innerWidth]));
  }
  const [a,b]=pages;
  const send=async(page,msg)=>{await page.locator('#tg-chat-input').fill(msg);await page.getByRole('button',{name:'메시지 보내기'}).click();};
  const idleBefore=calls.map(x=>x.length);
  await a.waitForTimeout(5400);
  assert.deepEqual(calls.map(x=>x.length),idleBefore);
  await send(a,'기다리던 저녁 약속');
  await b.getByText('기다리던 저녁 약속',{exact:true}).waitFor();
  await a.waitForTimeout(500);
  assert.equal(await b.locator('[data-message]').count(),38);
  const delta = calls.map((x,i)=>x.slice(idleBefore[i]));
  const roomRequests = delta.map(paths => paths.filter(path => path !== '/api/rpc/moimin_alert_feed'));
  assert.deepEqual(roomRequests,[['/api/rpc/moimin_group_command','/api/rpc/moimin_history'],['/api/rpc/moimin_history']]);
  console.log('active SSE group delta',delta);
  await b.getByRole('button',{name:'대화 검색 열기'}).click();
  const search=b.getByRole('textbox',{name:'대화 검색어'});
  const before=calls[1].length;
  await search.fill('기다리던');
  await b.locator('.tg-search-results').getByText('기다리던 저녁 약속',{exact:true}).waitFor();
  for(let i=0;i<20;i++)await search.fill('메시지 '+i);
  assert.equal(calls[1].length,before);
  console.log('20 searches, zero extra API calls');
  for(const page of pages) {
    await page.goto(origin+'/#activitychat-'+activityId);
    await page.getByText('약속 메시지 37',{exact:true}).waitFor();
    await page.getByText('이전 대화 불러오기',{exact:true}).click();
    await page.getByText('약속 메시지 1',{exact:true}).waitFor();
  }
  await send(b,'약속방에서 보낸 대화');
  await a.getByText('약속방에서 보낸 대화',{exact:true}).waitFor();
  console.log('appointment SSE OK');
  for(const page of pages){
    await page.goto(origin+'/#groupboard-'+groupId);
    await page.getByText('게시글 37',{exact:true}).waitFor();
    await page.getByText('이전 게시글 불러오기',{exact:true}).click();
    await page.getByText('게시글 1',{exact:true}).waitFor();
    await page.getByText('게시글 검색',{exact:true}).click();
    await page.locator('input[aria-label="게시글 제목과 내용 검색"]').fill('함께 읽어요 2');
    await page.getByText('게시글 2',{exact:true}).waitFor();
    assert.equal(await page.locator('.tg-post').count(),11);
    await page.locator('input[aria-label="게시글 제목과 내용 검색"]').fill('');
  }
  const post=await a.request.post(origin+'/api/rpc/moimin_workspace_command',{headers:{Origin:origin,'X-Requested-With':'Spotlog'},data:{p_group_id:groupId,p_action:'post',p_data:{id:'post-new',title:'테스트 나눔',body:'보이시나요',category:'FREE'}}});
  assert.equal(post.status(),200);
  await b.getByText('테스트 나눔',{exact:true}).waitFor();
  assert.equal(await b.locator('.tg-post').count(),38);

  console.log('shared board SSE + filtering OK');
  await b.locator('#tg-post-post-new').getByRole('button',{name:'신고', exact:true}).click();
  await b.getByLabel('신고 사유').selectOption({label:'광고·도배'});
  await b.getByRole('button',{name:'신고 접수',exact:true}).click();
  await b.getByText('신고를 접수했어요.',{exact:true}).waitFor();
  assert.equal(api.db.prepare('SELECT COUNT(*) AS n FROM reports').get().n,1);
  console.log('report submitted');
  await a.getByRole('button',{name:'모임 메뉴',exact:true}).click();
  await a.getByRole('button',{name:/운영진·권한 관리/}).click();
  await a.getByLabel('새 모임장').selectOption(users[1].id);
  await a.getByRole('button',{name:'모임장 위임',exact:true}).click();
  await a.getByRole('button',{name:'확인하고 위임하기',exact:true}).click();
  await a.getByText('모임장을 넘겼어요.',{exact:true}).waitFor();
  assert.equal(api.db.prepare('SELECT owner FROM clubs WHERE id=?').get(groupId).owner,users[1].id);
  await b.getByRole('button',{name:'모임 메뉴',exact:true}).click();
  await b.getByRole('button',{name:/운영진·권한 관리/}).waitFor();
  console.log('ownership transferred and reflected via SSE');
  await a.goto(origin+'/#chats');
  await a.getByText('기다리던 저녁 약속',{exact:true}).waitFor();
  await a.getByText('약속방에서 보낸 대화',{exact:true}).waitFor();
  await b.goto(origin+'/#groupchat-'+groupId);
  await b.locator('#tg-chat-input').waitFor();
  await send(b,'새 대화방 미리보기');
  await a.getByText('새 대화방 미리보기',{exact:true}).waitFor();
  console.log('inbox SSE one-message previews');
  await a.goto(origin+'/#groupboard-'+groupId);
  await a.getByRole('button',{name:'글쓰기',exact:true}).click();
  await a.getByPlaceholder('제목을 적어 주세요').fill('사진글 오늘의 모임');
  await a.getByRole('textbox',{name:'내용',exact:true}).fill('함께한 모임 사진이에요.');
  await a.locator('.tg-photo-editor input[type=file]').setInputFiles('web/public/media/groups/cafe-conversation-20261109.jpg');
  await a.getByLabel('사진 설명',{exact:true}).fill('우리 모임 카페');
  await a.getByRole('button',{name:'게시글 등록',exact:true}).click();
  await b.goto(origin+'/#groupboard-'+groupId);
  await b.getByText('사진글 오늘의 모임',{exact:true}).waitFor();
  const img=b.locator('img[alt="우리 모임 카페"]');
  await img.waitFor();
  await b.waitForFunction(()=>document.querySelector('img[alt="우리 모임 카페"]')?.naturalWidth>0);
  assert.equal((await img.getAttribute('src')).startsWith('/api/media/'),true);
  console.log('shared post upload and second account media OK');
  await Promise.all([a,b].map(page=>page.goto(origin+'/#groupalbum-'+groupId)));
  await a.getByRole('button',{name:'올리기',exact:true}).click();
  await a.getByLabel('사진 설명 · 선택').fill('두 사람이 본 앨범');
  await a.locator('input[type=file][accept*="image/jpeg"]').setInputFiles('web/public/media/groups/cafe-conversation-20261109.jpg');
  await b.getByRole('button',{name:/두 사람이 본 앨범/}).click();
  await b.getByLabel('앨범 댓글').fill('또 만나요!');
  await b.getByRole('button',{name:'댓글 등록',exact:true}).click();
  await a.getByRole('button',{name:/두 사람이 본 앨범 · 댓글 1개/}).click();
  await a.getByText('또 만나요!',{exact:true}).waitFor();
  console.log('group album photo and comment synchronized');
  await b.goto(origin+'/#groupboard-'+groupId);
  await b.getByText('사진글 오늘의 모임',{exact:true}).waitFor();
  await a.goto(origin+'/#profile');
  await a.getByRole('button',{name:'계정 관리',exact:true}).click();
  await a.getByRole('button',{name:'회원 탈퇴',exact:true}).click();
  await a.getByLabel('현재 비밀번호',{exact:true}).fill(pass);
  await a.getByRole('checkbox',{name:'삭제 내용을 확인했고 탈퇴할게요.'}).check();
  await a.getByRole('button',{name:'탈퇴하기',exact:true}).click();
  await a.getByText('탈퇴가 완료됐어요.',{exact:true}).waitFor();
  await b.getByText('사진글 오늘의 모임',{exact:true}).waitFor({state:'detached'});
  await b.getByText('삭제된 게시글',{exact:true}).first().waitFor();
  assert.equal(api.db.prepare('SELECT COUNT(*) AS n FROM users WHERE id=?').get(users[0].id).n,0);
  assert.equal(api.db.prepare('SELECT COUNT(*) AS n FROM media').get().n,0);
  console.log('deletion via account UI, second account redacted, media gone');
  assert.deepEqual(errors,[]);
  console.log('PASS · local mobile chat, feed, moderation and account deletion');
} finally {
  await browser?.close();
  await api?.close();
  await server?.close();
  // Only remove the directory this process just created under the OS temp root.
  assert.equal(dirname(realpathSync(directory)),root);
  assert.match(basename(directory), /^moimin-feed-[a-zA-Z0-9]{6}$/);
  rmSync(directory, { recursive: true, maxRetries: 3 });
}
