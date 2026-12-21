import { SETTLEMENT_POT_ID, type SettlementExpense, type SettlementLedger } from './settlementModel.ts';

export interface MoneyRange { low: number; mid: number; high: number }
const money = (low: number, mid = low, high = mid): MoneyRange => ({ low, mid, high });

// Planning assumptions inherited from the native estimate screen; these are not surveyed prices.
export const BUDGET_CATEGORIES = [
  { id: 'PORK', label: '돼지고기 구이', unit: '인분', reference: money(18000, 25000, 35000), keywords: /삼겹살|오겹살|항정살|목살|돼지고기|돼지 ?갈비|돼지 ?구이/u, semanticLabel: '돼지고기 삼겹살 목살 돼지갈비 숯불구이' },
  { id: 'BEEF', label: '소고기 구이', unit: '인분', reference: money(35000, 55000, 85000), keywords: /소고기|쇠고기|한우|소 ?갈비|채끝|등심/u, semanticLabel: '소고기 한우 스테이크 등심 소갈비' },
  { id: 'MEAT', label: '고기·구이', unit: '인분', reference: money(20000, 32000, 55000), keywords: /고기|고깃집|바비큐|바베큐|육류/u, semanticLabel: '고기구이 육류 숯불 바비큐 고깃집' },
  { id: 'FISH', label: '회·해산물', unit: '인분', reference: money(26000, 42000, 65000), keywords: /횟집|회덮밥|모[둠듬]회|생선회|막회|사시미|숙성회|참치회|광어회?|방어회?|연어회|해산물|수산시장|(?<![가-힣0-9])회(?=$|[^가-힣]|를|로|는|은|을|랑|와|과|도|가|만)/u, semanticLabel: '신선한 생선회 횟집 해산물 수산시장' },
  { id: 'MEAL', label: '일반 식사', unit: '인분', reference: money(9000, 15000, 24000), keywords: /한식|백반|국밥|점심|저녁|식사|회식|분식|뷔페|파스타|치킨|피자|냉면/u, semanticLabel: '함께 먹는 점심 저녁 식사 한끼 식당 한식' },
  { id: 'CAFE', label: '카페·디저트', unit: '인분', reference: money(4000, 7000, 12000), keywords: /카페|커피|디저트|케이크|아메리카노|라떼|찻집|티타임|말차|녹차|홍차|차\s*(?:를\s*)?한\s*잔/u, semanticLabel: '커피 티타임 카페 디저트 케이크 빵집' },
  { id: 'DRINK', label: '주류·음료', unit: '인분', reference: money(4000, 9000, 18000), keywords: /주류|맥주|소주|와인|하이볼|음료|(?:^|[^가-힣])술(?:$|[^가-힣]|도|은|를)/u, semanticLabel: '술 주류 칵테일 음료 가벼운 한잔 펍' },
  { id: 'TRANSIT', label: '교통', unit: '인분', reference: money(3000, 8000, 18000), keywords: /교통|버스|지하철|기차|KTX|택시|왕복|차비/iu, semanticLabel: '교통 요금 이동 버스 기차 택시' },
  { id: 'PARKING', label: '주차', unit: '대', reference: money(2000, 8000, 20000), keywords: /주차/u, semanticLabel: '자동차 주차장 주차료 차량' },
  { id: 'STAY', label: '숙박', unit: '실·박', reference: money(65000, 130000, 220000), keywords: /숙박|숙소|호텔|펜션|리조트|(?:^|[^0-9])[0-9]+박/u, semanticLabel: '숙박 방 예약 숙소 방에서 하룻밤 호텔' },
  { id: 'ACTIVITY', label: '체험·입장', unit: '인분', reference: money(8000, 20000, 45000), keywords: /체험|입장|전시|관람|공연|워크숍|클래스|공방/u, semanticLabel: '체험 입장권 티켓 공연 문화생활 놀거리' },
  { id: 'VENUE', label: '공간 대관', unit: '회', reference: money(40000, 90000, 200000), keywords: /대관|회의실|공간 대여|파티룸|장소 대여/u, semanticLabel: '대관 모임 공간 빌리기 회의실 파티룸' },
] as const;

