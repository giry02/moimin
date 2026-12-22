import { listenLoopback } from './helpers/listen-loopback.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign, verify } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import Database from 'libsql';
import { compatibleLibsqlDatabase } from '../server/cloud/database.mjs';
import { createLocalApi } from '../server/local/server.mjs';
import { draftPolicies, signupConsentPayload } from '../src/accountPolicies.ts';

const published = {
  ...structuredClone(draftPolicies), status: 'PUBLISHED',
  operator: { name: 'fixture', address: 'fixture address', email: 'operator@example.test' },
  documents: draftPolicies.documents.map(doc => ({ ...doc, version: 'oauth-test-1' })),
};
const consent = signupConsentPayload(published,{ terms:true, collection:true, age:true, marketing:false });
const signing = generateKeyPairSync('rsa',{modulusLength:2048});
const apple = generateKeyPairSync('ec',{namedCurve:'P-256'});
const key = { ...signing.publicKey.export({format:'jwk'}), kid:'fixture-key', alg:'RS256',use:'sig' };
const issuer = { google:'https://accounts.google.com',kakao:'https://kauth.kakao.com',apple:'https://appleid.apple.com' };
const tokenPaths = {'https://oauth2.googleapis.com/token':'google','https://kauth.kakao.com/oauth/token':'kakao',
  'https://appleid.apple.com/auth/token':'apple','https://nid.naver.com/oauth2.0/token':'naver'};
const jwksPaths = new Set(['https://www.googleapis.com/oauth2/v3/certs','https://kauth.kakao.com/.well-known/jwks.json','https://appleid.apple.com/auth/keys']);
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const sha = value => createHash('sha256').update(value).digest('base64url');
const jwt = claims => {
  const base = encode({alg:'RS256',kid:key.kid}) + '.' + encode(claims);
  return base + '.' + sign('RSA-SHA256',Buffer.from(base),signing.privateKey).toString('base64url');
};
const origin = 'http://127.0.0.1:5348';
const epoch = Date.UTC(2026,11,17,1,0,0);

