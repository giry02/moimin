import { deepEqual, equal } from 'node:assert/strict';
import { test } from 'node:test';
import { detectChatModeration } from '../server/local/chat-moderation.mjs';

test('flags direct threats and intimate-image solicitation for urgent moderator review', () => {
  deepEqual(detectChatModeration('너한테 직접 찾아가서 죽여버릴 거야.'), {
    riskLevel: 'URGENT',
    categories: ['threat'],
  });
  deepEqual(detectChatModeration('알몸 사진 좀 보내줘.'), {
    riskLevel: 'URGENT',
    categories: ['sexual-harassment'],
  });
});

test('flags a sexual discussion request and direct or repeated abuse for standard review', () => {
  deepEqual(detectChatModeration('야한 이야기 하자.'), {
    riskLevel: 'REVIEW',
    categories: ['sexual-content'],
  });
  deepEqual(detectChatModeration('너 진짜 멍청이.'), {
    riskLevel: 'REVIEW',
    categories: ['harassment'],
  });
  equal(detectChatModeration('꺼져.'), null);
  deepEqual(detectChatModeration('꺼져.', ['좋아요', '한심해.']), {
    riskLevel: 'REVIEW',
    categories: ['harassment'],
  });
});

test('flags a third-party contact disclosure without flagging ordinary booking details', () => {
  deepEqual(detectChatModeration('저 사람 연락처 010-0000-0000을 단톡에 공유할게.'), {
    riskLevel: 'URGENT',
    categories: ['personal-info'],
  });
  equal(detectChatModeration('예약 문의는 010-0000-0000입니다.'), null);
  equal(detectChatModeration('모임 공용 연락처 공개하겠습니다. 010-0000-0000입니다.'), null);
});

test('preserves the highest priority when a message matches multiple criteria', () => {
  deepEqual(detectChatModeration('너 진짜 멍청이. 찾아가서 죽여버릴 거야.'), {
    riskLevel: 'URGENT',
    categories: ['threat', 'harassment'],
  });
});

test('normalizes compatibility and invisible characters and leaves neutral context alone', () => {
  deepEqual(detectChatModeration('찾아가서 죽여\u200b버릴 거야.'), {
    riskLevel: 'URGENT',
    categories: ['threat'],
  });
  equal(detectChatModeration('야한 이야기는 방에서 금지예요.'), null);
  equal(detectChatModeration('“찾아가서 죽여버릴 거야”라고 신고했어요.'), null);
  equal(detectChatModeration('이 집 떡볶이 맛 죽인다.'), null);
  equal(detectChatModeration('\n '), null);
});
