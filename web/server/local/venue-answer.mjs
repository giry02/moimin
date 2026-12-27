// Computed amounts and explicit source prices are the authoritative facts.
// Recognize ordinary Korean won expressions including a shared range suffix.
function wonAmounts(text) {
  const number='[\\d,]+(?:\\.\\d+)?';
  const part=`${number}(?:\\s*만(?:\\s*${number}(?:\\s*천)?)?|\\s*천)?`;
  const pattern=new RegExp(`(${part})\\s*(?:원?\\s*[~～–-]\\s*(${part})\\s*)?원`,'gu');
  const value=token=>{
    const normalized=token.replace(/[\s,]/gu,'');
    const combined=/^(\d+(?:\.\d+)?)만(?:(\d+(?:\.\d+)?)(천)?)?$/u.exec(normalized);
    if(combined)return Number(combined[1])*10000+Number(combined[2]||0)*(combined[3]?1000:1);
    return normalized.endsWith('천')?Number(normalized.slice(0,-1))*1000:Number(normalized);
  };
  const amounts=[];
  for(const [,first,last] of String(text).matchAll(pattern)) {
    // A range such as 2~3만원 shares the final unit. Compound numbers
    // (2만5000원 or 2만5천원) are handled as a single amount.
    const suffix=last?.trim().match(/(?:만|천)$/u)?.[0];
    const shared=suffix&&!/[만천]/u.test(first)&&!/(?:만.+천|만\d)/u.test(last);
    amounts.push(value(shared?first+suffix:first));
    if(last)amounts.push(value(last));
  }
  return amounts;
}
export function groundedMoneyClaims(answer, texts, amounts=[]) {
  const known=new Set([...amounts,...texts.flatMap(wonAmounts)].filter(Number.isFinite));
  return wonAmounts(answer).every(value=>known.has(value));
}

/** A model interprets the already authorized, ranked evidence. It cannot add
 * candidates, change computed costs, or modify the recommendation order. */