export type BudgetCategoryId = typeof BUDGET_CATEGORIES[number]['id'];
export interface BudgetEvidenceSample extends MoneyRange {
  count: number;
  people: number;
  receipts: number;
  examples?: number;
}
export type BudgetEvidence = Partial<Record<BudgetCategoryId, BudgetEvidenceSample>>;
export interface BudgetEstimateInput {
  people: number;
  lines: Array<{ id: BudgetCategoryId; quantity?: number; rate?: number }>;
  reservePercent: number;
}
export interface BudgetEstimateLine {
  id: BudgetCategoryId;
  label: string;
  unit: string;
  quantity: number;
  unitPrice: MoneyRange;
  total: MoneyRange;
  source: 'history' | 'reference' | 'manual';
  sample?: Pick<BudgetEvidenceSample, 'count' | 'people' | 'receipts' | 'examples'>;
}
export interface BudgetEstimate {
  people: number;
  lines: BudgetEstimateLine[];
  subtotal: MoneyRange;
  reserve: MoneyRange;
  total: MoneyRange;
  perPerson: MoneyRange;
}

const MAX_PEOPLE = 500;
const MAX_RATE = 10_000_000;
const MAX_UNITS = 20_000;
const categories = new Map(BUDGET_CATEGORIES.map(category => [category.id, category]));
const headcount = /(?<![0-9])([0-9]{1,4})\s*(?:명|인(?!당|원))/u;
const negated = /^(?:는|은|를|을|도)?\s*(?:없이|제외|빼고|말고|대신|안\s*(?:먹|마시|가|갈)|필요\s*없|불필요)/u;
const uncertain = /없이|제외|빼고|말고|대신|안\s*(?:먹|마시|가|갈)|필요\s*없|불필요|미정|모르|아무거나|아무렇게/u;

function matchingCategories(text: string, skipNegated: boolean): BudgetCategoryId[] {
  const matched = BUDGET_CATEGORIES.filter(category => {
    if (!skipNegated) return category.keywords.test(text);
    const matches = text.matchAll(new RegExp(category.keywords.source, category.keywords.flags + 'g'));
    return Array.from(matches).some(match => !negated.test(text.slice(match.index! + match[0].length).trim()));
  }).map(category => category.id);
  const specificMeat = matched.includes('PORK') || matched.includes('BEEF');
  return matched.filter(id =>
    !(id === 'MEAT' && specificMeat)
    && !(id === 'MEAL' && (specificMeat || matched.includes('MEAT') || matched.includes('FISH')) && !/한식|백반|국밥|브런치|뷔페/u.test(text))
    && !(id === 'TRANSIT' && matched.includes('PARKING') && !/버스|지하철|기차|KTX|택시|왕복|차비/iu.test(text)));
}

export function classifyBudgetPrompt(prompt: string): { people?: number; categories: BudgetCategoryId[]; nights?: number; uncertain: boolean } {
  const people = Number(headcount.exec(prompt)?.[1] ?? 0);
  const nights = Number(/(?<![0-9])([0-9]{1,2})\s*박/u.exec(prompt)?.[1] ?? 0);
  return {
    ...(people > 0 && { people }),
    categories: matchingCategories(prompt, true),
    ...(nights > 0 && nights <= 30 && { nights }),
    uncertain: uncertain.test(prompt),
  };
}

export function settlementToday(): string {
  return new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
}

type EvidenceExpense = Pick<SettlementExpense, 'title' | 'amount' | 'date' | 'participantIds' | 'receipt'>;
type EvidenceAccumulator = BudgetEvidenceSample & { amount: number };

/** A receipt-backed entry is a normal recorded expense, not an externally verified market price. */
export function collectBudgetEvidence(expenses: readonly EvidenceExpense[], today = settlementToday()): BudgetEvidence {
  const earliest = new Date(Date.parse(today + 'T00:00:00Z') - 365 * 86400_000).toISOString().slice(0, 10);
  const byCategory: Partial<Record<BudgetCategoryId, EvidenceAccumulator>> = {};
  const examplesByCategory: Partial<Record<BudgetCategoryId, EvidenceAccumulator>> = {};
  const ordered = [...expenses].sort((a, b) => b.date.localeCompare(a.date));
  for (const expense of ordered) {
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(expense.date) || expense.date < earliest || expense.date > today) continue;
    const date = Date.parse(expense.date + 'T00:00:00Z');
    if (!Number.isFinite(date) || new Date(date).toISOString().slice(0, 10) !== expense.date) continue;
    const matches = matchingCategories(expense.title, false);
    if (matches.length !== 1) continue; // Do not assign a combined receipt to multiple categories.
    const id = matches[0];
    if (categories.get(id)?.unit !== '인분') continue; // Room/car counts are absent from ordinary expense records.
    const people = expense.participantIds.length;
    if (!Number.isInteger(people) || people < 1 || people > MAX_PEOPLE ||
        !Number.isSafeInteger(expense.amount) || expense.amount < people || expense.amount > MAX_RATE * people) continue;
    const rate = Math.round(expense.amount / people);
    const example = /^\[예시\]/u.test(expense.title.trim());
    const collection = example ? examplesByCategory : byCategory;
    const sample = collection[id] ?? { count: 0, people: 0, receipts: 0, examples: 0, amount: 0, low: rate, mid: rate, high: rate };
    if (sample.count >= 30) continue;
    sample.count++;
    sample.people += people;
    sample.receipts += Number(Boolean(expense.receipt));
    sample.examples = (sample.examples ?? 0) + Number(example);
    sample.amount += expense.amount;
    sample.low = Math.min(sample.low, rate);
    sample.high = Math.max(sample.high, rate);
    sample.mid = Math.round(sample.amount / sample.people);
    collection[id] = sample;
  }
  const result: BudgetEvidence = {};
  for (const id of categories.keys()) {
    const sample = byCategory[id] ?? examplesByCategory[id];
    if (sample) {
      const { amount: _amount, ...statistics } = sample;
      result[id] = statistics;
    }
  }
  return result;
}