async function fixture(t, { policies = published, sendCode, libsql = false, applePem = false } = {}) {
  const tempRoot = realpathSync(tmpdir());
  const directory = mkdtempSync(join(tempRoot,'moimin-oauth-'));
  const appleKey = join(directory, 'apple-fixture.pem');
  writeFileSync(appleKey,apple.privateKey.export({format:'pem',type:'pkcs8'}),{mode:0o600});
  const flows = new Map(), checks = [];
  let now = epoch;
  const env = {
    MOIMIN_OAUTH_GOOGLE_CLIENT_ID:'google-fixture-id', MOIMIN_OAUTH_GOOGLE_CLIENT_SECRET:'fixture-google-secret',
    MOIMIN_OAUTH_KAKAO_CLIENT_ID:'kakao-fixture-id', MOIMIN_OAUTH_KAKAO_CLIENT_SECRET:'fixture-kakao-secret',
    MOIMIN_OAUTH_NAVER_CLIENT_ID:'naver-fixture-id', MOIMIN_OAUTH_NAVER_CLIENT_SECRET:'fixture-naver-secret',
    MOIMIN_OAUTH_APPLE_CLIENT_ID:'apple-fixture-id', MOIMIN_OAUTH_APPLE_TEAM_ID:'ABCDEFGHIJ',
    MOIMIN_OAUTH_APPLE_KEY_ID:'1234567890',
    ...(applePem ? { MOIMIN_OAUTH_APPLE_PRIVATE_KEY_PEM:apple.privateKey.export({format:'pem',type:'pkcs8'}) }
      : {MOIMIN_OAUTH_APPLE_PRIVATE_KEY_FILE:appleKey}),
  };
  const fetcher = async (url, opts) => {
    assert.equal(opts.redirect,'error');
    if (jwksPaths.has(url)) return Response.json({keys:[key]});
    if (url === 'https://openapi.naver.com/v1/nid/me') {
      assert.match(opts.headers.Authorization,/^Bearer .+/);
      return Response.json({resultcode:'00',response:{id:'naver-subject',name:'네이버 검수'}});
    }
    const provider = tokenPaths[url];
    assert.ok(provider,'unexpected provider URL');
    const record = flows.get(opts.body.get('code'));
    assert.ok(record,'unknown provider code');
    const params = record.url.searchParams;
    assert.equal(opts.method,'POST');
    assert.equal(opts.body.get('client_id'),params.get('client_id'));
    if (provider === 'naver') assert.equal(opts.body.get('state'),params.get('state'));
    else assert.equal(opts.body.get('redirect_uri'),params.get('redirect_uri'));
    if (provider === 'google' || provider === 'kakao') {
      assert.equal(params.get('code_challenge_method'),'S256');
      assert.equal(sha(opts.body.get('code_verifier')),params.get('code_challenge'));
    }
    if (provider === 'apple') {
      const [header, payload, signature] = opts.body.get('client_secret').split('.');
      assert.deepEqual(JSON.parse(Buffer.from(header,'base64url')),{alg:'ES256',kid:'1234567890'});
      const claims = JSON.parse(Buffer.from(payload,'base64url'));
      assert.equal(claims.iss,'ABCDEFGHIJ');
      assert.equal(claims.sub,params.get('client_id'));
      assert.equal(claims.aud,'https://appleid.apple.com');
      assert.equal(claims.exp,claims.iat+300);
      assert.ok(verify('sha256',Buffer.from(header+'.'+payload),{key:apple.publicKey,dsaEncoding:'ieee-p1363'},Buffer.from(signature,'base64url')));
    }
    checks.push(provider);
    if (provider === 'naver') return Response.json({access_token:'synthetic-token',token_type:'bearer'});
    const seconds = Math.floor(now/1000);
    return Response.json({id_token:jwt({ iss:issuer[provider],aud:params.get('client_id'),
      sub:record.subject || provider+'-subject',nonce:params.get('nonce'),exp:seconds+300,iat:seconds,
      email:'already@example.test',email_verified:true,name:'OAuth 검수',...record.claims })});
  };
  const db = libsql ? compatibleLibsqlDatabase(new Database(':memory:')) : undefined;
  const api = createLocalApi({directory,origin,db,auth:{policies,sendCode,now:()=>now,oauth:{env,fetcher,allowHttp:true}}});
  await listenLoopback(api.server);
  const base = 'http://127.0.0.1:'+api.server.address().port;
  t.after(async()=>{
    await api.close();
    assert.equal(dirname(realpathSync(directory)),tempRoot);
    assert.match(directory,/moimin-oauth-[a-zA-Z0-9]+$/);
    rmSync(directory,{recursive:true,force:true});
  });
  const cookies = new Map();
  const header = jar => [...jar].map(([name,value])=>name+'='+value).join('; ');
  function storeCookies(jar,res) {
    for(const ref of res.headers.getSetCookie()){
      const [name,value] = ref.split(';')[0].split('=');
      if(value)jar.set(name,value);else jar.delete(name);
    }
  }
  async function request(path,{ body, jar = cookies, android = false, token, actor } = {}) {
    const headers = android ? {'X-Moimin-Client':'android'} : { Origin:origin,'X-Requested-With':'Spotlog',Cookie:header(jar) };
    if (token) headers.Authorization = 'Bearer '+token;
    if (actor !== undefined) headers['X-Moimin-Actor'] = actor;
    if(body !== undefined) headers['Content-Type']='application/json';
    const res = await fetch(base+'/api/account'+path,{headers,method:body===undefined?'GET':'POST',
      body:JSON.stringify(body),redirect:'manual'});
    storeCookies(jar,res);
    return { status:res.status, body:await res.json() };
  }
  async function start(provider, ctx = {}) {
    const result = await request('/oauth/'+provider+'/start',{body:{returnTo:'/#profile',intent:'login'},...ctx});
    assert.equal(result.status,200);
    return {url:new URL(result.body.authorizeUrl),challenge:result.body.challenge};
  }
  async function callback(provider, flow, { code = provider+'-fixture-code', jar = cookies, claims, subject, state, callbackProvider=provider, error } = {}) {
    flows.set(code,{...flow,claims,subject});
    const form = new URLSearchParams({state:state ?? flow.url.searchParams.get('state'),...(error ? {error} : {code})});
    const path = '/api/account/oauth/'+callbackProvider+'/callback';
    const res = await fetch(base+path+(provider==='apple'?'':'?'+form),{
      ...(provider==='apple'?{method:'POST',body:form}:{}),redirect:'manual',
    });
    storeCookies(jar,res);
    return res;
  }
  return { ...api, request, start, callback, cookies, header, checks, advance:ms=>{now+=ms;} };
}