export function createVenueAnswer({ generate, timeoutMs = 25_000 } = {}) {
  let active = false;
  const modelAvailable = Boolean(generate);
  const clean = value => typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : '';
  function sources(result) {
    const rows = [];
    for (const candidate of result.candidates.slice(0, 5)) {
      const place = candidate.place;
      // A registered provider place is identified to the model by its candidate
      // number. Names and addresses remain in the actual result card.
      const label = `장소 후보 ${rows.length + 1}`;
      rows.push({ kind: 'place', placeId: place.id, label: place.name, modelLabel: label,
        score: candidate.score, coverage: candidate.coverage, rating: candidate.rating,
        publicRating: candidate.publicRating, distanceMeters: candidate.distanceMeters,
        evidence: candidate.evidence.filter(item => item.type !== 'menu').slice(0, 8).map(item => item.type === 'menuPrice'
          ? `회원 확인 1인 메뉴 ${item.amount}원, 확인일 ${item.checkedOn}` : item.label),
        unknowns: candidate.unknowns });
    }
    for (const budget of result.budget.slice(0, 5)) {
      rows.push({ kind: 'budget', category: budget.category, label: budget.label, modelLabel: `비용 참고자료 · ${budget.label}`,
        people: budget.people, perPerson: budget.perPerson, total: budget.total, source: budget.source, description: budget.description });
    }
    return rows;
  }
  const canAnswer = result => !result.criteria.issues.length && result.candidates.length > 0;
  const fallback = (result, reason) => ({ ...result, ai: { mode: 'retrieval', modelAvailable, ...(reason && { reason }) } });
  async function answer(result, disconnected) {
    if (!modelAvailable) return fallback(result, 'MODEL_NOT_CONFIGURED');
    if (!canAnswer(result)) return fallback(result, 'INSUFFICIENT_EVIDENCE');
    if (active) return fallback(result, 'MODEL_BUSY');
    active = true;
    try {
      const rows = sources(result);
      const output = await generate({
        name: 'venue_knowledge', privateData: true,
        instruction: '한국어로 장소 추천과 비용 비교에 도움이 되는 짧은 설명을 작성하세요. 제공한 후보와 근거만 사용하세요. 출처는 앱에 등록된 장소 정보, 이용 기록, 업종별 비용 참고자료입니다. 외부 웹사이트를 직접 조회하거나 확인했다고 표현하지 마세요. 후보를 추가하거나 실제 업체 가격·예약을 확정하지 마세요. criteria.people은 검색에 입력한 인원수입니다. sources의 unknowns에 예약·좌석 가능 여부가 있으면 해당 인원 수용 여부와 예약 가능성을 단정하지 마세요. 예: "식사 모임 후보로 참고할 수 있어요. 입력한 인원에 대한 예약과 좌석은 확인이 필요해요." 점수·별점·금액은 서버가 계산한 별도 결과에 표시되므로 새 숫자를 만들거나 숫자를 반복하지 말고, 확인된 장점과 확인할 조건을 설명하세요. kind=place 자료는 장소 후보, kind=budget 자료는 업종별 비용 참고자료입니다. 비용 자료를 장소 후보로 세지 마세요. 장소 후보는 해당 자료의 후보 번호로 지칭하세요. 확인된 장점과 아직 확인할 조건을 두세 문장으로 설명하세요. answer 300자 이하, refs는 답변을 직접 뒷받침하는 자료의 ref 번호 1~5개입니다.',
        schema: { type: 'object', additionalProperties: false, required: ['answer','refs'], properties: {
          answer: { type: 'string', minLength: 1, maxLength: 300 },
          refs: { type: 'array', minItems: 1, maxItems: 5, items: { type: 'integer', minimum: 1, maximum: rows.length } },
        } },
        data: {
          question: result.criteria.question, criteria: { region: result.criteria.region, districtLabels: result.criteria.districtLabels,
            purpose: result.criteria.purpose, people: result.criteria.people, budgetPerPerson: result.criteria.budgetPerPerson,
            cuisines: result.criteria.cuisines, kinds: result.criteria.kinds },
          sources: rows.map(({ placeId, category, label, modelLabel, ...row }, index) => ({ ref: index + 1, label: modelLabel, ...row })),
        },
        outputTokens: 360, signal: AbortSignal.any([AbortSignal.timeout(timeoutMs), disconnected]),
      });
      const amounts=[result.criteria.budgetPerPerson,...result.candidates.map(item=>item.menuPrice?.amount),...result.budget.flatMap(item=>[...Object.values(item.perPerson||{}),...Object.values(item.total||{}),...Object.values(item.unitPrice||{})])];
      const placeCount = rows.filter(row => row.kind === 'place').length;
      let answer = clean(output?.answer).replace(/^[:：]+\s*/u, '')
        .replace(/^(?:website|웹사이트)에서\s+확인한(?=\s|$)/iu, '등록 정보에서 찾은');
      const people = result.criteria.people;
      const capacityUnverified = Number.isInteger(people) && people > 1
        && rows.some(row => row.kind === 'place' && row.unknowns?.includes(`${people}명 예약·좌석 가능 여부`));
      if (capacityUnverified) {
        // Soften a frequent model assertion of dining capacity only when the
        // requested headcount's availability is specifically unverified.
        const definiteDining = new RegExp(`(?<!\\d)${people}\\s*명이\\s*식사할\\s*수\\s*있는\\s*장소입니다(?=[.!?。]|$)`, 'gu');
        answer = answer.replace(definiteDining, `${people}명 식사 모임 후보로 볼 수 있습니다`);
      }
      if (!output || typeof output.answer !== 'string' || !answer || output.answer.length > 300
        || answer.length > 300
        || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(output.answer)
        || !groundedMoneyClaims(output.answer,[result.criteria.question],amounts)
        || [...output.answer.matchAll(/(?:장소\s*)?후보\s*(\d+)\s*번?/gu)].some(([, number]) => Number(number) < 1 || Number(number) > placeCount)
        || !Array.isArray(output.refs) || !output.refs.length || output.refs.length > 5 || output.refs.some(ref => !Number.isInteger(ref) || ref < 1 || ref > rows.length)) return fallback(result, 'INVALID_MODEL_RESULT');
      return { ...result, ai: { mode: 'generated', modelAvailable: true, answer, references: [...new Set(output.refs)].map(ref => {
        const { kind, placeId, category, label } = rows[ref - 1];
        return { ref, kind, label, ...(placeId && { placeId }), ...(category && { category }) };
      }) } };
    } catch { return fallback(result, 'MODEL_UNAVAILABLE'); }
    finally { active = false; }
  }
  return { modelAvailable, canAnswer, answer, fallback };
}
