import { createPrivateKey, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';

const tokenUrl = 'https://oauth2.googleapis.com/token';
const projectPattern = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const tokenPattern = /^[a-zA-Z0-9_.:-]{20,4096}$/;
const openTargetPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const scope = 'https://www.googleapis.com/auth/firebase.messaging';

export function validFcmToken(value) {
  return typeof value === 'string' && tokenPattern.test(value);
}

/** Only Firebase's public Android client options cross the API boundary. The
 * FCM delivery credential remains separate and must match the same project. */
export function publicAndroidConfig(delivery, config = process.env.MOIMIN_FCM_ANDROID_CONFIG_JSON) {
  if(!delivery || !config) return null;
  try {
    const value=typeof config==='string'?JSON.parse(config):config;
    const projectId=value.project_info?.project_id;
    const senderId=String(value.project_info?.project_number || '');
    const clients=(value.client || []).filter(item=>item?.client_info?.android_client_info?.package_name==='kr.moimin.android.account');
    if(clients.length!==1 || projectId!==delivery.project || !projectPattern.test(projectId) || !/^\d{6,20}$/.test(senderId))return null;
    const appId=clients[0].client_info.mobilesdk_app_id,apiKey=clients[0].api_key?.[0]?.current_key;
    if(typeof appId!=='string'||!new RegExp(`^1:${senderId}:android:[0-9a-f]{10,64}$`).test(appId)
      ||typeof apiKey!=='string'||!/^AIza[A-Za-z0-9_-]{30,80}$/.test(apiKey))return null;
    return {projectId,senderId,appId,apiKey,packageName:'kr.moimin.android.account'};
  }catch{return null;}
}

/** OAuth exchange and FCM requests use fixed Google origins. Tokens never leave the process except to FCM. */
export function createFcmDelivery(options = {}) {
  const path = options.serviceAccountFile ?? process.env.MOIMIN_FCM_SERVICE_ACCOUNT_FILE;
  const secretJson = process.env.MOIMIN_FCM_SERVICE_ACCOUNT_JSON;
  if (!options.serviceAccount && !path && !secretJson) return null;

  let project;
  let email;
  let privateKey;
  let keyId;
  try {
    const credentials = options.serviceAccount ?? JSON.parse(secretJson ?? readFileSync(path, 'utf8'));
    project = options.projectId || process.env.MOIMIN_FCM_PROJECT_ID || credentials.project_id;
    email = credentials.client_email;
    keyId = credentials.private_key_id;
    if (credentials.type !== 'service_account' || typeof project !== 'string' || !projectPattern.test(project)
        || typeof email !== 'string' || !/^[a-zA-Z0-9_.-]+@[a-zA-Z0-9_.-]+\.gserviceaccount\.com$/.test(email)
        || typeof keyId !== 'string' || !/^[a-f0-9]{10,128}$/i.test(keyId)) throw new Error();
    privateKey = createPrivateKey(credentials.private_key);
    if (privateKey.asymmetricKeyType !== 'rsa' || privateKey.asymmetricKeyDetails.modulusLength < 2048) throw new Error();
  } catch {
    options.onError?.(new Error('Invalid Moimin FCM service account configuration.'));
    return null;
  }

  const clock = options.now ?? Date.now;
  const fetcher = options.fetcher ?? fetch;
  const apiUrl = 'https://fcm.googleapis.com/v1/projects/' + project + '/messages:send';
  const base64 = data => Buffer.from(JSON.stringify(data)).toString('base64url');
  const encodedHeader = base64({ alg: 'RS256', typ: 'JWT', kid: keyId });
  let credential;
  let acquiring;

  async function authorize() {
    if (credential && clock() < credential.until) return credential.token;
    acquiring ??= (async () => {
      const iat = Math.floor(clock()/1000);
      const jwtPrefix = encodedHeader + '.' + base64({ iss: email, scope, aud: tokenUrl, iat, exp: iat+3600 });
      const assertion = jwtPrefix + '.' + sign('RSA-SHA256', Buffer.from(jwtPrefix),privateKey).toString('base64url');
      const response = await fetcher(tokenUrl, { method:'POST',redirect:'error',signal:AbortSignal.timeout(6500),
        headers:{ 'Content-Type':'application/x-www-form-urlencoded' },
        body:new URLSearchParams({ grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }) });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error('FCM authorization failed.');
      }
      const data = await response.json();
      if (typeof data.access_token !== 'string' || !/^[a-zA-Z0-9_.-]{10,4096}$/.test(data.access_token)
        || !Number.isFinite(data.expires_in) || data.expires_in <= 60) throw new Error('FCM token response is invalid.');
      credential = { token:data.access_token, until:clock() + (Math.min(data.expires_in,3600)-60)*1000 };
      return credential.token;
    })().finally(()=>{ acquiring=undefined; });
    return acquiring;
  }

  return {
    project,
    async send(token,target,stillEligible,type='MOIMIN_INBOX') {
      if (!validFcmToken(token) || typeof target !== 'string' || !openTargetPattern.test(target)
        || !['MOIMIN_INBOX','MOIMIN_OPERATOR_CHAT'].includes(type)) return 'discard';
      try {
        if (!stillEligible()) return 'discard';
        const accessToken = await authorize();
        if (!stillEligible()) return 'discard';
        const response = await fetcher(apiUrl,{ method:'POST',redirect:'error',signal:AbortSignal.timeout(6500),
          headers:{ Authorization:'Bearer '+accessToken,'Content-Type':'application/json' },
          body:JSON.stringify({ message:{ token, data:{ type,target },
            android:{ priority:'HIGH',ttl:'120s',...(type==='MOIMIN_INBOX'?{collapse_key:'moimin-inbox'}:{}) } } }) });
        if (response.ok) { await response.body?.cancel(); return 'delivered'; }
        let fcmCode;
        try {
          const data=await response.json();
          fcmCode=data?.error?.details?.find?.(item=>item?.['@type']==='type.googleapis.com/google.firebase.fcm.v1.FcmError')?.errorCode;
        } catch { /* HTTP status still allows an appropriate retry. */ }
        if (fcmCode==='UNREGISTERED') return 'expired';
        if (response.status===401 && credential?.token===accessToken) credential=undefined;
        if (response.status===401 || response.status===429 || response.status>=500) return 'retry';
        return 'discard';
      } catch { return 'retry'; }
    },
  };
}