test('browser OAuth registration uses issuer identity, independent browser binding, explicit consent and session lifecycle',async t=>{
  const f = await fixture(t);
  const original = await f.auth.provision({displayName:'Existing account',email:'already@example.test',password:'original password'});
  assert.deepEqual((await f.request('/social/methods')).body,['KAKAO','NAVER','GOOGLE','APPLE']);
  const guest = new Map(), callbackOnly = new Map();
  const flow = await f.start('google');
  const callback = await f.callback('google',flow,{jar:callbackOnly});
  assert.equal(callback.status,303);
  assert.equal(callback.headers.get('location'),'/#profile');
  assert.match(callback.headers.getSetCookie()[0],/HttpOnly; SameSite=Strict/);
  assert.deepEqual((await f.request('/social/session',{jar:callbackOnly})).body,{state:'GUEST'});
  assert.deepEqual((await f.request('/social/session')).body,{state:'GUEST'});
  f.cookies.set('moimin_oauth_result',callbackOnly.get('moimin_oauth_result'));
  assert.equal((await f.callback('google',flow)).status,400);
  assert.deepEqual((await f.request('/social/session')).body,{state:'PENDING_SIGNUP',provider:'GOOGLE'});
  assert.equal((await f.request('/social/signup',{body:{}})).status,412);
  const created = await f.request('/social/signup',{body:consent});
  assert.equal(created.body.provider,'GOOGLE');
  assert.notEqual(created.body.id,original.id);
  assert.equal(created.body.email,original.email);
  const normalLogin = await f.request('/email/sign-in',{jar:guest,body:{email:original.email,password:'original password'}});
  assert.equal(normalLogin.body.id,original.id);
  assert.deepEqual((await f.request('/social/session')).body,{state:'SIGNED_IN',user:created.body});
  assert.equal((await f.request('/sign-out',{body:{}})).status,200);
  const returning = await f.start('google');
  await f.callback('google',returning,{code:'second-provider-code'});
  assert.equal((await f.request('/social/session')).body.user.id,created.body.id);
  f.advance(300001);
  assert.equal((await f.request('/delete',{body:{confirmed:true}})).status,403);
});

test('OAuth callbacks reject wrong provider, nonce and unsafe return paths without signing in',async t=>{
  const f = await fixture(t);
  assert.equal((await f.request('/oauth/google/start',{body:{returnTo:'//other.example',intent:'login'}})).status,400);
  assert.equal((await f.request('/oauth/google/start',{body:{returnTo:'/%2Fother.example',intent:'login'}})).status,400);
  const flow = await f.start('kakao');
  assert.equal((await f.callback('kakao',flow,{callbackProvider:'google'})).status,400);
  assert.equal((await f.callback('kakao',flow,{state:'x'.repeat(43)})).status,400);
  assert.equal((await f.callback('kakao',flow,{claims:{nonce:'wrong'}})).status,303);
  assert.deepEqual((await f.request('/social/session')).body,{state:'GUEST',authError:'OAUTH_FAILED'});
  assert.deepEqual((await f.request('/social/session')).body,{state:'GUEST'});
  assert.deepEqual(f.checks,['kakao']);
});

