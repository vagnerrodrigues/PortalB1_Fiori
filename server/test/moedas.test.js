'use strict';
/** Moedas: regras de data da PTAX (dia útil, fim de semana, feriado, antes da publicação) e gravação no SAP (simulado). */
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'moedas-'));
const assert = require('assert');
const sl = require('../core/slClient');
const engine = require('../modules/moedas/engine');
const bcb = require('../modules/moedas/bcb');
const scheduler = require('../modules/moedas/scheduler');

// PTAX USD: seg 07/12 a qui 10/12/2026; sex 11/12 feriado fictício (sem PTAX)
const L = new Map([
  ['2026-12-01', { compra: 5.30, venda: 5.31 }], ['2026-12-02', { compra: 5.32, venda: 5.33 }], ['2026-12-03', { compra: 5.34, venda: 5.35 }],
  ['2026-12-04', { compra: 5.36, venda: 5.37 }], ['2026-12-07', { compra: 5.40, venda: 5.41 }], ['2026-12-08', { compra: 5.42, venda: 5.43 }],
  ['2026-12-09', { compra: 5.44, venda: 5.45 }], ['2026-12-10', { compra: 5.46, venda: 5.47 }]
]);
const cfg = { ...engine.DEFAULTS };
const at = (s) => new Date(s);
const byDate = (items) => Object.fromEntries(items.map((i) => [i.date, i]));

