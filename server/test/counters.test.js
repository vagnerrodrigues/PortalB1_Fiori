'use strict';
/** Contadores da tela inicial (último valor na hora) e leituras de aprovação por SQL. */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-counters-'));
process.env.COUNTER_WAIT_MS = '40';

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const ok = (s) => console.log(`  ✔ ${s}`);
const { createCounters } = require('../modules/compras/counters');

(async () => {
  let calls = 0;
  let n = 5;
  const readers = { mine: async () => { calls++; const v = n; await sleep(120); return v; }, approvals: async () => 2 };

  let c = createCounters();
  let t = Date.now();
  let r = await c.read('t', 'ana', readers);
  assert(Date.now() - t < 110); assert.deepStrictEqual(r._pending, ['mine', 'approvals']);
  await c.read('t', 'ana', readers); await c.read('t', 'ana', readers);
  assert.strictEqual(calls, 1);
  ok('primeira abertura não trava e perguntar de novo não repete a leitura no SAP');
  await sleep(150);
  assert.deepStrictEqual(await c.read('t', 'ana', readers), { mine: 5, approvals: 2 }); assert.strictEqual(calls, 1);
  ok('leitura concluída: valores completos, sem _pending');

  n = 6; c = createCounters(); // portal reiniciado
  t = Date.now(); r = await c.read('t', 'ana', readers);
  assert(Date.now() - t < 35); assert.strictEqual(r.mine, 5); assert(r._pending.includes('mine'));
  await sleep(150); assert.strictEqual((await c.read('t', 'ana', readers)).mine, 6);
  ok('depois de reiniciar: último valor na hora e atualização por trás');

  n = 7; c.expire('t'); await c.read('t', 'ana', readers); // começa a ler 7
  n = 8; c.expire('t'); await sleep(150); // gravação durante a leitura
  await c.read('t', 'ana', readers); await sleep(150);
  assert.strictEqual((await c.read('t', 'ana', readers)).mine, 8);
  ok('gravação durante a leitura: o valor antigo não fica valendo');

  c.expire('t');
  const err = console.error; console.error = () => {};
  await c.read('t', 'ana', { mine: async () => { throw new Error('SL fora'); } }); await sleep(10);
  r = await c.read('t', 'ana', { mine: async () => 0 }); console.error = err;
  assert.deepStrictEqual(r, { mine: 8 });
  ok('falha no SAP mantém o último valor; perfil sem acesso não recebe os outros contadores');
  assert.strictEqual((await c.read('t', 'a.b', { mine: async () => 1 })).mine, 1); await sleep(5);
  assert.strictEqual((await createCounters().read('t', 'a_b', { mine: async () => 3 })).mine, 3);
  ok('usuários com nomes parecidos não compartilham o valor salvo');

  // ---- pedidos do ano
  const oc = require('../modules/compras/ordersCache');
  let v = 1; let reads = 0;
  const o = (id = 'o', db = 'DB') => ({ tenant: { id, companyDB: db, serviceLayerUrl: 'u' }, ctx: {}, year: new Date().getFullYear(), b1: { ordersForYear: async () => { reads++; const x = v; await sleep(20); return [x]; } } });
  assert.deepStrictEqual(await oc.get(o()), [1]); v = 2; oc.clear('o');
  assert.deepStrictEqual(await oc.get(o()), [1]); assert(oc.updating('o')); await sleep(40);
  assert.deepStrictEqual(await oc.get(o()), [2]); assert.strictEqual(reads, 2);
  assert.deepStrictEqual(await oc.get({ ...o(), force: true }), [2]); assert.strictEqual(reads, 3);
  delete require.cache[require.resolve('../modules/compras/ordersCache')];
  const oc2 = require('../modules/compras/ordersCache');
  assert.deepStrictEqual(await oc2.get(o()), [2]); assert.strictEqual(reads, 3);
  delete require.cache[require.resolve('../modules/compras/ordersCache')];
  v = 9; assert.deepStrictEqual(await require('../modules/compras/ordersCache').get(o('o', 'OUTRA')), [9]);
  ok('pedidos: anterior na hora após gravar ou reiniciar, novo em seguida; outra base não reaproveita');

  const swr = require('../modules/compras/swr').createSwr(); let s = 0; const fn = async () => ++s;
  const opt = { fresh: 20, stale: 200 };
  assert.strictEqual(await swr.get('k', opt, fn), 1); assert.strictEqual(await swr.get('k', opt, fn), 1); await sleep(30);
  assert.strictEqual(await swr.get('k', opt, fn), 1); await sleep(5); assert.strictEqual(await swr.get('k', opt, fn), 2);
  assert.strictEqual(await swr.get('k', { ...opt, force: true }, fn), 3); await sleep(210);
  assert.strictEqual(await swr.get('k', opt, fn), 4);
  ok('telas pesadas: na hora dentro do prazo, atualiza por trás, espera quando está velho');

  // painel: gravação com contratos lentos não deixa o painel antigo guardado
  const dash = require('../modules/compras/dashboard');
  let total = 100; const yr = new Date().getFullYear();
  const db1 = { ordersForYear: async () => { const x = total; await sleep(5); return [{ total: x, date: `${yr}-01-02`, status: 'OPEN', cardCode: 'F' }]; },
    listAgreements: async () => { await sleep(40); return []; } };
  const bd = () => dash.build({ tenant: { id: 'd', companyDB: 'D', serviceLayerUrl: 'u' }, ctx: {}, b1: db1, year: yr, buildMap: () => ({}) });
  assert.strictEqual((await bd()).orders.total, 100); total = 250; dash.clear('d');
  assert.strictEqual((await bd()).orders.total, 100); await sleep(60);
  assert.strictEqual((await bd()).orders.total, 250);
  ok('painel: depois de gravar, a segunda abertura já traz o valor novo');

  // ---- SQL de aprovações
  const sqlQuery = require('../core/sqlQuery');
  const log = [];
  let mode = 'ok';
  sqlQuery.run = async (_t, _c, q) => {
    log.push(q.code); await sleep(5);
    if (mode === 'timeout') { const e = new Error('Service Layer não respondeu a tempo'); e.status = 504; e.code = 'TIMEOUT'; throw e; }
    if (mode === 'blocked') { const e = new Error("Table 'OWDD' not accessible"); e.status = 400; throw e; }
    return { rows: [{ WddCode: 1, ObjType: '1470000113', IsDraft: 'Y', DraftEntry: 10, Status: 'W', OwnerID: 7, StepCode: 1, UserID: 9, LineStatus: 'W' }] };
  };
  const a = require('../modules/compras/approvalsSql');
  const b1 = require('../modules/compras/sl');
  const T = { id: 'sqlc' };
  const list = () => b1.approvalsForDrafts(T, {}, '', undefined, { owner: 7 });
  await Promise.all([list(), list()]); assert.strictEqual((await list()).size, 1);
  assert.deepStrictEqual(log, ['PB_APPR_OWNER']);
  b1.clearPending(T, { hard: false }); await list(); assert.strictEqual(log.length, 2);
  ok('aprovações por SQL: várias listas, uma consulta; gravação força reler');
  log.length = 0; assert.strictEqual(await a.countByOwner(T, {}, 7), 1); assert.deepStrictEqual(log, ['PB_APPR_OWNER_N']);
  ok('contagem usa a consulta enxuta');
  const w = console.warn; console.warn = () => {}; console.error = () => {};
  mode = 'timeout'; assert.strictEqual(await a.byOwner(T, {}, 7), null);
  assert(!a._off.has(T.id) && !a._plainOnly.has(T.id));
  mode = 'blocked'; assert.strictEqual(await a.byOwner(T, {}, 7), null); assert(a._off.has(T.id));
  console.warn = w; console.error = err;
  ok('timeout não desliga o SQL até reiniciar; tabela bloqueada continua desligando');
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  console.log('\nCONTADORES: OK');
})().catch((e) => { console.error(e); process.exit(1); });
