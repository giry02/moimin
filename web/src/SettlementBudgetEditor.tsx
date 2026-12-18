import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Sparkles } from 'lucide-react';
import { automaticBudgetQuantity, BUDGET_CATEGORIES, calculateBudgetEstimate, classifyBudgetPrompt,
  type BudgetCategoryId, type BudgetEvidence, type BudgetEstimateInput } from './settlementEstimate';

type Props = {
  members: number;
  evidence: BudgetEvidence;
  saving: boolean;
  onCancel: () => void;
  onApply: (budget: number) => void;
};

type LineDraft = { quantity: string; rate: string };
const blank: LineDraft = { quantity: '', rate: '' };
const won = (amount: number) => new Intl.NumberFormat('ko-KR').format(amount) + '원';
const range = (money: { low: number; high: number; mid: number }) =>
  money.low === money.high ? <span className="settlement-budget__money">{won(money.mid)}</span>
    : <><span className="settlement-budget__money">{won(money.low)}</span> ~ <span className="settlement-budget__money">{won(money.high)}</span></>;
const positiveInteger = (input: string, max: number) => {
  if (!/^\d+$/.test(input.trim())) return undefined;
  const parsed = Number(input);
  return Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= max ? parsed : undefined;
};

export default function SettlementBudgetEditor({ members, evidence, saving, onCancel, onApply }: Props) {
  const [prompt, setPrompt] = useState('');
  const [people, setPeople] = useState(String(Math.max(1, Math.min(500, members))));
  const [nights, setNights] = useState('1');
  const [selected, setSelected] = useState<BudgetCategoryId[]>([]);
  const [drafts, setDrafts] = useState<Partial<Record<BudgetCategoryId, LineDraft>>>({});
  const [reservePercent, setReservePercent] = useState(10);
  const [interpreting, setInterpreting] = useState(false);
  const [interpretation, setInterpretation] = useState('');
  const requestId = useRef(0);
  useEffect(() => () => { requestId.current++; }, []);

  const count = positiveInteger(people, 500);
  const nightsCount = positiveInteger(nights, 30);
  const estimate = useMemo(() => {
    if (!count || (selected.includes('STAY') && !nightsCount) || !selected.length) return undefined;
    const lines: BudgetEstimateInput['lines'] = [];
    for (const id of selected) {
      const draft = drafts[id] ?? blank;
      const quantity = draft.quantity.trim() ? positiveInteger(draft.quantity, 20000) : undefined;
      const rate = draft.rate.trim() ? positiveInteger(draft.rate, 10000000) : undefined;
      if ((draft.quantity.trim() && quantity === undefined) || (draft.rate.trim() && rate === undefined)) return undefined;
      const automaticRoomNights = id === 'STAY' && nightsCount ? automaticBudgetQuantity(id, count, nightsCount) : undefined;
      lines.push({ id, quantity: quantity ?? automaticRoomNights, rate });
    }
    try { return calculateBudgetEstimate({ people: count, lines, reservePercent }, evidence); }
    catch { return undefined; }
  }, [count, drafts, evidence, nightsCount, reservePercent, selected]);

  const cancelInterpretation = () => { requestId.current++; setInterpreting(false); };
  const toggle = (id: BudgetCategoryId) => {
    cancelInterpretation();
    setSelected(items => items.includes(id) ? items.filter(item => item !== id) : [...items, id]);
  };
  const updateDraft = (id: BudgetCategoryId, patch: Partial<LineDraft>) => {
    setDrafts(current => ({ ...current, [id]: { ...blank, ...current[id], ...patch } }));
  };
  const interpret = async () => {
    const input = prompt.trim();
    if (!input) { setInterpretation('예시처럼 인원과 먹을 음식, 할 일을 입력해 주세요.'); return; }
    const id = ++requestId.current;
    const parsed = classifyBudgetPrompt(input);
    if (parsed.people !== undefined) setPeople(String(parsed.people));
    if (parsed.nights !== undefined) setNights(String(parsed.nights));
    if (parsed.uncertain) {
      setInterpreting(false);
      setSelected(parsed.categories);
      setInterpretation('제외하거나 아직 정하지 않은 조건이 있어 아래 항목을 직접 확인해 주세요.');
      return;
    }
    setInterpreting(true);
    setInterpretation('');
    try {
      const { loadBrowserSemanticModel } = await import('./browserSemanticModel');
      const model = await loadBrowserSemanticModel();
      if (id !== requestId.current) return;
      const vector = model.encode(input);
      const ranked = BUDGET_CATEGORIES.map(category => {
        const candidate = model.encode(category.semanticLabel);
        let score = 0;
        for (let i = 0; i < vector.length; i++) score += vector[i] * candidate[i];
        return { id: category.id, score };
      }).sort((a, b) => b.score - a.score);
      const explicit = new Set(parsed.categories);
      const ordered = ranked.filter(item => explicit.has(item.id)).map(item => item.id);
      if (ordered.length) {
        setSelected(ordered);
        setInterpretation('문장에 나온 비용 항목을 AI로 정리했어요. 인원과 선택 내용을 확인해 주세요.');
      } else if (ranked[0] && ranked[0].score >= 0.55 && ranked[0].score - (ranked[1]?.score ?? 0) >= 0.08 &&
        !/^(?:[\d\s.,?!명인원예산비용금액얼마정도계산추천해알려주세요]+)$/u.test(input)) {
        setSelected([ranked[0].id]);
        setInterpretation('AI가 문장과 가까운 항목을 제안했어요. 포함할 비용을 아래에서 확인해 주세요.');
      } else {
        setSelected([]);
        setInterpretation('비용 항목을 정확히 고르기 어려워요. 아래에서 필요한 항목을 선택해 주세요.');
      }
    } catch {
      if (id !== requestId.current) return;
      setSelected(parsed.categories);
      setInterpretation('AI 모델 연결을 확인할 수 없어 입력에 명시된 비용 항목으로 정리했어요. 필요한 항목을 직접 선택할 수도 있어요.');
    } finally {
      if (id === requestId.current) setInterpreting(false);
    }
  };

  return <div className="settlement-panel__editor settlement-budget">
    <h3><Sparkles size={18} aria-hidden="true"/>AI 예상 예산</h3>
    <p className="settlement-panel__meta">인원과 계획을 적으면 비용 항목을 추천하고, 이전 모임 지출이나 참고 단가로 초기 예산을 계산해요.</p>
    <label className="settlement-panel__field">어떤 모임인가요?
      <textarea value={prompt} maxLength={200} rows={3} placeholder="예: 8명 삼겹살에 맥주 마시고 카페도 갈 거야"
        onChange={event => { cancelInterpretation(); setPrompt(event.currentTarget.value); }}/>
    </label>
    <button type="button" className="settlement-budget__example" onClick={() => { cancelInterpretation(); setPrompt('8명 삼겹살에 맥주 마시고 카페도 갈 거야'); }}>
      예시 입력 · 8명 삼겹살, 맥주, 카페
    </button>
    <button type="button" onClick={() => void interpret()} disabled={interpreting || !prompt.trim()}>
      <Sparkles size={16} aria-hidden="true"/>{interpreting ? '항목 분석 중…' : 'AI로 항목 찾기'}
    </button>
    {interpretation && <p className="settlement-panel__meta" role="status">{interpretation}</p>}
    <div className="settlement-budget__people">
      <label className="settlement-panel__field">예상 참석 인원
        <span className="settlement-panel__amount"><input inputMode="numeric" value={people} onChange={event => { cancelInterpretation(); setPeople(event.currentTarget.value); }} maxLength={3}/><span aria-hidden="true">명</span></span>
      </label>
      <label className="settlement-panel__field">예비비 비율
        <select value={reservePercent} onChange={event => setReservePercent(Number(event.currentTarget.value))}>
          {[0, 5, 10, 15].map(percent => <option key={percent} value={percent}>{percent}%</option>)}
        </select>
      </label>
    </div>
    <fieldset className="settlement-budget__categories settlement-panel__participants">
      <legend>비용 항목 선택</legend>
      <div className="settlement-budget__category-grid">
        {BUDGET_CATEGORIES.map(category => <button type="button" key={category.id} aria-pressed={selected.includes(category.id)}
          onClick={() => toggle(category.id)}>{selected.includes(category.id) && <Check size={14} aria-hidden="true"/>}{category.label}</button>)}
      </div>
    </fieldset>
    {selected.includes('STAY') && <label className="settlement-panel__field">숙박 일수
      <span className="settlement-panel__amount"><input inputMode="numeric" value={nights} maxLength={2} onChange={event => { cancelInterpretation(); setNights(event.currentTarget.value); }}/><span aria-hidden="true">박</span></span>
      <small className="settlement-panel__meta">기본 객실 수는 2인 1실 기준으로 계산해요.</small>
    </label>}
    {selected.length > 0 && <div className="settlement-budget__breakdown">
      <h3>항목별 예상 비용</h3>
      {selected.map(categoryId => {
        const category = BUDGET_CATEGORIES.find(item => item.id === categoryId)!;
        const line = estimate?.lines.find(item => item.id === categoryId);
        const draft = drafts[categoryId] ?? blank;
        return <article className="settlement-budget__line" key={categoryId}>
          <div className="settlement-panel__row">
            <span className="settlement-panel__row-text"><strong>{category.label}</strong>
              {line && <small>{line.quantity}{line.unit} × {won(line.unitPrice.mid)}</small>}
            </span>
            <strong>{line ? won(line.total.mid) : '확인 필요'}</strong>
          </div>
          {line && <><p className="settlement-panel__meta">{line.source === 'history' && line.sample ?
            (line.sample.examples ? '예시 기록 평균 ' : '최근 모임 기록 평균 ') + line.sample.count + '건 · 합산 ' + line.sample.people + '인 · 영수증 ' + line.sample.receipts + '건' :
            line.source === 'manual' ? '직접 입력한 단가' : '참고 단가 가정 · 실제 가격 확인 필요'}</p>
            <p className="settlement-panel__meta">단가 {range(line.unitPrice)} · 예상 {range(line.total)}</p></>}
          <details className="settlement-panel__details">
            <summary>수량·단가 조정 <ChevronDown size={16} aria-hidden="true"/></summary>
            <div className="settlement-budget__adjustments">
              <label className="settlement-panel__field">{category.label} 수량
                <input inputMode="numeric" maxLength={5} value={draft.quantity} placeholder={line ? String(line.quantity) + line.unit : '자동 계산'}
                  onChange={event => updateDraft(categoryId, { quantity: event.currentTarget.value })}/>
              </label>
              <label className="settlement-panel__field">{category.label} 단가
                <input inputMode="numeric" maxLength={8} value={draft.rate} placeholder={line ? won(line.unitPrice.mid) : '자동 계산'}
                  onChange={event => updateDraft(categoryId, { rate: event.currentTarget.value })}/>
              </label>
              <small className="settlement-panel__meta">비워두면 자동 수량과 참고·과거 단가를 사용해요.</small>
            </div>
          </details>
        </article>;
      })}
    </div>}
    {selected.length > 0 && !estimate && <p className="settlement-panel__notice" role="status">인원·숙박 일수와 항목별 수량 또는 단가를 확인해 주세요.</p>}
    {estimate && <div className="settlement-budget__summary" aria-live="polite">
      <dl className="settlement-budget__totals">
        <div><dt>항목별 합계</dt><dd>{won(estimate.subtotal.mid)}</dd></div>
        <div><dt>예비비 {reservePercent}%</dt><dd>{won(estimate.reserve.mid)}</dd></div>
      </dl>
      <div className="settlement-panel__headline"><div><span>예상 총예산</span><strong>{won(estimate.total.mid)}</strong></div></div>
      <p className="settlement-panel__meta">참고 범위 {range(estimate.total)}</p>
      <div className="settlement-budget__per-person">1인당 예상 {won(estimate.perPerson.mid)} <small>{range(estimate.perPerson)}</small></div>
      <p className="settlement-panel__meta">최근 모임 지출의 실제 단가와 참고 가정을 사용한 계획용 금액이에요. 결제 전 실제 메뉴·인원과 업체 가격을 확인해 주세요.</p>
    </div>}
    <div className="settlement-panel__form-actions">
      <button type="button" disabled={saving} onClick={onCancel}>취소</button>
      <button type="button" className="settlement-panel__primary" disabled={saving || !estimate || interpreting}
        onClick={() => estimate && onApply(estimate.total.mid)}>예상 예산 적용</button>
    </div>
    <p className="settlement-panel__meta">적용하면 전체 예산에 반영돼요. 지출과 입금은 각자 확인해 등록해 주세요.</p>
  </div>;
}
