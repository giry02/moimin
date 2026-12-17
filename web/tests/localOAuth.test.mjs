import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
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

async function fixture(t, { policies = published } = {}) {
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
    MOIMIN_OAUTH_APPLE_KEY_ID:'1234567890', MOIMIN_OAUTH_APPLE_PRIVATE_KEY_FILE:appleKey,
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
    if (provider === 'apple') assert.match(opts.body.get('client_secret'),/^[\w-]+\.[\w-]+\.[\w-]+$/);
    checks.push(provider);
    if (provider === 'naver') return Response.json({access_token:'synthetic-token',token_type:'bearer'});
    const seconds = Math.floor(now/1000);
    return Response.json({id_token:jwt({ iss:issuer[provider],aud:params.get('client_id'),
      sub:record.subject || provider+'-subject',nonce:params.get('nonce'),exp:seconds+300,iat:seconds,
      email:'already@example.test',email_verified:true,name:'OAuth 검수',...record.claims })});
  };
  const api = createLocalApi({directory,origin,auth:{policies,now:()=>now,oauth:{env,fetcher,allowHttp:true}}});
  await new Promise(resolve=>api.server.listen(0,'127.0.0.1',resolve));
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
  async function request(path,{ body, jar = cookies, android = false, token } = {}) {
    const headers = android ? {'X-Moimin-Client':'android'} : { Origin:origin,'X-Requested-With':'Spotlog',Cookie:header(jar) };
    if (token) headers.Authorization = 'Bearer '+token;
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
  async function callback(provider, flow, { code = provider+'-fixture-code', jar = cookies, claims, subject, state, callbackProvider=provider } = {}) {
    flows.set(code,{...flow,claims,subject});
    const form = new URLSearchParams({state:state ?? flow.url.searchParams.get('state'),code});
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