test('native Naver authorization uses challenge-protected one-time bearer handoff and social consent',async t=>{
  const f = await fixture(t);
  const flow = await f.start('naver',{android:true});
  assert.match(flow.challenge,/^[\w-]{43}$/);
  assert.notEqual(flow.challenge,flow.url.searchParams.get('state'));
  assert.equal((await f.request('/oauth/native-status',{android:true,body:{challenge:flow.challenge}})).body.state,'PENDING_AUTH');
  const response = await f.callback('naver',flow);
  assert.equal(response.status,200);
  const handoff = await response.text();
  assert.match(handoff,/moimin-auth:\/\/return/);
  assert.ok(!handoff.includes(flow.challenge));
  assert.equal((await f.request('/oauth/native-status',{body:{challenge:flow.challenge}})).status,403);
  assert.equal((await f.request('/oauth/native-status',{android:true,body:{challenge:'e'.repeat(43)}})).body.state,'PENDING_AUTH');
  assert.deepEqual((await f.request('/oauth/native-status',{android:true,body:{challenge:flow.challenge}})).body,{state:'PENDING_SIGNUP',provider:'NAVER'});
  const result = await f.request('/oauth/native-signup',{android:true,body:{challenge:flow.challenge,expectedProvider:'NAVER',consent}});
  assert.equal(result.body.user.provider,'NAVER');
  assert.match(result.body.token,/^[\w-]{43}$/);
  assert.equal((await f.request('/oauth/native-status',{android:true,body:{challenge:flow.challenge}})).body.state,'PENDING_AUTH');
  const auth = {android:true,token:result.body.token};
  assert.equal((await f.request('/social/session',auth)).body.user.id,result.body.user.id);
  assert.equal((await f.request('/delete',{...auth,body:{confirmed:true,expectedUserId:result.body.user.id}})).status,200);
  assert.deepEqual((await f.request('/social/session',auth)).body,{state:'GUEST'});
});

test('Apple form-post callback supports signed OIDC and leaves new registration closed under draft policies',async t=>{
  const f = await fixture(t,{policies:draftPolicies});
  const flow = await f.start('apple');
  assert.equal(flow.url.searchParams.get('response_mode'),'form_post');
  assert.equal((await f.callback('apple',flow)).status,303);
  assert.deepEqual((await f.request('/social/session')).body,{state:'GUEST',authError:'OAUTH_SIGNUP_UNAVAILABLE'});
  assert.deepEqual(f.checks,['apple']);
});

test('Apple serverless PEM secret supports native signup and subsequent login without a key file', async t => {
  const f = await fixture(t,{applePem:true});
  const flow = await f.start('apple',{android:true});
  assert.equal((await f.callback('apple',flow)).status,200);
  const options = {android:true,body:{challenge:flow.challenge}};
  assert.deepEqual((await f.request('/oauth/native-status',options)).body,{state:'PENDING_SIGNUP',provider:'APPLE'});
  const created = await f.request('/oauth/native-signup',{android:true,body:{challenge:flow.challenge,expectedProvider:'APPLE',consent}});
  assert.equal(created.body.user.provider,'APPLE');
  const returning = await f.start('apple',{android:true});
  assert.equal((await f.callback('apple',returning,{code:'returning-apple'})).status,200);
  const login = await f.request('/oauth/native-status',{android:true,body:{challenge:returning.challenge}});
  assert.equal(login.body.state,'SIGNED_IN');
  assert.equal(login.body.user.id,created.body.user.id);
});

