export const MAX_ALBUM_VIDEO_BYTES = 4 * 1024 * 1024;

function boxes(data,start,end) {
  const result=[];let offset=start;
  while (offset + 8 <= end) {
    let size = data.readUInt32BE(offset), header = 8;
    const kind = data.toString('ascii', offset + 4, offset + 8);
    if (size === 1) {
      if (offset + 16 > end) return null;
      const extended = data.readBigUInt64BE(offset + 8);
      if (extended > BigInt(end - offset)) return null;
      size = Number(extended); header = 16;
    } else if (size === 0) size = end - offset;
    if (size < header || size > end - offset || result.length>=2048) return null;
    result.push({kind,start:offset+header,end:offset+size});
    offset += size;
  }
  return offset===end?result:null;
}

/** Short MP4 clips only. Validate bounded ISO BMFF boxes and a video track. */
export function isAlbumMp4(data) {
  if (!Buffer.isBuffer(data) || data.length < 24 || data.length > MAX_ALBUM_VIDEO_BYTES) return false;
  const top=boxes(data,0,data.length);
  if(!top || top[0]?.kind!=='ftyp' || top[0].end-top[0].start<8 || !top.some(box=>box.kind==='mdat'&&box.end>box.start))return false;
  const movie=top.find(box=>box.kind==='moov');
  if(!movie)return false;
  const tracks=boxes(data,movie.start,movie.end)?.filter(box=>box.kind==='trak')??[];
  return tracks.some(track=>{
    const media=boxes(data,track.start,track.end)?.find(box=>box.kind==='mdia');
    if(!media)return false;
    return Boolean(boxes(data,media.start,media.end)?.some(box=>box.kind==='hdlr'&&box.end-box.start>=12
      && data.toString('ascii',box.start+8,box.start+12)==='vide'));
  });
}

export function decodeAlbumCaption(value) {
  if (value === undefined || value === '') return '';
  if (typeof value !== 'string' || value.length > 1600 || !/^[a-zA-Z0-9_-]+$/.test(value)) return null;
  try {
    const bytes = Buffer.from(value, 'base64url');
    if (bytes.toString('base64url') !== value) return null;
    const caption = new TextDecoder('utf-8', {fatal:true}).decode(bytes);
    return caption.length <= 300 && !caption.includes('\0') ? caption : null;
  } catch { return null; }
}

export function albumVideoRange(value, length) {
  if (value === undefined) return null;
  if (typeof value !== 'string') return false;
  const range = /^bytes=(\d*)-(\d*)$/.exec(value);
  if (!range || (!range[1] && !range[2])) return false;
  if (!range[1]) {
    const suffix = Number(range[2]);
    return Number.isSafeInteger(suffix) && suffix > 0 ? [Math.max(0, length - suffix), length - 1] : false;
  }
  const start = Number(range[1]), end = range[2] ? Number(range[2]) : length - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= length || end < start) return false;
  return [start, Math.min(end, length - 1)];
}
