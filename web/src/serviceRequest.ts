export class ServiceError extends Error {
  status:number;
  code:string;
  constructor(status:number,message:string,code=''){super(message);this.name='ServiceError';this.status=status;this.code=code;}
}
export const DAILY_AI_LIMIT_MESSAGE = '오늘 AI 생성 이용 한도에 도달했어요. 한국 시간 기준 자정 이후 다시 이용할 수 있어요.';
export async function isDailyAiLimitResponse(response: Response): Promise<boolean> {
  if (response.status !== 429 || Number(response.headers.get('Content-Length')) > 4096) return false;
  try {
    const body: unknown = await response.json();
    return isRecord(body) && body.code === 'DAILY_AI_LIMIT';
  } catch { return false; }
}
export const ACCOUNT_EXPIRED_EVENT = 'spotlog:account-expired';
/** Relative, same-origin service paths only; provider credentials stay on the server. */
export function servicePath(path:string):string {
  if(!path.startsWith('/')||path.startsWith('//')||/[\\\r\n#]/.test(path))throw new ServiceError(0,'unconfigured');
  return path;
}
export async function requestJson(path:string,options:RequestInit={},timeoutMs=12000):Promise<unknown> {
  servicePath(path);
  const controller=new AbortController();
  const abort=()=>controller.abort(options.signal?.reason);
  if(options.signal?.aborted)abort();else options.signal?.addEventListener('abort',abort,{once:true});
  let timedOut=false;
  const timer=setTimeout(()=>{timedOut=true;controller.abort();},timeoutMs);
  const headers=new Headers(options.headers);if(!headers.has('Accept'))headers.set('Accept','application/json');
  try {
    const response=await fetch(path,{...options,credentials:'same-origin',cache:'no-store',headers,signal:controller.signal});
    if(!response.ok){
      // A rejected member operation invalidates the shared customer identity.
      if(response.status===401 && !path.startsWith('/api/admin/') && typeof window!=='undefined')window.dispatchEvent(new Event(ACCOUNT_EXPIRED_EVENT));
      if((path.startsWith('/api/admin/')||path.startsWith('/api/commerce'))&&Number(response.headers.get('Content-Length')||0)<=4096){
        const body:unknown=await response.json().catch(()=>null);
        if(isRecord(body)&&typeof body.code==='string'&&/^[a-z0-9_-]{1,60}$/i.test(body.code))throw new ServiceError(response.status,'request-failed',body.code);
      }
      throw new ServiceError(response.status,'request-failed');
    }
    if(response.status===204)return null;
    try{return await response.json();}catch{if(controller.signal.aborted)throw controller.signal.reason;throw new ServiceError(502,'invalid-response');}
  }catch(error){if(timedOut)throw new ServiceError(504,'timeout');throw error;}
  finally{clearTimeout(timer);options.signal?.removeEventListener('abort',abort);}
}
export const isRecord=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
export function safeExternalUrl(value:unknown):string|null {
  if(typeof value!=='string')return null;
  try{const u=new URL(value);return ['https:','http:'].includes(u.protocol)&&!u.username&&!u.password?u.href:null;}catch{return null;}
}
