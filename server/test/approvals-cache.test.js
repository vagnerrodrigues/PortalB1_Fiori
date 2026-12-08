'use strict';
/** Aprovações sem SQL liberado (OWDD bloqueada): leitura única por empresa, páginas de 500, cache e invalidação. */
const assert = require('assert');
const sl = require('../core/slClient');

let loads = 0;
let lastPage = 0;
let delay = 100;
const ROWS = [
  { Code: 1, ObjectType: '1470000113', IsDraft: 'Y', Status: 'arsPending', CurrentStage: 1, DraftEntry: 10, ApprovalRequestLines: [{ UserID: 7, StageCode: 1, Status: 'ardPending' }] },
  { Code: 2, ObjectType: '1470000113', IsDraft: 'Y', Status: 'arsPending', CurrentStage: 1, DraftEntry: 11, ApprovalRequestLines: [{ UserID: 8, StageCode: 1, Status: 'ardPending' }] },
  { Code: 3, ObjectType: '1470000113', IsDraft: 'Y', Status: 'arsPending', CurrentStage: 1, DraftEntry: 12, ApprovalRequestLines: [{ UserID: 7, StageCode: 1, Status: 'ardPending' }] }
];
sl.getAll = async (t, c, path, max, pageSize) => {
  if (path.startsWith('/ApprovalRequests')) {
    loads++; lastPage = pageSize;
    await new Promise((r) => setTimeout(r, delay));
    return ROWS.map((x) => ({ ...x }));
  }
  return [];
};
sl.request = async () => ({ value: [] });
const approvalsSql = require('../modules/compras/approvalsSql');
const b1 = require('../modules/compras/sl');
const T = { id: 'appr' };
approvalsSql._off.add(T.id); // SL recusou OWDD/WDD1

(async () => {
  // 3 usuários abrindo a tela inicial ao mesmo tempo -> 1 leitura da empresa
  const users = [7, 8, 9].map((k) => ({ internalKey: k, userCode: `u${k}` }));
  const counts = await Promise.all(users.map((u) => b1.countPendingApprovals(T, { cookie: `c${u.internalKey}` }, u)));
  assert.deepStrictEqual(counts, [2, 1, 0]);
  assert.strictEqual(loads, 1);
  assert.strictEqual(lastPage, 500);
  console.log('  ✔ pendências: 3 usuários simultâneos, 1 leitura da empresa, páginas de 500');

  // Gravou algo (soft): devolve na hora o dado anterior e atualiza por trás
  b1.clearPending(T, { hard: false });
  delay = 300;
  const t0 = Date.now();
  assert.strictEqual(await b1.countPendingApprovals(T, { cookie: 'c7' }, users[0]), 2);
  assert.ok(Date.now() - t0 < 100, 'não deveria esperar o SAP');
  await new Promise((r) => setTimeout(r, 350));
  assert.strictEqual(loads, 2);
  console.log('  ✔ após gravação: resposta imediata com o dado anterior e atualização em segundo plano');

  // Decisão de aprovação (hard): relê de verdade
  b1.clearPending(T);
  delay = 50;
  ROWS.shift();
  assert.strictEqual(await b1.countPendingApprovals(T, { cookie: 'c7' }, users[0]), 1);
  assert.strictEqual(loads, 3);
  console.log('  ✔ após decisão: cache descartado e pendências relidas');
})().catch((e) => { console.error('FALHOU:', e); process.exit(1); });