const linkBody = password => ({ returnTo:'/#profile', intent:'link', password });
test('browser account linking reauthenticates its original cookie session and supports subsequent social login',async t=>{
  const f=await fixture(t,{policies:draftPolicies});
  const original=await f.auth.provision({displayName:'Browser member',email:'browser-link@example.test',password:'browser password'});
  const other=await f.auth.provision({displayName:'Other browser',email:'other-browser@example.test',password:'other password'});
  const otherJar=new Map();
  await f.request('/email/sign-in',{body:{email:original.email,password:'browser password'}});
  await f.request('/email/sign-in',{jar:otherJar,body:{email:other.email,password:'other password'}});
  assert.equal((await f.request('/oauth/kakao/start',{body:linkBody('wrong password')})).status,403);
  const first=await f.start('kakao',{body:linkBody('browser password')});
  const callback=await f.callback('kakao',first);assert.equal(callback.status,303);
  for(const key of ['moimin_oauth','moimin_oauth_result'])otherJar.set(key,f.cookies.get(key));
  const stolen=await f.request('/social/session',{jar:otherJar});assert.equal(stolen.body.user.id,other.id);
  assert.deepEqual((await f.request('/oauth/linked-methods',{jar:otherJar,body:{}})).body,{methods:[]});
  const second=await f.start('kakao',{body:linkBody('browser password')});
  await f.callback('kakao',second,{code:'valid-browser-link'});
  assert.deepEqual((await f.request('/social/session')).body,{state:'SIGNED_IN',user:original});
  assert.deepEqual((await f.request('/oauth/linked-methods',{body:{}})).body,{methods:['KAKAO']});
  await f.request('/sign-out',{body:{}});
  const returning=await f.start('kakao');await f.callback('kakao',returning,{code:'valid-browser-login'});
  assert.deepEqual((await f.request('/social/session')).body,{state:'SIGNED_IN',user:original});
});
async function nativeEmail(f, member, password) {
  const result = await f.request('/email/sign-in',{android:true,body:{email:member.email,password}});
  assert.deepEqual(result.body.user,member);
  return {android:true,token:result.body.token,actor:member.id};
}
async function memberLink(f, member, password, provider = 'kakao') {
  const auth = await nativeEmail(f,member,password);
  const flow = await f.start(provider,{...auth,body:linkBody(password)});
  return {auth,flow};
}

for (const provider of ['kakao','naver','google']) test(`native ${provider} can link an existing email account without opening unpublished signup, then sign in both ways`,async t=>{
  const name = provider.toUpperCase();
  const f = await fixture(t,{policies:draftPolicies});
  const original = await f.auth.provision({displayName:'Member',email:'existing@example.test',password:'existing password'});
  const other = await f.auth.provision({displayName:'Other',email:'other@example.test',password:'another password'});
  const {auth,flow} = await memberLink(f,original,'existing password',provider);
  const otherAuth = await nativeEmail(f,other,'another password');
  const sameMemberNewSession = await nativeEmail(f,original,'existing password');
  const status = request => f.request('/oauth/native-status',{...request,body:{challenge:flow.challenge}});
  assert.deepEqual((await f.request('/signup-methods')).body,[]);
  assert.deepEqual((await f.request('/oauth/linked-methods',{...auth,body:{}})).body,{methods:[]});
  assert.equal((await status(auth)).body.state,'PENDING_AUTH');
  assert.equal((await status({android:true})).status,401);
  assert.equal((await status(otherAuth)).status,403);
  assert.equal((await status(sameMemberNewSession)).status,403);
  const otherProvider = provider === 'google' ? 'naver' : 'google';
  assert.equal((await f.callback(provider,flow,{callbackProvider:otherProvider})).status,400);
  const callback = await f.callback(provider,flow);
  assert.equal(callback.status,200);
  assert.match(await callback.text(),/moimin-auth:\/\/return/);
  assert.equal((await f.callback(provider,flow)).status,400);
  assert.equal((await status(otherAuth)).status,403);
  const completed = await status(auth);
  assert.equal(completed.status,200);
  assert.deepEqual(completed.body,{state:'LINKED',provider:name});
  assert.equal((await status(auth)).body.state,'PENDING_AUTH');
  assert.deepEqual((await f.request('/oauth/linked-methods',{...auth,body:{}})).body,{methods:[name]});
  assert.deepEqual((await f.request('/social/session',auth)).body.user,original);
  assert.deepEqual((await f.request('/oauth/linked-methods',{...otherAuth,body:{}})).body,{methods:[]});
  assert.equal((await f.request('/oauth/'+otherProvider+'/start',{...auth,body:linkBody('existing password')})).status,409);
  await nativeEmail(f,original,'existing password');
  assert.equal((await f.request('/sign-out',{...auth,body:{}})).status,200);
  const returning = await f.start(provider,{android:true});
  await f.callback(provider,returning,{code:'returning-code'});
  const socialLogin = await f.request('/oauth/native-status',{android:true,body:{challenge:returning.challenge}});
  assert.equal(socialLogin.body.state,'SIGNED_IN');
  assert.deepEqual(socialLogin.body.user,original);
  const socialAuth = {android:true,token:socialLogin.body.token,actor:original.id};
  assert.deepEqual((await f.request('/social/session',socialAuth)).body.user,original);
  assert.equal((await f.request('/delete',{...socialAuth,body:{confirmed:true}})).status,403);
  assert.equal((await f.request('/delete',{...socialAuth,body:{confirmed:true,password:'existing password'}})).status,200);
  const deleted = await f.start(provider,{android:true});
  await f.callback(provider,deleted,{code:'deleted-code'});
  assert.deepEqual((await f.request('/oauth/native-status',{android:true,body:{challenge:deleted.challenge}})).body,
    {state:'GUEST',authError:'OAUTH_SIGNUP_UNAVAILABLE'});
});

