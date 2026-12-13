import { useEffect, useState } from 'react';
import { Copy, MessageCircle, Share2 } from 'lucide-react';
import { isNativeShell, shareContent } from './nativeBridge';
import './share-link-actions.css';

const kakaoSdkUrl = 'https://t1.kakaocdn.net/kakao_js_sdk/2.8.5/kakao.min.js';
const kakaoSdkIntegrity = 'sha384-v6JKY3z4FUkWq21oZDHZe74YvuPk/WUrVLrDHTBojHXClOSa3iXy7sCXPY1jkFbj';
const configuredKakaoKey = import.meta.env.VITE_KAKAO_SHARE_JAVASCRIPT_KEY?.trim() ?? '';
const kakaoKey = /^[a-f\d]{32}$/i.test(configuredKakaoKey) ? configuredKakaoKey : '';

type KakaoWebLink = { mobileWebUrl: string; webUrl: string };

interface KakaoShareSdk {
  init: (key: string) => void;
  isInitialized: () => boolean;
  Share?: {
    sendDefault: (options: { objectType: 'text'; text: string; link: KakaoWebLink; buttons: { title: string; link: KakaoWebLink }[] }) => void;
  };
}

interface ShareLinkActionsProps {
  title: string;
  url: string;
  description?: string;
}

const shareSdk = () => (window as Window & { Kakao?: KakaoShareSdk }).Kakao;
let kakaoSdkLoad: Promise<void> | undefined;

function initializeKakaoShare(): boolean {
  const sdk = shareSdk();
  if (!sdk) return false;
  try {
    if (!sdk.isInitialized()) sdk.init(kakaoKey);
    return Boolean(sdk.Share);
  } catch {
    return false;
  }
}

function prepareKakaoShare(): Promise<void> {
  if (initializeKakaoShare()) return Promise.resolve();
  kakaoSdkLoad ??= new Promise(resolve => {
    const script = document.createElement('script');
    script.src = kakaoSdkUrl;
    script.integrity = kakaoSdkIntegrity;
    script.crossOrigin = 'anonymous';
    script.async = true;
    const finish = () => {
      window.clearTimeout(timeout);
      script.removeEventListener('load', finish);
      script.removeEventListener('error', finish);
      if (!initializeKakaoShare()) {
        script.remove();
        kakaoSdkLoad = undefined;
      }
      resolve();
    };
    const timeout = window.setTimeout(finish, 8000);
    script.addEventListener('load', finish, { once: true });
    script.addEventListener('error', finish, { once: true });
    document.head.append(script);
  });
  return kakaoSdkLoad;
}

function openKakaoShare(url: string, text: string): boolean {
  if (!kakaoKey || isNativeShell()) return false;
  const share = shareSdk()?.Share;
  if (!share) return false;
  try {
    const target = new URL(url);
    if (target.hash) {
      target.searchParams.set('share', target.hash.slice(1));
      target.hash = '';
    }
    const link = { mobileWebUrl: target.href, webUrl: target.href };
    share.sendDefault({
      objectType: 'text',
      text: [...text].slice(0, 200).join(''),
      link,
      buttons: [{ title: '스팟인모임에서 보기', link }],
    });
    return true;
  } catch {
    return false;
  }
}

function shareUrl(value: string): string {
  if (!value.trim()) return '';
  try {
    const url = new URL(value, window.location.href);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url.href : '';
  } catch {
    return '';
  }
}

export function ShareLinkActions({ title, url, description }: ShareLinkActionsProps) {
  const link = shareUrl(url);
  const [status, setStatus] = useState('');
  const [manualCopy, setManualCopy] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [kakaoLoadFinished, setKakaoLoadFinished] = useState(() => Boolean(shareSdk()?.Share));
  const useKakaoSdk = Boolean(link && kakaoKey && !isNativeShell());
  const kakaoLoading = useKakaoSdk && !kakaoLoadFinished;
  const shareTitle = title.trim() || '스팟인모임';
  const text = [shareTitle, description?.trim()].filter(Boolean).join('\n');

  // The SDK is prepared when the share UI is opened. The actual share call
  // stays in the click handler, where the browser allows opening the picker.
  useEffect(() => {
    if (!useKakaoSdk) return;
    let active = true;
    void prepareKakaoShare().then(() => {
      if (active) setKakaoLoadFinished(true);
    });
    return () => { active = false; };
  }, [useKakaoSdk]);

  const copyLink = async (kakao = false) => {
    try {
      await navigator.clipboard.writeText(link);
      setManualCopy(false);
      setStatus(kakao ? '링크를 복사했어요. 카카오톡 대화창에 붙여넣어 주세요.' : '링크를 복사했어요.');
    } catch {
      setManualCopy(true);
      setStatus(kakao ? '아래 링크를 직접 복사해 카카오톡 대화창에 붙여넣어 주세요.' : '아래 링크를 선택해 직접 복사해 주세요.');
    }
  };

  const share = async (kakao = false) => {
    setStatus('');
    setManualCopy(false);
    if (kakao && openKakaoShare(link, text)) {
      setStatus('카카오톡에서 보낼 대화방을 선택해 주세요.');
      return;
    }
    if (!isNativeShell() && typeof navigator.share !== 'function') {
      await copyLink(kakao);
      return;
    }
    setSharing(true);
    if (kakao) setStatus('기기 공유 메뉴에서 카카오톡을 선택해 주세요.');
    try {
      await shareContent({ title: shareTitle, message: `${text}\n${link}` });
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') setStatus('');
      else await copyLink(kakao);
    } finally {
      setSharing(false);
    }
  };

  return <div className="share-link-actions">
    <div className="share-link-actions__buttons">
      <button type="button" className="share-link-actions__kakao" disabled={!link || sharing || kakaoLoading} aria-busy={kakaoLoading} onClick={() => void share(true)}><MessageCircle size={17} aria-hidden="true"/>카카오톡으로 보내기</button>
      <button type="button" disabled={!link || sharing} onClick={() => void share()}><Share2 size={16} aria-hidden="true"/>공유하기</button>
      <button type="button" disabled={!link || sharing} onClick={() => void copyLink()}><Copy size={16} aria-hidden="true"/>링크 복사</button>
    </div>
    <div className="share-link-actions__status" role="status">{status || (!link ? '공유할 링크를 확인해 주세요.' : kakaoLoading ? '카카오톡을 연결하고 있어요.' : '')}</div>
    {manualCopy && link && <input type="text" aria-label="복사할 공유 링크" value={link} readOnly onFocus={event => event.currentTarget.select()}/>}
  </div>;
}
