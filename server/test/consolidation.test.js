'use strict';
/** Mesa de consolidação: regras (função pura), acesso, pedido consolidado no mock e corpo enviado ao Service Layer. */
process.env.MOCK = '1';
const os = require('os');
const fs = require('fs');
const path = require('path');
process.env.SETTINGS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pb1-cons-settings-'));
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pb1-cons-data-'));
process.env.PORTAL_SECRET = 'teste';
const assert = require('assert');
const cons = require('../modules/compras/consolidation');

const H = { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' };
const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const ok = (msg) => console.log('  ✔', msg);

function unit() {
  const today = new Date('2026-12-10T12:00:00Z');
  const L = (prEntry, prLine, itemCode, quantity, requiredDate, extra = {}) => ({
    prEntry, prDocNum: prEntry + 1000, prLine, itemCode, itemName: `Item ${itemCode}`, uom: 'UN', quantity, requiredDate,
    requester: `Req${prEntry}`, branch: 1, warehouse: '01', costCenter: 'ADM', estimatedPrice: 0, ...extra
  });
  const lines = [
    L(1, 0, 'A', 100, '2026-12-30'), L(2, 0, 'A', 50, '2026-12-28'), L(3, 0, 'A', 30, '2026-12-14', { inRfq: 9 }),
    L(1, 1, 'B', 10, '2026-12-05'), L(4, 0, 'B', 5, '2026-12-12'),
    L(5, 0, 'C', 7, '2026-12-20'),
    L(6, 0, 'A', 20, '2026-12-25', { branch: 2 })
  ];
  const history = [
    { itemCode: 'A', cardCode: 'V1', cardName: 'Vend 1', date: '2026-11-01', price: 10, quantity: 40 },
    { itemCode: 'A', cardCode: 'V1', cardName: 'Vend 1', date: '2026-08-01', price: 9, quantity: 60 },
    { itemCode: 'B', cardCode: 'V2', cardName: 'Vend 2', date: '2026-10-01', price: 5, quantity: 10 },
    { itemCode: 'B', cardCode: 'V3', cardName: 'Vend 3', date: '2026-07-01', price: 4, quantity: 10 }
  ];
  const agreements = [{ agreementNo: 77, cardCode: 'V2', cardName: 'Vend 2', endDate: '2027-06-30', lines: [{ lineNum: 0, itemCode: 'B', openQty: 100, unitPrice: 4.5 }] }];
  const out = cons.build({ lines, history, agreements, today });
  const a1 = out.groups.find((g) => g.key === '1|A');
  assert.strictEqual(a1.quantity, 150, 'linha já em cotação fica fora da demanda livre');
  assert.deepStrictEqual([a1.requests, a1.freeLines, a1.inRfqLines, a1.consolidable], [2, 2, 1, true]);
  assert.deepStrictEqual([a1.suggestion, a1.vendor.cardCode, a1.refPrice, a1.estimatedValue], ['order', 'V1', 10, 1500]);
  assert.strictEqual(a1.volumeFactor, 3, 'demanda 150 ÷ média 50 por pedido');
  assert.strictEqual(a1.savingVsLast, 150, '(10 - 9) × 150');
  assert.ok(a1.reasons.some((r) => r.code === 'canWait'), 'necessidade em 18 dias: dá para segurar');
  ok('item igual de várias solicitações vira um grupo (linha em cotação fica de fora); preço, volume e economia calculados');

  const b1 = out.groups.find((g) => g.key === '1|B');
  assert.deepStrictEqual([b1.suggestion, b1.vendor.cardCode, b1.refPrice, b1.urgency], ['agreement', 'V2', 4.5, 'late']);
  const c1 = out.groups.find((g) => g.key === '1|C');
  assert.deepStrictEqual([c1.consolidable, c1.suggestion, c1.price, c1.estimatedValue], [false, 'rfq', null, null]);
  assert.ok(out.groups.find((g) => g.key === '2|A'), 'filial diferente = grupo diferente');
  assert.strictEqual(out.groups[0].consolidable, true);
  ok('contrato vigente cobrindo a demanda vira sugestão de consumo; sem histórico, cotar; filial separa grupos');

  assert.deepStrictEqual([out.summary.consolidable, out.summary.documentsAvoided], [2, 2]);
  const v1 = out.byVendor.find((v) => v.cardCode === 'V1' && v.branch === 1);
  assert.ok(v1 && v1.items === 1);
  ok(`resumo: ${out.summary.consolidable} oportunidades, ${out.summary.documentsAvoided} documentos evitados; agrupamento por fornecedor`);

  const open = lines.map((l) => ({ ...l }));
  let v = cons.validateOrder({ cardCode: 'V1', dueDate: '2026-12-20', lines: [{ prEntry: 1, prLine: 0 }, { prEntry: 6, prLine: 0 }] }, open, '2026-12-10');
  assert.ok(v.errors.some((e) => /filial/.test(e)));
  v = cons.validateOrder({ cardCode: 'V1', dueDate: '2026-12-20', lines: [{ prEntry: 1, prLine: 0, quantity: 101 }, { prEntry: 99, prLine: 0 }] }, open, '2026-12-10');
  assert.ok(v.errors.some((e) => /só tem 100 em aberto/.test(e)) && v.errors.some((e) => /não está mais em aberto/.test(e)));
  v = cons.validateOrder({ cardCode: 'V1', dueDate: '2026-12-20', lines: [{ prEntry: 1, prLine: 0 }, { prEntry: 1, prLine: 0 }] }, open, '2026-12-10');
  assert.ok(v.errors.some((e) => /repetida/.test(e)));
  v = cons.validateOrder({ cardCode: 'V1', dueDate: '2026-12-20', lines: [{ prEntry: 1, prLine: 0, quantity: 60, unitPrice: 9.5 }, { prEntry: 2, prLine: 0 }] }, open, '2026-12-10');
  assert.deepStrictEqual([v.errors, v.branch, v.lines.map((l) => l.quantity)], [[], 1, [60, 50]]);
  ok('pedido consolidado validado contra as linhas abertas: uma filial, sem passar do saldo, sem linha repetida ou baixada');

  v = cons.validateOrder({ cardCode: 'V1', dueDate: '2026-12-20', mode: 'merged', lines: [{ prEntry: 1, prLine: 0, quantity: 60 }] }, open, '2026-12-10');
  assert.ok(v.errors.some((e) => /quantidade em aberto inteira/.test(e)), 'linha única não aceita parcial');
  const merged = cons.mergeLines([
    { ...open[0], unitPrice: 9.5 }, { ...open[1], unitPrice: 9.5, costCenter: 'PROD' }, { ...open[0], prEntry: 7, prDocNum: 1007, warehouse: '02', unitPrice: 9.5 }
  ], '2026-12-20');
  assert.deepStrictEqual(merged.map((l) => [l.itemCode, l.quantity, l.warehouse, l.costCenter || null, l.freeText, l.sources.length]),
    [['A', 150, '01', null, 'Solic. 1001, 1002', 2], ['A', 100, '02', 'ADM', 'Solic. 1007', 1]]);
  ok('linha única por item: soma as solicitações, separa por depósito, centro de custo só se for o mesmo, origem no texto da linha');

  const ags = [{ agreementNo: 77, cardCode: 'V2', cardName: 'Vend 2', lines: [{ lineNum: 0, itemCode: 'B', openQty: 12, unitPrice: 4.5 }] }];
  const lb = () => [{ ...open[3], quantity: 10, unitPrice: 9, agreementNo: 77, agreementLine: null }, { ...open[4], quantity: 5, unitPrice: 9, agreementNo: 77, agreementLine: null }];
  assert.ok(cons.applyAgreements(lb(), ags, 'V2').some((e) => /saldo de 12 e o pedido usa 15/.test(e)), 'saldo do contrato somado por item');
  assert.ok(cons.applyAgreements(lb(), ags, 'V9').some((e) => /outro fornecedor/.test(e)));
  const okLines = lb().slice(0, 1);
  assert.deepStrictEqual([cons.applyAgreements(okLines, ags, 'V2'), okLines[0].unitPrice, okLines[0].agreementLine], [[], 4.5, 0]);
  ok('contrato no pedido consolidado: do mesmo fornecedor, com o item e saldo para a soma; preço passa a ser o do contrato');
}

async function api() {
  const app = require('../index');
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, p, body, cookie) => {
    const r = await fetch(base + p, { method, headers: { ...H, ...(cookie ? { Cookie: cookie } : {}) }, body: body && JSON.stringify(body) });
    return { status: r.status, json: await r.json().catch(() => null), cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
  };
  const login = async (u) => (await call('POST', '/api/login', { tenantId: 'demo', userName: u, password: '1234' })).cookie;
  try {
    const req = await login('requisitante');
    const buy = await login('comprador');
    const en = await login('buyer');
    assert.strictEqual((await call('GET', '/api/m/compras/consolidation', null, req)).status, 403);
    const me = (await call('GET', '/api/me', null, buy)).json;
    assert.ok(me.modules.find((m) => m.id === 'compras').tiles.some((t) => t.id === 'consolidation' && t.route === 'compras.consolidation'));
    const meEn = (await call('GET', '/api/me', null, en)).json;
    assert.strictEqual(meEn.modules.find((m) => m.id === 'compras').tiles.find((t) => t.id === 'consolidation').title, 'Consolidation desk');
    ok('mesa só para compradores (tile traduzido pelo idioma do usuário no SAP)');

    const desk = await call('GET', '/api/m/compras/consolidation', null, buy);
    assert.strictEqual(desk.status, 200, JSON.stringify(desk.json));
    assert.ok(desk.json.summary.consolidable >= 3 && desk.json.priceSource === 'demo');
    const g = desk.json.groups.find((x) => x.itemCode === 'MP-0002');
    assert.ok(g && g.requests === 3 && g.price && g.vendor && g.consolidable);
    ok(`demonstração: ${desk.json.summary.consolidable} itens consolidáveis, R$ ${desk.json.summary.consolidableValue} em jogo`);

    const bad = await call('POST', '/api/m/compras/consolidation/order', { cardCode: 'F0001', dueDate: day(10),
      lines: [{ prEntry: g.lines[0].prEntry, prLine: g.lines[0].prLine, quantity: g.lines[0].quantity + 1 }] }, buy);
    assert.strictEqual(bad.status, 400);
    const badEn = await call('POST', '/api/m/compras/consolidation/order', { cardCode: 'F0001', dueDate: day(10), lines: [{ prEntry: 9999, prLine: 0 }] }, en);
    assert.ok(/no longer open/.test(badEn.json.error), badEn.json.error);
    ok('erros de saldo e linha baixada (mensagens traduzidas)');

    const res = await call('POST', '/api/m/compras/consolidation/order', { cardCode: 'F0001', dueDate: day(10),
      lines: g.lines.map((l) => ({ prEntry: l.prEntry, prLine: l.prLine, quantity: l.quantity, unitPrice: 0.4 })) }, buy);
    assert.strictEqual(res.status, 201, JSON.stringify(res.json));
    assert.deepStrictEqual([res.json.kind, res.json.lines, res.json.requests.length], ['po', 3, 3]);
    const po = (await call('GET', `/api/m/compras/docs/po/${res.json.source}/${res.json.entry}`, null, buy)).json;
    assert.ok(po.lines.every((l) => l.baseType === 'pr' && l.unitPrice === 0.4 && l.itemCode === 'MP-0002'));
    assert.ok(/Pedido consolidado/.test(po.comments));
    const after = (await call('GET', '/api/m/compras/consolidation', null, buy)).json;
    assert.ok(!after.groups.some((x) => x.itemCode === 'MP-0002'), 'solicitações baixadas pelo pedido');
    const again = await call('POST', '/api/m/compras/consolidation/order', { cardCode: 'F0001', dueDate: day(10),
      lines: [{ prEntry: g.lines[0].prEntry, prLine: g.lines[0].prLine }] }, buy);
    assert.strictEqual(again.status, 400);
    ok('pedido consolidado: 1 pedido, 3 linhas com vínculo à solicitação, preço do comprador, solicitações baixadas');

    // Consumindo contrato guarda-chuva (demo: contrato da EPI Brasil com o item MC-0101)
    const gc = after.groups.find((x) => x.itemCode === 'MC-0101');
    assert.ok(gc.agreement && gc.suggestion === 'agreement');
    const agBefore = (await call('GET', `/api/m/compras/agreements/${gc.agreement.agreementNo}`, null, buy)).json.lines.find((l) => l.itemCode === 'MC-0101');
    const wrongVendor = await call('POST', '/api/m/compras/consolidation/order', { cardCode: 'F0001', dueDate: day(10),
      lines: gc.lines.map((l) => ({ prEntry: l.prEntry, prLine: l.prLine, unitPrice: 1, agreementNo: gc.agreement.agreementNo })) }, buy);
    assert.ok(wrongVendor.status === 400 && /outro fornecedor/.test(wrongVendor.json.error));
    const withAg = await call('POST', '/api/m/compras/consolidation/order', { cardCode: gc.agreement.cardCode, dueDate: day(10),
      lines: gc.lines.map((l) => ({ prEntry: l.prEntry, prLine: l.prLine, unitPrice: 99, agreementNo: gc.agreement.agreementNo })) }, buy);
    assert.strictEqual(withAg.status, 201, JSON.stringify(withAg.json));
    const poAg = (await call('GET', `/api/m/compras/docs/po/${withAg.json.source}/${withAg.json.entry}`, null, buy)).json;
    assert.ok(poAg.lines.every((l) => l.agreementNo === gc.agreement.agreementNo && l.unitPrice === gc.agreement.unitPrice && l.baseType === 'pr'));
    const agAfter = (await call('GET', `/api/m/compras/agreements/${gc.agreement.agreementNo}`, null, buy)).json.lines.find((l) => l.itemCode === 'MC-0101');
    assert.strictEqual(agAfter.usedQty - agBefore.usedQty, gc.quantity);
    ok(`pedido consolidado consumindo o contrato ${gc.agreement.agreementNo}: vínculo com solicitação e contrato, preço do contrato, saldo consumido`);

    // Linha única por item (tenant demo: lineMode "choose")
    assert.strictEqual(after.options.lineMode, 'choose');
    const gm = after.groups.find((x) => x.itemCode === 'MP-0001');
    const merged = await call('POST', '/api/m/compras/consolidation/order', { cardCode: 'F0001', dueDate: day(10), mode: 'merged',
      lines: gm.lines.map((l) => ({ prEntry: l.prEntry, prLine: l.prLine, unitPrice: 18.5 })) }, buy);
    assert.strictEqual(merged.status, 201, JSON.stringify(merged.json));
    assert.deepStrictEqual([merged.json.mode, merged.json.docLines, merged.json.closeErrors], ['merged', 1, []]);
    const poM = (await call('GET', `/api/m/compras/docs/po/${merged.json.source}/${merged.json.entry}`, null, buy)).json;
    assert.deepStrictEqual([poM.lines.length, poM.lines[0].quantity, poM.lines[0].baseEntry, /Solic\./.test(poM.lines[0].freeText)], [1, gm.quantity, null, true]);
    const afterM = (await call('GET', '/api/m/compras/consolidation', null, buy)).json;
    assert.ok(!afterM.groups.some((x) => x.itemCode === 'MP-0001'), 'portal encerrou as solicitações de origem');
    ok(`linha única por item: 1 linha de ${gm.quantity} ${gm.uom} no pedido e as ${gm.requests} solicitações encerradas pelo portal`);

    // Linha única acima da alçada: fica em aprovação, solicitações reservadas até o pedido ser gerado
    const apr = await login('aprovador');
    const gb = afterM.groups.find((x) => x.itemCode === 'MC-0100');
    const big = await call('POST', '/api/m/compras/consolidation/order', { cardCode: 'F0002', dueDate: day(10), mode: 'merged',
      lines: gb.lines.map((l) => ({ prEntry: l.prEntry, prLine: l.prLine, unitPrice: 80 })) }, buy);
    assert.strictEqual(big.json.source, 'draft', JSON.stringify(big.json));
    let deskR = (await call('GET', '/api/m/compras/consolidation', null, buy)).json.groups.find((x) => x.key === gb.key);
    assert.deepStrictEqual([deskR.inOrderLines, deskR.freeLines], [gb.lines.length, 0]);
    const dup = await call('POST', '/api/m/compras/consolidation/order', { cardCode: 'F0002', dueDate: day(10),
      lines: [{ prEntry: gb.lines[0].prEntry, prLine: gb.lines[0].prLine, unitPrice: 1 }] }, buy);
    assert.ok(dup.status === 400 && /pedido em aprovação/.test(dup.json.error));
    const pend = (await call('GET', '/api/m/compras/approvals', null, apr)).json.find((a) => a.draftEntry === big.json.entry || a.entry === big.json.entry);
    assert.ok(pend, 'pedido em aprovação');
    assert.strictEqual((await call('POST', `/api/m/compras/approvals/${pend.approvalCode}/decision`, { approve: true }, apr)).status, 200);
    const fin = await call('POST', `/api/m/compras/docs/po/draft/${big.json.entry}/finalize`, {}, buy);
    assert.strictEqual(fin.status, 200, JSON.stringify(fin.json));
    deskR = (await call('GET', '/api/m/compras/consolidation', null, buy)).json.groups.find((x) => x.key === gb.key);
    assert.ok(!deskR, 'solicitações encerradas quando o rascunho virou pedido');
    ok('linha única em aprovação: solicitações reservadas (sem pedido em dobro) e encerradas quando o pedido é gerado');

    // Linha em cotação ativa não vai para pedido direto
    const g2 = (await call('GET', '/api/m/compras/consolidation', null, buy)).json.groups.find((x) => x.consolidable);
    const rfq = await call('POST', '/api/m/compras/rfq', { title: 'teste', deadline: day(5),
      lines: [{ ...g2.lines[0], itemCode: g2.itemCode, itemName: g2.itemName }], suppliers: [{ cardCode: 'F0002' }] }, buy);
    assert.strictEqual(rfq.status, 201, JSON.stringify(rfq.json));
    const desk2 = (await call('GET', '/api/m/compras/consolidation', null, buy)).json.groups.find((x) => x.key === g2.key);
    assert.strictEqual(desk2.inRfqLines, 1);
    const blocked = await call('POST', '/api/m/compras/consolidation/order', { cardCode: 'F0002', dueDate: day(10),
      lines: [{ prEntry: g2.lines[0].prEntry, prLine: g2.lines[0].prLine }] }, buy);
    assert.ok(blocked.status === 400 && /cotação nº/.test(blocked.json.error));
    ok('linha que já está em cotação online aparece marcada e não vira pedido direto');

    // Pasta de anexos do SAP inacessível (mensagem 131-102): cotação e pedido saem sem vínculo e o portal baixa as solicitações
    const mdb = require('../modules/compras/mock')._db;
    const newPr = async (qty) => (await call('POST', '/api/m/compras/purchase-requests', { requiredDate: day(12),
      lines: [{ itemCode: 'TI-0501', quantity: qty, costCenter: 'TI', warehouse: '03' }] }, req)).json;
    const [p1, p2, p3, p4] = [await newPr(1), await newPr(2), await newPr(3), await newPr(4)];
    [p1, p2, p3, p4].forEach((x) => { mdb.pr.find((d) => d.entry === x.entry).attachmentEntry = 99; });
    mdb.flags.noAttachmentFolder = true;
    try {
      const rfqA = await call('POST', '/api/m/compras/rfq', { title: 'anexo', deadline: day(5),
        lines: [p1, p2].map((x) => ({ prEntry: x.entry, prDocNum: x.docNum, prLine: 0, itemCode: 'TI-0501', itemName: 'Monitor', uom: 'UN', quantity: x === p1 ? 1 : 2 })),
        suppliers: [{ cardCode: 'F0003' }] }, buy);
      assert.strictEqual(rfqA.status, 201, JSON.stringify(rfqA.json));
      assert.ok(rfqA.json.suppliers[0].pq.unlinked);
      const pqDoc = (await call('GET', `/api/m/compras/docs/pq/doc/${rfqA.json.suppliers[0].pq.entry}`, null, buy)).json;
      assert.ok(pqDoc.lines.every((l) => !l.baseEntry && /Solic\./.test(l.freeText)));
      await call('POST', `/api/m/compras/rfq/${rfqA.json.id}/suppliers/F0003/answer`, { lines: rfqA.json.lines.map((l) => ({ key: l.key, quoted: true, unitPrice: 900 })) }, buy);
      const aw = await call('POST', `/api/m/compras/rfq/${rfqA.json.id}/award`, {}, buy);
      assert.strictEqual(aw.status, 200, JSON.stringify(aw.json));
      const open1 = (await call('GET', '/api/m/compras/rfq/sources', null, buy)).json;
      assert.ok(![p1.entry, p2.entry].some((e) => open1.some((l) => l.prEntry === e)), 'solicitações baixadas pelo portal após o pedido');
      ok('pasta de anexos do SAP inacessível: cotação sai sem vínculo (origem no texto) e o pedido adjudicado baixa as solicitações');

      const gA = (await call('GET', '/api/m/compras/consolidation', null, buy)).json.groups.find((x) => x.itemCode === 'TI-0501');
      const linesA = gA.lines.filter((l) => [p3.entry, p4.entry].includes(l.prEntry));
      const poA = await call('POST', '/api/m/compras/consolidation/order', { cardCode: 'F0003', dueDate: day(10), mode: 'linked',
        lines: linesA.map((l) => ({ prEntry: l.prEntry, prLine: l.prLine, unitPrice: 600 })) }, buy);
      assert.strictEqual(poA.status, 201, JSON.stringify(poA.json));
      assert.deepStrictEqual([poA.json.unlinked, poA.json.docLines, poA.json.closeErrors], [true, 2, []]);
      const poDocA = (await call('GET', `/api/m/compras/docs/po/${poA.json.source}/${poA.json.entry}`, null, buy)).json;
      assert.ok(poDocA.lines.every((l) => !l.baseEntry && l.unitPrice === 600 && /Solic\./.test(l.freeText)));
      const open2 = (await call('GET', '/api/m/compras/rfq/sources', null, buy)).json;
      assert.ok(![p3.entry, p4.entry].some((e) => open2.some((l) => l.prEntry === e)));
      ok('pedido consolidado com a pasta de anexos inacessível: sai sem vínculo, uma linha por solicitação, e o portal baixa as solicitações');
    } finally {
      mdb.flags.noAttachmentFolder = false;
    }
  } finally {
    server.close();
  }
}

function slShape() {
  const sl = require('../core/slClient');
  const calls = [];
  const orig = { request: sl.request, getAll: sl.getAll };
  sl.request = async (t, c, method, p, body) => {
    calls.push({ method, p, body });
    if (p.startsWith('/Drafts?')) return { value: [] };
    if (method === 'POST' && p === '/PurchaseOrders') return { DocEntry: 70, DocNum: 9070 };
    if (method === 'POST' && p === '/PurchaseQuotations') return { DocEntry: 12, DocNum: 5012 };
    if (method === 'GET' && p.startsWith('/PurchaseRequests(40)')) {
      return { DocumentLines: [{ LineNum: 2, ItemCode: 'A1', Quantity: 5, UoMEntry: 7, UoMCode: 'CX', TaxCode: 'C01', Usage: 9, CSTforCBS: '00', CSTforIBS: '00', CBSClassification: '000001', FreeText: null, DocumentLinesBinAllocations: [] }] };
    }
    if (method === 'GET' && p.startsWith("/Items('AV1')")) return { UoMGroupEntry: 3, DefaultPurchasingUoMEntry: 12 };
    if (method === 'GET' && p.startsWith("/Items('MAN')")) return { UoMGroupEntry: -1, DefaultPurchasingUoMEntry: null };
    if (/\/List$/.test(p.split('?')[0])) throw new sl.SLError(400, -1, "Table 'OPOR' not accessible");
    if (p.startsWith('/SQLQueries(')) throw new sl.SLError(404, -1, 'not found');
    return {};
  };
  sl.getAll = async (t, c, p) => {
    calls.push({ method: 'GET', p });
    if (p.startsWith('/PurchaseOrders?') && p.includes('$orderby=DocEntry desc') && !p.includes('DocDate ge')) {
      return [{ DocEntry: 9, DocumentLines: [{ ItemCode: 'Z9', CSTforCBS: '200', CSTforIBS: '200' }] },
        { DocEntry: 8, DocumentLines: [{ ItemCode: 'B9', CSTforCBS: '410', CSTforIBS: '410', TaxCode: 'X' }] }];
    }
    if (p.startsWith('/PurchaseOrders?')) {
      return [{ DocEntry: 5, DocDate: '2026-11-03T00:00:00Z', CardCode: 'F1', CardName: 'Forn 1',
        DocumentLines: [{ ItemCode: 'A1', Price: 3.5, Quantity: 10 }, { ItemCode: 'A2', Price: 0, Quantity: 1 }, { ItemCode: null, Price: 9, Quantity: 1 }] }];
    }
    return [];
  };
  const proc = require('../modules/compras/sl-procure');
  return (async () => {
    try {
      const out = await proc.createPurchaseOrder({ id: 't' }, {}, { userCode: 'u' }, {
        cardCode: 'F1', dueDate: '2026-12-20',
        lines: [{ baseKind: 'pr', baseEntry: 40, baseLine: 1, quantity: 5, unitPrice: 9.9 }, { baseKind: 'pr', baseEntry: 41, baseLine: 0, quantity: 2, unitPrice: 9.9 }]
      });
      assert.strictEqual(out.docNum, 9070);
      const body = calls.find((c) => c.p === '/PurchaseOrders').body;
      assert.deepStrictEqual(body.DocumentLines[0], { BaseType: 1470000113, BaseEntry: 40, BaseLine: 1, Quantity: 5, ShipDate: undefined, UnitPrice: 9.9 });
      assert.strictEqual(body.DocumentLines[1].BaseEntry, 41);
      calls.length = 0;
      await proc.createPurchaseOrder({ id: 't' }, {}, { userCode: 'u' }, { cardCode: 'F1', dueDate: '2026-12-20',
        lines: [{ baseKind: 'pr', baseEntry: 42, baseLine: 0, quantity: 3, unitPrice: 4.5, agreementNo: 77, agreementLine: 1 }] });
      assert.deepStrictEqual(calls.find((c) => c.p === '/PurchaseOrders').body.DocumentLines[0],
        { BaseType: 1470000113, BaseEntry: 42, BaseLine: 0, Quantity: 3, ShipDate: undefined, UnitPrice: 4.5, AgreementNo: 77, AgreementRowNumber: 1 });
      ok('Service Layer: um pedido com linhas copiadas de várias solicitações (BaseType 1470000113), preço informado e contrato (AgreementNo)');

      await proc.closeRequestLines({ id: 't' }, {}, 40, [0, 1], { all: true });
      await proc.closeRequestLines({ id: 't' }, {}, 41, [2]);
      assert.ok(calls.some((c) => c.method === 'POST' && c.p === '/PurchaseRequests(40)/Close'));
      assert.deepStrictEqual(calls.find((c) => c.method === 'PATCH' && c.p === '/PurchaseRequests(41)').body, { DocumentLines: [{ LineNum: 2, LineStatus: 'bost_Close' }] });
      ok('linha única: solicitação inteira atendida = Close nativo; parte das linhas = PATCH LineStatus bost_Close');

      calls.length = 0;
      await proc.createQuotation({ id: 't' }, {}, { cardCode: 'F1', requiredDate: '2026-12-20', validUntil: '2026-12-15', unlinked: true,
        lines: [{ prEntry: 40, prDocNum: 1040, prLine: 2, itemCode: 'A1', quantity: 5, warehouse: '01' }] });
      const pqL = calls.find((c) => c.p === '/PurchaseQuotations').body.DocumentLines[0];
      assert.deepStrictEqual([pqL.BaseType, pqL.ItemCode, pqL.Quantity, pqL.WarehouseCode, pqL.FreeText], [undefined, 'A1', 5, '01', 'Solic. 1040']);
      assert.deepStrictEqual([pqL.CSTforCBS, pqL.CSTforIBS, pqL.CBSClassification, pqL.TaxCode, pqL.Usage], ['200', '200', undefined, 'C01', 9]);
      ok('Service Layer: oferta sem vínculo: código de imposto e utilização da solicitação; CST de CBS/IBS do último pedido aceito (a solicitação tinha "00")');

      calls.length = 0;
      await proc.createQuotation({ id: 't' }, {}, { cardCode: 'F1', requiredDate: '2026-12-20', validUntil: '2026-12-15', unlinked: true,
        lines: [{ prEntry: 40, prDocNum: 1040, prLine: 2, itemCode: 'A1', quantity: 5 }, { itemCode: 'AV1', quantity: 1 }, { itemCode: 'MAN', quantity: 2 }] });
      const uomL = calls.find((c) => c.p === '/PurchaseQuotations').body.DocumentLines;
      assert.deepStrictEqual(uomL.map((l) => l.UoMEntry), [7, 12, undefined]);
      assert.ok(!calls.some((c) => c.p.startsWith("/Items('A1')")), 'linha da solicitação não consulta o item');
      calls.length = 0;
      await proc.createPurchaseOrder({ id: 't' }, {}, { userCode: 'u' }, { cardCode: 'F1', dueDate: '2026-12-20',
        lines: [{ itemCode: 'A1', quantity: 5, unitPrice: 2, taxFrom: { prEntry: 40, prLine: 2 } }, { itemCode: 'AV1', quantity: 1, unitPrice: 3 }] });
      assert.deepStrictEqual(calls.find((c) => c.p === '/PurchaseOrders').body.DocumentLines.map((l) => l.UoMEntry), [7, 12]);
      ok('linha sem vínculo leva a unidade de medida (UoMEntry) da solicitação; item avulso usa a UM de compra do cadastro; grupo manual não envia (erro 1470000315)');

      calls.length = 0;
      await proc.createPurchaseOrder({ id: 't', defaults: { lineDefaults: { CSTforCBS: '000', CSTforIBS: '000' } } }, {}, { userCode: 'u' }, { cardCode: 'F1', dueDate: '2026-12-20',
        lines: [{ itemCode: 'A1', quantity: 5, unitPrice: 2, taxFrom: { prEntry: 40, prLine: 2 } }, { itemCode: 'B9', quantity: 1, unitPrice: 3 }] });
      const poLs = calls.find((c) => c.p === '/PurchaseOrders').body.DocumentLines;
      assert.deepStrictEqual([poLs[0].CSTforCBS, poLs[0].TaxCode, poLs[1].CSTforCBS, poLs[1].CSTforIBS, poLs[1].TaxCode], ['000', 'C01', '000', '000', undefined]);
      calls.length = 0;
      await proc.createPurchaseOrder({ id: 't' }, {}, { userCode: 'u' }, { cardCode: 'F1', dueDate: '2026-12-20', lines: [{ itemCode: 'B9', quantity: 1, unitPrice: 3 }] });
      assert.strictEqual(calls.find((c) => c.p === '/PurchaseOrders').body.DocumentLines[0].CSTforCBS, '410');
      calls.length = 0;
      const reqPrev = sl.request;
      sl.request = async (t, c, method, p2, body) => {
        if (method === 'POST' && p2 === '/PurchaseOrders') { calls.push({ method, p: p2, body }); throw new sl.SLError(400, -1, "[DocumentLines.CSTforCBS][line: 1] , 'Linked value 00 does not exist'"); }
        return reqPrev(t, c, method, p2, body);
      };
      const errTax = await proc.createPurchaseOrder({ id: 't' }, {}, { userCode: 'u' }, { cardCode: 'F1', dueDate: '2026-12-20', lines: [{ itemCode: 'B9', quantity: 1, unitPrice: 3 }] }).catch((e) => e);
      sl.request = reqPrev;
      assert.ok(/CSTforCBS=410/.test(errTax.message) && /último pedido do item/.test(errTax.message), errTax.message);
      // SAP aceita o campo vazio: a segunda tentativa passa
      calls.length = 0;
      sl.request = async (t, c, method, p2, body) => {
        if (method === 'POST' && p2 === '/PurchaseOrders') {
          calls.push({ method, p: p2, body });
          if (body.DocumentLines[0].CSTforCBS !== '') throw new sl.SLError(400, -1, "[DocumentLines.CSTforCBS][line: 1] , 'Linked value 00 does not exist'");
          return { DocEntry: 71, DocNum: 9071 };
        }
        return reqPrev(t, c, method, p2, body);
      };
      const okBlank = await proc.createPurchaseOrder({ id: 't' }, {}, { userCode: 'u' }, { cardCode: 'F1', dueDate: '2026-12-20', lines: [{ itemCode: 'NOVO', quantity: 1, unitPrice: 3 }] });
      sl.request = reqPrev;
      const tries = calls.filter((c) => c.p === '/PurchaseOrders').map((c) => [c.body.DocumentLines[0].CSTforCBS, c.body.DocumentLines[0].CSTforIBS]);
      assert.deepStrictEqual([okBlank.docNum, tries.length, tries[1]], [9071, 2, ['', '']]);
      ok('pedido sem base: padrão da empresa (lineDefaults) ganha; sem padrão, CST do último pedido do mesmo item; SAP recusando o "00" → tenta CST de CBS/IBS vazio; erro final mostra o que foi enviado');

      const h = await proc.itemPriceHistory({ id: 't' }, {}, { since: '2026-01-01' });
      assert.deepStrictEqual([h.mode, h.rows.length, h.rows[0].price, h.rows[0].date], ['odata', 1, 3.5, '2026-11-03']);
      assert.ok(calls.some((c) => c.p.startsWith('/PurchaseOrders?') && c.p.includes("DocDate ge '2026-01-01'")));
      ok('histórico de preços: SQL recusado → leitura OData dos pedidos (sem preço zero nem linha sem item)');
    } finally {
      Object.assign(sl, orig);
    }
  })();
}

(async () => {
  try {
    unit();
    await api();
    await slShape();
    console.log('\nMesa de consolidação: OK');
  } catch (e) {
    console.error('FALHOU:', e);
    process.exitCode = 1;
  }
  setTimeout(() => process.exit(process.exitCode || 0), 50);
})();
