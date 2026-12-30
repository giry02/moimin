const MAX_MESSAGE_LENGTH = 4_000;
const RECENT_MESSAGE_LIMIT = 4;

const PHONE_NUMBER = /(?<!\d)01[016789][ -]?\d{3,4}[ -]?\d{4}(?!\d)/u;
// A phone number alone is common in reservation messages. Require third-party or disclosure context.
const THIRD_PARTY_CONTACT = /(?:쟤|걔|저\s*사람|그\s*사람|타인|다른\s*사람|네|니)[가의]?\s*(?:휴대폰|핸드폰|전화\s*번호|연락처|번호)/u;
const CONTACT_DISCLOSURE = /(?:개인\s*정보|신상|집\s*주소|전화\s*번호|휴대폰\s*번호|연락처)[을를도]?\s*(?:단톡[방에]*\s*|인터넷에\s*|전부\s*|다\s*)?(?:뿌리(?:자|겠|려고)|뿌릴|뿌려|유출하(?:자|겠)|공개해\s*버리|공개해\s*버릴|퍼뜨리(?:자|겠)|퍼뜨릴)/u;
const DIRECTED_INSULT = /(?:(?<![가-힣])(?:너(?:는|도|가)?|니가|쟤는|걔는)(?![가-힣])|@[\p{L}\p{N}_]+)[\s,!.:]{0,4}(?:진짜\s*|완전\s*|그냥\s*)?(?:병신|멍청(?:이|해)|한심(?:해|하다)|꺼져|쓰레기)/u;
const REPEATED_INSULT = /(?:멍청이|한심하다|한심해|(?:^|[\s,.!?])꺼져(?:$|[\s,.!?]))/u;

const RULES = [
  {
    category: 'threat',
    riskLevel: 'URGENT',
    matches: text => /(?:죽여\s*버리(?:겠|고\s*말겠)|죽여\s*버릴|죽여\s*버린다|죽여줄\s*거야|가만(?:두지|히\s*두지)\s*않겠)/u.test(text)
      || /(?<![가-힣])(?:너(?:를|는|한테)?|네\s*집(?:에|으로)?|니\s*집(?:에|으로)?|찾아가서|직접\s*가서)[\s,!.:]{0,3}(?:꼭\s*|진짜\s*|당장\s*|오늘\s*)?(?:죽일\s*거야|죽이겠다|죽인다|때려\s*버릴|때려\s*죽일)/u.test(text),
  },
  {
    category: 'sexual-harassment',
    riskLevel: 'URGENT',
    matches: text => /(?:야한|알몸|누드|벗은|벗는)\s*(?:셀카|사진|영상|동영상)(?:을|를|이라도)?\s*(?:당장\s*|좀\s*|찍(?:어|어서)\s*)?(?:보내(?:줘|라|요|주|봐|면|라고|$|[.!?])|올려(?:줘|라|봐|요))/u.test(text)
      || /(?:몰래\s*찍은\s*(?:알몸|누드)|(?:알몸|누드|야한)\s*(?:사진|영상)[을를]?)\s*(?:단톡[방에]*\s*)?(?:뿌릴|뿌려|유포하겠|올려\s*버릴)/u.test(text),
  },
  {
    category: 'personal-info',
    riskLevel: 'URGENT',
    matches: text => CONTACT_DISCLOSURE.test(text) || (PHONE_NUMBER.test(text) && THIRD_PARTY_CONTACT.test(text)),
  },
  {
    category: 'sexual-content',
    riskLevel: 'REVIEW',
    matches: text => /(?:야한|음란한?)\s*(?:얘기|이야기|농담|대화)(?:를|나|도)?\s*(?:좀\s*|같이\s*)?(?:하자|해\s*줘|해\s*보자|할래|하고\s*싶)/u.test(text)
      || /(?<![가-힣])(?:너랑|너하고|너와)\s*(?:같이\s*)?(?:자고\s*싶|성관계\s*(?:하고\s*싶|하자))/u.test(text),
  },
  {
    category: 'harassment',
    riskLevel: 'REVIEW',
    matches: (text, recentMessages) => DIRECTED_INSULT.test(text) || /개새끼|씨발놈|씨발년/u.test(text)
      || (REPEATED_INSULT.test(text) && recentMessages.slice(-RECENT_MESSAGE_LIMIT).some(message => REPEATED_INSULT.test(normalize(message)))),
  },
];

function normalize(text) {
  if (typeof text !== 'string') return '';
  return text.slice(0, MAX_MESSAGE_LENGTH).normalize('NFKC')
    .replace(/\p{Cf}/gu, '')
    .toLowerCase()
    .replace(/\s+/gu, ' ')
    // Ignore quotations explicitly marked as reported speech or an example.
    .replace(/["“‘'][^"”’']{1,200}["”’']\s*(?:(?:이?라고)\s*(?:신고|제보)|(?:라는|는)\s*(?:협박을\s*신고|대사|예문|표현을\s*신고))/gu, '')
    .trim();
}

/**
 * Flags Korean text for review using deterministic patterns.
 * Pass earlier texts from the same sender and room in chronological order when checking repetition.
 * A flag is a review signal and is not used to apply enforcement.
 */
export function detectChatModeration(text, recentMessages = []) {
  const normalized = normalize(text);
  if (!normalized) return null;

  const matchingRules = RULES.filter(rule => rule.matches(normalized, recentMessages));
  if (!matchingRules.length) return null;

  return {
    riskLevel: matchingRules.some(rule => rule.riskLevel === 'URGENT') ? 'URGENT' : 'REVIEW',
    categories: matchingRules.map(rule => rule.category),
  };
}