const positive = (value: unknown, limit: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= limit;
const add = (a: MoneyRange, b: MoneyRange): MoneyRange => money(a.low + b.low, a.mid + b.mid, a.high + b.high);
const scale = (value: MoneyRange, factor: number): MoneyRange =>
  money(Math.ceil(value.low * factor), Math.ceil(value.mid * factor), Math.ceil(value.high * factor));
const goodRate = (range: MoneyRange) => positive(range.low, MAX_RATE) && positive(range.mid, MAX_RATE) && positive(range.high, MAX_RATE)
  && range.low <= range.mid && range.mid <= range.high;
const record = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const isMoney = (value: unknown): value is MoneyRange =>
  record(value) && positive(value.low, MAX_RATE) && positive(value.mid, MAX_RATE) && positive(value.high, MAX_RATE)
    && value.low <= value.mid && value.mid <= value.high;

export function isBudgetEvidence(value: unknown): value is BudgetEvidence {
  return record(value) && Object.entries(value).every(([id, sample]) => {
    const category = categories.get(id as BudgetCategoryId);
    return category?.unit === '인분' && record(sample) && isMoney(sample)
      && positive(sample.count, 30) && positive(sample.people, MAX_PEOPLE * 30)
      && typeof sample.receipts === 'number' && Number.isInteger(sample.receipts) && sample.receipts >= 0 && sample.receipts <= sample.count
      && (sample.examples === undefined || typeof sample.examples === 'number' && Number.isInteger(sample.examples)
        && sample.examples >= 0 && sample.examples <= sample.count);
  });
}

export function automaticBudgetQuantity(id: BudgetCategoryId, people: number, nights = 1): number {
  return id === 'STAY' ? Math.ceil(people / 2) * nights
    : id === 'PARKING' ? Math.ceil(people / 4) : id === 'VENUE' ? 1 : people;
}

export function calculateBudgetEstimate(input: BudgetEstimateInput, evidence: BudgetEvidence = {}): BudgetEstimate {
  if (!input || !positive(input.people, MAX_PEOPLE) || !Array.isArray(input.lines) || !input.lines.length ||
      input.lines.length > categories.size || ![0, 5, 10, 15].includes(input.reservePercent)) {
    throw new Error('예상 인원, 비용 항목과 예비비를 확인해 주세요.');
  }
  const seen = new Set<BudgetCategoryId>();
  const lines: BudgetEstimateLine[] = input.lines.map(line => {
    const category = categories.get(line?.id);
    if (!category || seen.has(line.id) || (line.quantity !== undefined && !positive(line.quantity, MAX_UNITS)) ||
        (line.rate !== undefined && !positive(line.rate, MAX_RATE))) {
      throw new Error('비용 항목, 수량 또는 단가를 확인해 주세요.');
    }
    seen.add(line.id);
    const sample = evidence[line.id];
    const observed = sample && category.unit === '인분' && goodRate(sample) && positive(sample.count, 30)
      && positive(sample.people, MAX_PEOPLE * 30) && Number.isInteger(sample.receipts) && sample.receipts >= 0 && sample.receipts <= sample.count;
    const unitPrice = line.rate !== undefined ? money(line.rate)
      : observed ? money(sample.low, sample.mid, sample.high) : category.reference;
    const quantity = line.quantity ?? automaticBudgetQuantity(line.id, input.people);
    return {
      id: line.id, label: category.label, unit: category.unit, quantity, unitPrice, total: scale(unitPrice, quantity),
      source: line.rate !== undefined ? 'manual' : observed ? 'history' : 'reference',
      ...(observed && line.rate === undefined && { sample: { count: sample.count, people: sample.people, receipts: sample.receipts, examples: sample.examples ?? 0 } }),
    };
  });
  const subtotal = lines.reduce((sum, line) => add(sum, line.total), money(0));
  const reserve = money(Math.ceil(subtotal.low * input.reservePercent / 100),
    Math.ceil(subtotal.mid * input.reservePercent / 100), Math.ceil(subtotal.high * input.reservePercent / 100));
  const total = add(subtotal, reserve);
  const perPerson = money(Math.ceil(total.low / input.people), Math.ceil(total.mid / input.people), Math.ceil(total.high / input.people));
  return { people: input.people, lines, subtotal, reserve, total, perPerson };
}

export interface HistoryEntry {
  date: string;
  activityId: string;
  title: string;
  spent: number;
  depositTotal: number;
  expenses: Array<{ id: string; title: string; amount: number; payerName: string; participantCount: number }>;
  deposits: Array<{ id: string; amount: number; memberName: string }>;
  batches: Array<{ closedAt: string; transferCount: number; total: number; paidAmount: number; paidCount: number;
    transfers: Array<{ fromName: string; toName: string; amount: number; paid: boolean }> }>;
}

export function validSettlementMonth(month: unknown): month is string {
  return typeof month === 'string' && /^\d{4}-(?:0[1-9]|1[0-2])$/u.test(month) && month >= '0001-01';
}

const natural = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const string = (value: unknown): value is string => typeof value === 'string';
export function isHistoryEntry(value: unknown): value is HistoryEntry {
  return record(value) && string(value.date) && /^\d{4}-\d{2}-\d{2}$/u.test(value.date)
    && string(value.activityId) && string(value.title) && natural(value.spent) && natural(value.depositTotal)
    && Array.isArray(value.expenses) && value.expenses.every(row => record(row) && string(row.id) && string(row.title)
      && natural(row.amount) && string(row.payerName) && natural(row.participantCount))
    && Array.isArray(value.deposits) && value.deposits.every(row => record(row) && string(row.id) && natural(row.amount) && string(row.memberName))
    && Array.isArray(value.batches) && value.batches.every(row => record(row) && string(row.closedAt)
      && natural(row.transferCount) && natural(row.total) && natural(row.paidAmount) && natural(row.paidCount)
      && Array.isArray(row.transfers) && row.transfers.every(transfer => record(transfer)
        && string(transfer.fromName) && string(transfer.toName) && natural(transfer.amount) && typeof transfer.paid === 'boolean'));
}

/** Group expenses, deposits and recorded settlement confirmations by Korean calendar date. */
export function getSettlementHistory(ledger: SettlementLedger, month: string, title: string, activityId = ''): HistoryEntry[] {
  if (!validSettlementMonth(month)) throw new Error('정산 월을 확인해 주세요.');
  const grouped = new Map<string, HistoryEntry>();
  const names = new Map(ledger.members.map(member => [member.id, member.name]));
  names.set(SETTLEMENT_POT_ID, '공동 계좌');
  const name = (id: string) => names.get(id) || '이전 참여자';
  const entry = (date: string) => {
    if (!date.startsWith(month + '-')) return null;
    const value = grouped.get(date) ?? { date, activityId, title, spent: 0, depositTotal: 0, expenses: [], deposits: [], batches: [] };
    grouped.set(date, value);
    return value;
  };
  for (const expense of ledger.expenses) {
    const value = entry(expense.date);
    if (!value) continue;
    value.spent += expense.amount;
    value.expenses.push({ id: expense.id, title: expense.title, amount: expense.amount,
      payerName: name(expense.payerId), participantCount: expense.participantIds.length });
  }
  for (const deposit of ledger.deposits) {
    const value = entry(deposit.date);
    if (!value) continue;
    value.depositTotal += deposit.amount;
    value.deposits.push({ id: deposit.id, amount: deposit.amount, memberName: name(deposit.memberId) });
  }
  for (const batch of [...ledger.history, ...(ledger.final ? [ledger.final] : [])]) {
    const utc = Date.parse(batch.closedAt);
    if (!Number.isFinite(utc)) continue;
    const date = new Date(utc + 9 * 3600_000).toISOString().slice(0, 10);
    const value = entry(date);
    if (!value) continue;
    const paid = batch.transfers.filter(transfer => transfer.paid);
    value.batches.push({
      closedAt: batch.closedAt, transferCount: batch.transfers.length,
      total: batch.transfers.reduce((sum, transfer) => sum + transfer.amount, 0),
      paidAmount: paid.reduce((sum, transfer) => sum + transfer.amount, 0), paidCount: paid.length,
      transfers: batch.transfers.map(transfer => ({
        fromName: name(transfer.fromId), toName: name(transfer.toId), amount: transfer.amount, paid: transfer.paid,
      })),
    });
  }
  return [...grouped.values()].sort((a, b) => a.date.localeCompare(b.date));
}
