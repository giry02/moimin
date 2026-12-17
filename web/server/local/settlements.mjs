import {
  calculateSettlement, createSettlementLedger, deleteSettlementDeposit, deleteSettlementExpense, finalizeSettlement,
  isSettlementLedger, isSettlementReceipt, reconcileSettlementMembers, reopenSettlement,
  saveSettlementDeposit, saveSettlementExpense, setSettlementSettings, setSettlementTransferPaid,
} from '../../src/settlementModel.ts';

const recordId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,180}$/u.test(value);
const receiptRef = (aid,id) => 'settlement:' + aid + ':' + id;

export function createSettlements(db,{check,member,replacePhoto}) {
  db.exec(`CREATE TABLE IF NOT EXISTS settlements (
    gid TEXT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE, aid TEXT NOT NULL,
    revision INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (gid,aid)
  ) STRICT`);
  const group = db.prepare('SELECT id,owner,profile FROM clubs WHERE id=?');
  const appointment = db.prepare('SELECT payload FROM appointments WHERE id=? AND gid=?');
  const readRow = db.prepare('SELECT revision,payload FROM settlements WHERE gid=? AND aid=?');
  const userExists = db.prepare('SELECT 1 FROM users WHERE id=?');
  const media = db.prepare('SELECT 1 FROM media WHERE id=? AND gid=? AND ref=?');
  const members = db.prepare(`SELECT p.uid AS id,
    CASE WHEN ? THEN coalesce(nullif(p.nickname,''),u.display_name) ELSE u.display_name END AS name
    FROM people p JOIN users u ON u.id=p.uid
    WHERE p.gid=? AND p.status='APPROVED' ORDER BY p.rowid`);
  const put = db.prepare(`INSERT INTO settlements(gid,aid,revision,payload) VALUES(?,?,?,?)
    ON CONFLICT(gid,aid) DO UPDATE SET revision=excluded.revision,payload=excluded.payload`);

  function current(gid, aid, uid) {
    const club = group.get(gid);
    check(club && member(gid,uid),403,'SETTLEMENT_ACCESS');
    const profile = JSON.parse(club.profile);
    const row = aid && appointment.get(aid,gid);
    check(aid ? row : profile.spaceType !== 'ACTIVITY',404,'P0002');
    const event = row ? JSON.parse(row.payload) : undefined;
    const canEdit = profile.temporaryRoom?.disposition !== 'TRASH'
      && (club.owner === uid || event && (event.leadId === uid || event.editorIds.includes(uid)));
    const roster = members.all(Number(['HOBBY','GUIDE'].includes(profile.kind)),gid)
      .filter(person => !event || event.leadId === person.id || event.participants[person.id] === 'JOINED');
    const stored = readRow.get(gid,aid);
    const ledger = stored ? JSON.parse(stored.payload) : createSettlementLedger(roster);
    const view = reconcileSettlementMembers(ledger,roster);
    for (const person of view.members) {
      if (person.active === false && !userExists.get(person.id)) person.name = '이전 참여자';
    }
    for (const expense of view.expenses) {
      if (expense.receipt && !media.get(expense.receipt.url.slice(11),gid,receiptRef(aid,expense.id))) delete expense.receipt;
    }
    return { revision: stored?.revision ?? 0, ledger:view, canEdit:Boolean(canEdit) };
  }

  function change(gid,aid,uid,expectedRevision,action) {
    const {revision,ledger,canEdit} = current(gid,aid,uid);
    check(canEdit,403,'SETTLEMENT_ACCESS');
    check(Number.isSafeInteger(expectedRevision) && expectedRevision === revision,409,'SETTLEMENT_CONFLICT');
    check(action && typeof action === 'object' && !Array.isArray(action));
    let next;
    try {
      switch (action.type) {
        case 'settings':
          next = setSettlementSettings(ledger,{budget:action.budget,depositTarget:action.depositTarget});
          break;
        case 'expense': {
          const input = action.expense;
          check(input && recordId(input.id));
          const {id,title,amount,date,payerId,participantIds,receipt} = input;
          check(receipt === undefined || isSettlementReceipt(receipt));
          const expense = {id,title,amount,date,payerId,participantIds,...(receipt && {receipt:{url:receipt.url,name:receipt.name}})};
          next = saveSettlementExpense(ledger,expense);
          const ref = receiptRef(aid,id);
          const url = replacePhoto(gid,uid,ref,receipt?.url || '');
          const saved = next.expenses.find(item => item.id === id);
          if (url) saved.receipt.url = url;
          break;
        }
        case 'delete-expense':
          check(recordId(action.id));
          next = deleteSettlementExpense(ledger,action.id);
          replacePhoto(gid,uid,receiptRef(aid,action.id),'');
          break;
        case 'deposit': {
          const input = action.deposit;
          check(input && recordId(input.id));
          next = saveSettlementDeposit(ledger,{id:input.id,memberId:input.memberId,date:input.date,amount:input.amount});
          break;
        }
        case 'delete-deposit':
          check(recordId(action.id));
          next = deleteSettlementDeposit(ledger,action.id);
          break;
        case 'transfer-paid':
          check(typeof action.id === 'string' && action.id.length <= 180 && typeof action.paid === 'boolean');
          next = setSettlementTransferPaid(ledger,action.id,action.paid);
          break;
        case 'finalize': next = finalizeSettlement(ledger); break;
        case 'reopen': next = reopenSettlement(ledger); break;
        default: check(false,400,'SETTLEMENT_INPUT');
      }
    } catch (error) {
      if (error.status) throw error;
      check(false,400,'SETTLEMENT_INPUT');
    }
    check(isSettlementLedger(next) && next.expenses.length <= 500 && next.deposits.length <= 500 && next.history.length <= 100,
      400,'SETTLEMENT_INPUT');
    const payload = JSON.stringify(next);
    check(Buffer.byteLength(payload) <= 1_000_000,413,'SETTLEMENT_LIMIT');
    put.run(gid,aid,revision+1,payload);
  }

  return { read(gid,aid,uid) {
    const snapshot = current(gid,aid,uid);
    return {...snapshot, summary:calculateSettlement(snapshot.ledger)};
  }, change };
}
