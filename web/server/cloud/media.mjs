import { put, get, del, list, BlobNotFoundError } from '@vercel/blob';

const prefix = 'objects/';
const mediaId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const imageTypes = new Set(['image/jpeg','image/png','image/webp']);

function pathname(key) {
  if (typeof key !== 'string' || !mediaId.test(key)) throw new Error('Invalid media object ID');
  return prefix+key;
}

function unavailable() {
  return Object.assign(new Error('MEDIA_STORAGE_UNAVAILABLE'), {status:503,code:'MEDIA_STORAGE_UNAVAILABLE'});
}

/** Immutable private objects. Application authorization remains at /api/media/:id. */
export function createVercelMediaStorage({token=process.env.BLOB_READ_WRITE_TOKEN,storeId=process.env.BLOB_STORE_ID,
  client={put,get,del,list}}={}) {
  if (!token && !storeId) throw new Error('Configure a private Vercel Blob store');
  const params = () => ({...(token && {token}),...(storeId && {storeId}),abortSignal:AbortSignal.timeout(12000)});
  return {
    async put(key,data,mime) {
      const path = pathname(key);
      if (!imageTypes.has(mime) || !(data instanceof Uint8Array) || !data.length || data.length>5*1024*1024)
        throw new Error('Invalid media object');
      try {
        const blob = await client.put(path,data,{...params(),access:'private',addRandomSuffix:false,allowOverwrite:false,contentType:mime});
        if (blob.pathname!==path) throw unavailable();
      } catch { throw unavailable(); }
    },
    async read(key,{fresh=false,retryMissing=false}={}) {
      const path=pathname(key);
      try {
        let result=await client.get(path,{...params(),access:'private',useCache:!fresh});
        if (retryMissing && !result) {
          for (const delay of [200,500]) {
            await new Promise(resolve=>setTimeout(resolve,delay));
            result=await client.get(path,{...params(),access:'private',useCache:false});
            if (result) break;
          }
        }
        if (!result) return null;
        if (result.statusCode!==200 || result.blob.size>5*1024*1024 || !imageTypes.has(result.blob.contentType))
          throw unavailable();
        const bytes=Buffer.from(await new Response(result.stream).arrayBuffer());
        if (!bytes.length || bytes.length!==result.blob.size) throw unavailable();
        return bytes;
      } catch(error) {
        if (error instanceof BlobNotFoundError) return null;
        throw unavailable();
      }
    },
    async remove(key) {
      const path=pathname(key);
      try { await client.del(path,params()); }
      catch(error) {
        if (!(error instanceof BlobNotFoundError)) throw unavailable();
      }
    },
    async removeMany(keys) {
      const paths=keys.map(pathname);
      if (!paths.length) return;
      try { await client.del(paths,params()); }
      catch { throw unavailable(); }
    },
    async list(cursor) {
      try {
        const page=await client.list({...params(),prefix,limit:200,cursor});
        return {
          cursor:page.hasMore ? page.cursor : undefined,
          objects:page.blobs.map(blob=>({
            key:blob.pathname.slice(prefix.length),
            uploadedAt:new Date(blob.uploadedAt).getTime(),
          })),
        };
      } catch { throw unavailable(); }
    },
  };
}
