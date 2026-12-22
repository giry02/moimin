import { useState } from 'react';
import { FileText, Image, Video } from 'lucide-react';
import { CHAT_ATTACHMENT_MIMES, isChatAttachmentMime, MAX_CHAT_ATTACHMENT_BYTES, safeChatAttachmentName, type ChatAttachment, type ChatAttachmentUpload } from './chatAttachments';
import { readTogetherPhoto } from './contentMedia';

export function ChatAttachmentPanel({ onSend }: { onSend: (file: ChatAttachmentUpload) => Promise<boolean> }) {
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return <form className="tg tg-stack" onSubmit={async event => {
    event.preventDefault(); if (!file || busy) return;
    setBusy(true); setError('');
    try {
      let mime = file.type, data: string;
      if (!safeChatAttachmentName(file.name) || !isChatAttachmentMime(mime)) throw new Error('JPG·PNG·WebP, MP4 또는 PDF 파일을 선택해 주세요.');
      if (mime.startsWith('image/')) {
        const image = await readTogetherPhoto(file);
        mime = image.slice(5, image.indexOf(';')); data = image.slice(image.indexOf(',') + 1);
      } else {
        if (!file.size || file.size > MAX_CHAT_ATTACHMENT_BYTES) throw new Error('영상·문서는 2MB 이하로 선택해 주세요.');
        data = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onerror = reject; reader.onload = () => resolve(String(reader.result).split(',')[1]); reader.readAsDataURL(file); });
      }
      if (!isChatAttachmentMime(mime) || !await onSend({ name: file.name, mime, data })) throw new Error('파일을 전송하지 못했어요. 다시 시도해 주세요.');
    } catch (cause) { setError(cause instanceof Error ? cause.message : '파일을 준비하지 못했어요.'); }
    finally { setBusy(false); }
  }}>
    <label>공유할 파일<input type="file" accept={CHAT_ATTACHMENT_MIMES.join(',')} disabled={busy} onChange={event => { setFile(event.currentTarget.files?.[0] || null); setError(''); }}/></label>
    <small>모임원만 열 수 있어요. 사진은 5MB, MP4·PDF는 2MB까지 지원해요.</small>
    {file && <p style={{ overflowWrap: 'anywhere' }}>{file.name} · {Math.ceil(file.size / 1024)}KB</p>}
    {error && <p role="alert">{error}</p>}
    <button className="tg-primary" disabled={busy || !file}>{busy ? '전송 중…' : '대화방에 보내기'}</button>
  </form>;
}
export function ChatAttachmentCard({ item }: { item: ChatAttachment }) {
  const picture = item.mime.startsWith('image/'), video = item.mime === 'video/mp4';
  const Icon = picture ? Image : video ? Video : FileText;
  return <div className="tg-chat-attachment" style={{ maxWidth: 240, minWidth: 112, overflowWrap: 'anywhere' }}>
    {picture && <img src={item.url} alt={item.name} loading="lazy" style={{ display: 'block', maxWidth: '100%', maxHeight: 220, objectFit: 'contain', borderRadius: 8 }}/ >}
    {video && <video controls preload="none" src={item.url} style={{ display: 'block', maxWidth: '100%', maxHeight: 220 }} onClick={event => event.stopPropagation()}/>}
    <a href={item.url} download={item.name} onClick={event => event.stopPropagation()} style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'inherit' }}><Icon size={17} style={{ flexShrink: 0 }}/><span>{item.name}<small style={{ display: 'block' }}>{Math.ceil(item.size / 1024)}KB · {picture ? '사진' : video ? '영상' : 'PDF 다운로드'}</small></span></a>
  </div>;
}