(async () => {
  // Quarta 09/12, 10h: PTAX do dia ainda não saiu
  let p = byDate(engine.plan(cfg, new Map([['USD', new Map([...L].filter(([d]) => d <= '2026-12-08'))]]), at('2026-12-09T10:00:00')));
  assert.strictEqual(p['2026-12-09'].status, 'pending');
  assert.strictEqual(p['2026-12-06'].rate, 5.37); // domingo repete a sexta 04/12
  assert.strictEqual(p['2026-12-06'].ref, '2026-12-04');
  assert.strictEqual(p['2026-12-08'].rate, 5.43);
  console.log('  ✔ antes das 13h o dia fica aguardando; fim de semana repete a última PTAX (venda)');

  // Quarta 09/12, 14h: publicada
  p = byDate(engine.plan(cfg, new Map([['USD', L]]), at('2026-12-09T14:00:00')));
  assert.strictEqual(p['2026-12-09'].rate, 5.45);
  assert.ok(!p['2026-12-10']);
  // regra "dia seguinte": o dia 10 recebe a PTAX do dia 09; segunda 07 recebe a da sexta 04
  p = byDate(engine.plan({ ...cfg, mode: 'next' }, new Map([['USD', L]]), at('2026-12-09T14:00:00')));
  assert.strictEqual(p['2026-12-10'].rate, 5.45);
  assert.strictEqual(p['2026-12-07'].rate, 5.37);
  console.log('  ✔ regra do mesmo dia e regra do dia seguinte (D+1)');

  // Sexta 11/12 feriado: até 18h aguarda; depois repete a quinta
  p = byDate(engine.plan(cfg, new Map([['USD', L]]), at('2026-12-11T15:00:00')));
  assert.strictEqual(p['2026-12-11'].status, 'pending');
  p = byDate(engine.plan(cfg, new Map([['USD', L]]), at('2026-12-11T18:30:00')));
  assert.strictEqual(p['2026-12-11'].rate, 5.47);
  p = byDate(engine.plan({ ...cfg, fillGaps: false }, new Map([['USD', L]]), at('2026-12-11T18:30:00')));
  assert.strictEqual(p['2026-12-11'].status, 'skip');
  assert.strictEqual(p['2026-12-06'].status, 'skip');
  p = byDate(engine.plan({ ...cfg, rateType: 'compra' }, new Map([['USD', L]]), at('2026-12-10T14:00:00')));
  assert.strictEqual(p['2026-12-10'].rate, 5.46);
  console.log('  ✔ feriado: aguarda até o horário limite e repete a última PTAX; sem preenchimento, não grava; taxa de compra');

  // Gravação no SAP (Service Layer simulado)
  const sap = new Map([['USD|20261208', 5.5]]); // taxa manual já lançada
  const calls = [];
  sl.login = async () => ({ cookie: 'c' });
  sl.logout = async () => {};
  sl.request = async (t, c, m, p2, body) => {
    calls.push(p2);
    if (p2 === '/SBOBobService_GetCurrencyRate') { const v = sap.get(`${body.Currency}|${body.Date}`); if (!v) throw new sl.SLError(400, -1, 'No matching records'); return v; }
    if (p2 === '/SBOBobService_SetCurrencyRate') { sap.set(`${body.Currency}|${body.RateDate}`, Number(body.Rate)); return null; }
    return {};
  };
  const realClosings = bcb.closings;
  bcb.closings = async () => L;
  const T = { id: 'mt' };
  engine.save(T.id, { userName: 'manager', password: 'x', enabled: true }, 'teste');
  const out = await engine.run(T, { mock: false, now: at('2026-12-09T14:00:00'), by: 'teste' });
  assert.ok(out.ok, out.summary);
  assert.strictEqual(sap.get('USD|20261209'), 5.45);
  assert.strictEqual(sap.get('USD|20261206'), 5.37);
  assert.strictEqual(sap.get('USD|20261208'), 5.5); // manual mantida
  assert.strictEqual(byDate(out.items)['2026-12-08'].status, 'kept');
  assert.strictEqual(engine.history(T.id).lastSuccessDay, '2026-12-09');
  console.log(`  ✔ grava no SAP (${out.summary}); taxa lançada à mão é mantida`);

  calls.length = 0;
  const again = await engine.run(T, { mock: false, now: at('2026-12-09T15:00:00') });
  assert.strictEqual(calls.filter((c) => c.includes('SetCurrencyRate')).length, 0);
  assert.strictEqual(calls.length, 0, 'segunda execução não deveria nem abrir sessão no SAP');
  console.log(`  ✔ segunda execução no mesmo dia não chama o SAP (${again.summary})`);

  engine.save(T.id, { overwrite: true }, 'teste');
  sap.set('USD|20261208', 5.5);
  await engine.run(T, { mock: false, now: at('2026-12-09T16:00:00') });
  assert.strictEqual(sap.get('USD|20261208'), 5.43);
  console.log('  ✔ com "sobrescrever", corrige a taxa divergente');

  // agenda
  const h = engine.history(T.id);
  assert.strictEqual(scheduler.due({ ...cfg, enabled: true }, {}, at('2026-12-10T13:29:00')), false);
  assert.strictEqual(scheduler.due({ ...cfg, enabled: true }, {}, at('2026-12-10T13:30:00')), true);
  assert.strictEqual(scheduler.due({ ...cfg, enabled: true }, h, at('2026-12-09T20:00:00')), false);
  assert.strictEqual(scheduler.due({ ...cfg, enabled: true }, { lastAttempt: '2026-12-10T16:40:00.000Z' }, at('2026-12-10T13:50:00')), false); // 13:40 BRT, retenta em 30 min
  console.log('  ✔ agenda: a partir do horário, uma vez por dia, nova tentativa a cada 30 min');

  // validações e credencial
  assert.throws(() => engine.save(T.id, { currencies: [{ bcb: 'XYZ', sap: 'USD' }] }, 't'), /PTAX/);
  assert.throws(() => engine.save(T.id, { time: '25:00' }, 't'), /Horário/);
  assert.strictEqual(engine.publicConfig(T.id).passwordEnc, undefined);
  assert.strictEqual(engine.publicConfig(T.id).credential, true);
  bcb.closings = realClosings;
  console.log('  ✔ validação da configuração; senha nunca volta para a tela');
})().catch((e) => { console.error('FALHOU:', e); process.exit(1); });
