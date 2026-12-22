export const MAX_CHAT_ATTACHMENT_BYTES = 2 * 1024 * 1024;
export const CHAT_ATTACHMENT_MIMES = ['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'application/pdf'] as const;
export type ChatAttachmentMime = typeof CHAT_ATTACHMENT_MIMES[number];
export interface ChatAttachment { name: string; mime: ChatAttachmentMime; size: number; url: string }
export interface ChatAttachmentUpload { name: string; mime: ChatAttachmentMime; data: string }

export function safeChatAttachmentName(name: unknown): name is string {
  return typeof name === 'string' && name.trim() === name && name.length > 0 && name.length <= 180 && !/[\u0000-\u001f\u007f/\\]/u.test(name);
}
export function isChatAttachmentMime(mime: unknown): mime is ChatAttachmentMime {
  return CHAT_ATTACHMENT_MIMES.some(value => value === mime);
}
export function isChatAttachment(value: unknown): value is ChatAttachment {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  return safeChatAttachmentName(item.name) && isChatAttachmentMime(item.mime) && Number.isInteger(item.size)
    && Number(item.size) > 0 && Number(item.size) <= MAX_CHAT_ATTACHMENT_BYTES && typeof item.url === 'string'
    && /^\/api\/media\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(item.url);
}
export function attachmentLabel(item: Pick<ChatAttachment, 'mime' | 'name'>) {
  return item.mime.startsWith('image/') ? `사진 · ${item.name}` : item.mime === 'video/mp4' ? `영상 · ${item.name}` : `문서 · ${item.name}`;
}