test('concurrent Google and Naver links cannot attach more than one social identity to an email account',async t=>{
  const f = await fixture(t,{policies:draftPolicies});
  const member = await f.auth.provision({displayName:'First',email:'first@example.test',password:'first password'});
  const auth = await nativeEmail(f,member,'first password');
  const google = await f.start('google',{...auth,body:linkBody('first password')});
  const naver = await f.start('naver',{...auth,body:linkBody('first password')});
  await f.callback('google',google);
  await f.callback('naver',naver);
  const status = flow => f.request('/oauth/native-status',{...auth,body:{challenge:flow.challenge}});
  const results = await Promise.all([status(google),status(naver)]);
  assert.deepEqual(results.map(result=>result.status).sort(),[200,409]);
  const linked = results.find(result=>result.status===200).body.provider;
  assert.deepEqual((await f.request('/oauth/linked-methods',{...auth,body:{}})).body,{methods:[linked]});
  const unused = linked === 'GOOGLE' ? 'naver' : 'google';
  const unrelated = await f.start(unused,{android:true});
  await f.callback(unused,unrelated,{code:'unused-login'});
  assert.deepEqual((await f.request('/oauth/native-status',{android:true,body:{challenge:unrelated.challenge}})).body,
    {state:'GUEST',authError:'OAUTH_SIGNUP_UNAVAILABLE'});
});

test('link authorization rejects untrusted credentials, unsupported providers, conflicting subjects and enrollment substitution',async t=>{
  const f = await fixture(t);
  const first = await f.auth.provision({displayName:'First',email:'first@example.test',password:'first password'});
  const second = await f.auth.provision({displayName:'Second',email:'second@example.test',password:'second password'});
  const auth = await nativeEmail(f,first,'first password');
  const start = ctx => f.request('/oauth/kakao/start',{...ctx,body:ctx.body ?? linkBody('first password')});
  assert.equal((await start({android:true})).status,401);
  assert.equal((await start({android:true,token:auth.token})).status,401);
  assert.equal((await start({...auth,body:linkBody('incorrect password')})).status,403);
  assert.equal((await f.request('/oauth/apple/start',{...auth,body:linkBody('first password')})).status,400);
  assert.equal((await f.request('/oauth/linked-methods',{android:true,body:{}})).status,401);
  const firstFlow = await f.start('kakao',{...auth,body:linkBody('first password')});
  await f.callback('kakao',firstFlow);
  assert.equal((await f.request('/oauth/native-signup',{...auth,body:{challenge:firstFlow.challenge,expectedProvider:'KAKAO',consent}})).status,403);
  assert.equal((await f.request('/oauth/native-status',{...auth,body:{challenge:firstFlow.challenge}})).body.state,'LINKED');
  assert.equal((await start(auth)).status,409);
  const {auth:secondAuth,flow:secondFlow} = await memberLink(f,second,'second password');
  await f.callback('kakao',secondFlow,{code:'same-subject'});
  const conflicting = await f.request('/oauth/native-status',{...secondAuth,body:{challenge:secondFlow.challenge}});
  assert.equal(conflicting.status,409);
  assert.equal((await f.request('/oauth/native-status',{...secondAuth,body:{challenge:secondFlow.challenge}})).body.state,'PENDING_AUTH');
  assert.deepEqual((await f.request('/oauth/linked-methods',{...secondAuth,body:{}})).body,{methods:[]});
  await nativeEmail(f,second,'second password');
});

test('linked email accounts retain password recovery and pending link challenges do not survive credential revocation',async t=>{
  let delivered;
  const f = await fixture(t,{policies:draftPolicies,libsql:true,sendCode:async message=>{delivered=message;}});
  const first = await f.auth.provision({displayName:'First',email:'first@example.test',password:'first password'});
  const second = await f.auth.provision({displayName:'Second',email:'second@example.test',password:'second password'});
  const {auth,flow} = await memberLink(f,first,'first password');
  await f.callback('kakao',flow);
  assert.equal((await f.request('/oauth/native-status',{...auth,body:{challenge:flow.challenge}})).body.state,'LINKED');
  const secondLink = await memberLink(f,second,'second password');
  const begin = await f.request('/email/password-reset',{android:true,body:{email:second.email}});
  assert.equal(delivered?.email,second.email);
  assert.equal((await f.request('/email/password-reset/confirm',{android:true,body:{email:second.email,challenge:begin.body.challenge,code:delivered.code,password:'changed password'}})).status,200);
  assert.equal((await f.callback('kakao',secondLink.flow,{code:'revoked-flow',subject:'second-subject'})).status,400);
  const secondFresh = await nativeEmail(f,second,'changed password');
  assert.deepEqual((await f.request('/oauth/linked-methods',{...secondFresh,body:{}})).body,{methods:[]});
  delivered = undefined;
  const linkedReset = await f.request('/email/password-reset',{android:true,body:{email:first.email}});
  assert.equal(delivered?.email,first.email);
  assert.equal((await f.request('/email/password-reset/confirm',{android:true,body:{email:first.email,challenge:linkedReset.body.challenge,code:delivered.code,password:'linked changed password'}})).status,200);
  const firstFresh = await nativeEmail(f,first,'linked changed password');
  assert.deepEqual((await f.request('/oauth/linked-methods',{...firstFresh,body:{}})).body,{methods:['KAKAO']});
  const returning = await f.start('kakao',{android:true});
  await f.callback('kakao',returning,{code:'after-reset'});
  assert.deepEqual((await f.request('/oauth/native-status',{android:true,body:{challenge:returning.challenge}})).body.user,first);
});

test('canceled, invalid and expired Kakao links leave the authenticated member unchanged',async t=>{
  const f = await fixture(t,{policies:draftPolicies});
  const member = await f.auth.provision({displayName:'Member',email:'member@example.test',password:'member password'});
  const auth = await nativeEmail(f,member,'member password');
  const canceled = await f.start('kakao',{...auth,body:linkBody('member password')});
  await f.callback('kakao',canceled,{error:'access_denied'});
  const query = flow => f.request('/oauth/native-status',{...auth,body:{challenge:flow.challenge}});
  assert.deepEqual((await query(canceled)).body,{state:'GUEST',authError:'OAUTH_FAILED'});
  const invalid = await f.start('kakao',{...auth,body:linkBody('member password')});
  await f.callback('kakao',invalid,{claims:{nonce:'stale'}});
  assert.deepEqual((await query(invalid)).body,{state:'GUEST',authError:'OAUTH_FAILED'});
  const expired = await f.start('kakao',{...auth,body:linkBody('member password')});
  f.advance(600001);
  assert.equal((await f.callback('kakao',expired)).status,400);
  assert.equal((await query(expired)).body.state,'PENDING_AUTH');
  assert.deepEqual((await f.request('/oauth/linked-methods',{...auth,body:{}})).body,{methods:[]});
  assert.deepEqual((await f.request('/social/session',auth)).body.user,member);
});
