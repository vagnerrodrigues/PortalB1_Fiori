'use strict';
/** BETO ativo: datas do SQLQueries, busca tolerante, fila do dia, cobrança, preços e pedido que começa pelos itens. */
process.env.MOCK = '1';
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.SETTINGS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pb1-settings-'));
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pb1-ativo-'));
process.env.PORTAL_SECRET = 'teste';
process.env.BETO_SCHEDULER = '0';
const assert = require('assert');
const { DatabaseSync } = require('node:sqlite');
const { isoDates } = require('../core/sqlQuery');
const repoMod = require('../modules/beto/repo');
const wh = require('../modules/beto/warehouse');
const ins = require('../modules/beto/insights');
const agenda = require('../modules/beto/agenda');
const chat = require('../modules/beto/chat');
const lookupOf = require('../modules/beto/lookup');
const orderflow = require('../modules/beto/orderflow');
const app = require('../index');
const ok = (m) => console.log('  ✔', m);
const T = new Date(2026, 11, 23, 9);
const compact = (n) => ins.addDays(T, n).replace(/-/g, '');
const roles = { viewer: true, buyer: true, decider: false, admin: false };

// Linha como o SQLQueries do cliente devolve: datas compactas
const row = (e, card, name, doc, due, item, price, q = 10, st = 'O') => ({ DocEntry: e, DocNum: 5000 + e, CardCode: card, CardName: name, DocDate: compact(doc), DocDueDate: compact(due),
  DocStatus: st, CANCELED: 'N', BPLId: 1, UpdateDate: compact(doc), LineNum: 0, ItemCode: item, Dscription: item === 'LUV' ? 'LUVA NITRÍLICA' : 'CABO DE AÇO', Quantity: q, OpenQty: st === 'O' ? q : 0,
  Price: price, LineTotal: price * q, ShipDate: compact(due), LineStatus: st, CFOPCode: '1102', Usage: 9, BaseType: -1, BaseEntry: null, AgrNo: null });

(async () => {
  let server;
  try {
    const repo = repoMod.forTenant('ativo');
    const setup = () => {
      repo.upsertOrders(wh.ordersFromSql(isoDates([
        row(1, 'F100', 'EMBRAMEC COMPONENTES LTDA', -60, -30, 'CAB', 100), row(2, 'F100', 'EMBRAMEC COMPONENTES LTDA', -50, -20, 'CAB', 100),
        row(3, 'F200', 'SEGURANÇA TOTAL EPI', -90, -70, 'LUV', 10, 100, 'C'), row(4, 'F300', 'CASA DO CABO', -5, 1, 'LUV', 13, 100),
        row(5, 'F300', 'CASA DO CABO', -600, -400, 'CAB', 90), row(6, 'F200', 'SEGURANÇA TOTAL EPI', -3, 0, 'CAB', 900) ]))); // 9x = outra unidade
      repo.upsertVendors([['F100', 'EMBRAMEC COMPONENTES LTDA'], ['F200', 'SEGURANÇA TOTAL EPI'], ['F300', 'CASA DO CABO']].map(([cardCode, cardName]) => ({ cardCode, cardName, active: true })));
      repo.upsertItems([['CAB', 'CABO DE AÇO'], ['LUV', 'LUVA NITRÍLICA']].map(([itemCode, itemName]) => ({ itemCode, itemName, purchase: true, active: true })));
      repo.replacePrLines([1, 2].map((n) => ({ docEntry: n, lineNum: 0, docNum: 700 + n, docDate: ins.addDays(T, -5), reqDate: ins.addDays(T, n === 1 ? -2 : 20), requester: 'Ana', bplId: 1, itemCode: 'LUV', itemName: 'LUVA NITRÍLICA', openQty: 5 })));
      repo.setSyncState('po', { ok: true, rows: 6 });
    };
    setup();

    // ---------- datas ----------
    assert.deepStrictEqual(isoDates([{ DocDate: '20261211', DocNum: '20261211', ReqDate: '2026-12-11T00:00:00Z', X: null }]), [{ DocDate: '2026-12-11', DocNum: '20261211', ReqDate: '2026-12-11T00:00:00Z', X: null }]);
    const say = (message, ctx = {}) => chat.answer({ repo, roles, today: T, rand: () => 0, userCode: 'ana' }, { message, ctx });
    const all = ['pedidos atrasados', 'minha fila de hoje', 'cobrar embramec', 'entregas previstas', 'solicitações em aberto', 'o que subiu de preço?', 'quem vende luva?', 'como está a embramec', 'quanto gastei em 2026'].map((m) => say(m));
    all.forEach((r) => assert.ok(!/NaN|undefined|null/.test(JSON.stringify([r.text, r.rows, r.copy || ''])), r.text));
    assert.match(all[8].text, /R\$/);
    ok('datas compactas do SAP viram ISO: sem "NaN dias" e o ano corrente entra nos filtros');

    // espelho antigo já gravado com datas compactas é corrigido na atualização
    const file = path.join(process.env.DATA_DIR, 'beto', 'velho.db');
    repoMod.forTenant('velho');
    repoMod.closeAll();
    const db = new DatabaseSync(file);
    db.exec("DROP TABLE agenda_state; DROP TABLE knowledge; PRAGMA user_version = 3; INSERT INTO wh_po (tenant_id, doc_entry, doc_date, due_date) VALUES ('velho', 1, '20261101', '20261211'), ('velho', 2, '2026-11-02', NULL)");
    db.close();
    repoMod.closeAll();
    assert.deepStrictEqual(repoMod.forTenant('velho').wh('SELECT doc_date, due_date FROM wh_po WHERE tenant_id = ? ORDER BY doc_entry').map((x) => [x.doc_date, x.due_date]), [['2026-11-01', '2026-12-11'], ['2026-11-02', null]]);
    ok('migração corrige o espelho já gravado, sem nova carga');
    const rp = repoMod.forTenant('ativo');
    const say2 = (message, ctx = {}) => chat.answer({ repo: rp, roles, today: T, rand: () => 0, userCode: 'ana' }, { message, ctx });

    // ---------- fila ----------
    const q = agenda.forUser(rp, 'ana', T);
    assert.strictEqual(q[0].key, 'late:F100');
    assert.ok(q.every((i) => i.title && i.why && (i.ask || i.route) && i.isNew));
    assert.ok(['price:', 'req:', 'due:', 'cons:', 'old:'].every((k) => q.some((i) => i.key.startsWith(k))), q.map((i) => i.key).join());
    assert.ok(q[q.length - 1].cleanup, 'pedido esquecido fica no fim');
    q.filter((i) => i.ask).forEach((i) => assert.ok(!['unknown', 'no-data'].includes(say2(i.ask).intent), i.ask));
    rp.snoozeAgenda('ana', 'late:F100', ins.addDays(T, 1));
    assert.ok(!agenda.forUser(rp, 'ana', T).some((i) => i.key === 'late:F100'));
    assert.ok(agenda.forUser(rp, 'bia', T).some((i) => i.key === 'late:F100'));
    assert.ok(agenda.forUser(rp, 'ana', new Date(2026, 11, 24, 9)).some((i) => i.key === 'late:F100'));
    rp.markAgendaSeen('ana', ['req:1'], ins.ymd(T));
    assert.strictEqual(agenda.forUser(rp, 'ana', T).find((i) => i.key === 'req:1').isNew, false);
    ok(`fila do dia: ${q.length} itens em ordem, cada um com motivo e próximo passo que funciona; adiar vale só para quem adiou e volta amanhã`);

    // ---------- cobrança, preço, quem vende ----------
    const cb = say2('cobrar embramec', { firstName: 'ana' });
    assert.strictEqual(cb.intent, 'chase');
    assert.ok(/5001/.test(cb.copy) && /5002/.test(cb.copy) && /Ana$/.test(cb.copy));
    assert.ok(say2('cobrar').rows[0].ask);
    const pr = ins.priceAlerts(rp, T);
    assert.deepStrictEqual(pr.map((x) => [x.item_code, Math.round(x.up * 100), x.impact]), [['LUV', 30, 300]]);
    const who = say2('quem vende luvas?');
    assert.deepStrictEqual(who.rows.map((r) => r.label).sort(), ['CASA DO CABO', 'SEGURANÇA TOTAL EPI']);
    assert.match(who.text, /menor último preço é da \*\*SEGURANÇA TOTAL EPI\*\*/);
    ok('cobrança pronta para copiar; alta de preço com impacto (ignora 9x, que é unidade diferente); quem vende o item');

    // ---------- fornecedor: maiúsculas, acento, parecido ----------
    const tried = [];
    const lk = lookupOf.create({ repo: rp, today: T, b1Vendors: async (t) => { tried.push(t); return t === 'NOVA FORN' ? [{ cardCode: 'F900', cardName: 'NOVA FORN SA' }] : []; }, b1Items: async () => [] });
    assert.strictEqual((await lk.vendors('seguranca'))[0].cardCode, 'F200');
    assert.strictEqual(tried.length, 0);
    assert.strictEqual((await lk.vendors('nova forn'))[0].cardCode, 'F900');
    const step = (message, state) => orderflow.handle({ message, state, lookup: lk, today: T, rand: () => 0 });
    let s = await step('criar pedido de compra');
    assert.ok(/2 solicitações em aberto/.test(s.text) && s.actions[0].route === 'compras.consolidation' && s.suggestions.some((x) => /^fornecedor F/.test(x)));
    s = await step('embraer', s.state);
    assert.ok(/EMBRAMEC/.test(s.text) && s.suggestions.includes('Buscar pelo item') && s.actions[0].route === 'parceiros.new', s.text);
    s = await step(s.suggestions[0], s.state);
    assert.strictEqual(s.state.vendor.cardCode, 'F100');
    ok('"embraer": acha sem depender de maiúsculas, sugere o parecido e oferece saída; início já mostra as solicitações em aberto');

    // ---------- pedido começando pelos itens ----------
    s = await step('criar pedido de compra');
    s = await step('20 luvas', s.state);
    assert.ok(/CASA DO CABO|SEGURANÇA/.test(s.text) && s.rows.length === 2, s.text);
    s = await step('fornecedor F200 - SEGURANÇA TOTAL EPI', s.state);
    assert.deepStrictEqual([s.state.step, s.state.lines[0].unitPrice, s.state.lines[0].suggested], ['review', 10, true]);
    s = await step('preço do item 1 é 15', s.state);
    assert.match(s.text, /Atenção ao preço/);
    assert.match(s.rows[0].sub, /50% acima/);
    s = await step('confirmar', s.state);
    assert.deepStrictEqual([s.handoff.cardCode, s.handoff.lines[0].quantity, s.handoff.lines[0].unitPrice], ['F200', 20, 15]);
    ok('pedido pelos itens: propõe quem já vendeu, preenche o último preço dele e avisa quando sai caro');

    // ---------- API ----------
    server = app.listen(0);
    const base = `http://127.0.0.1:${server.address().port}`;
    const call = async (method, p, body, cookie) => { const r = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', ...(cookie ? { Cookie: cookie } : {}) }, body: body && JSON.stringify(body) });
      return { status: r.status, json: await r.json().catch(() => null), cookie: (r.headers.get('set-cookie') || '').split(';')[0] }; };
    const login = async (u) => (await call('POST', '/api/login', { tenantId: 'demo', userName: u, password: '1234' })).cookie;
    const buyer = await login('comprador'), boss = await login('aprovador'), req = await login('requisitante');
    assert.deepStrictEqual((await call('GET', '/api/m/beto/nudge', null, buyer)).json, { count: 0, first: null }); // sem dados: calado
    await call('POST', '/api/m/beto/sync', {}, boss);
    const n1 = (await call('GET', '/api/m/beto/nudge', null, buyer)).json;
    assert.ok(n1.count >= 1 && n1.first.title);
    const brf = (await call('POST', '/api/m/beto/chat', { intent: 'briefing' }, buyer)).json;
    assert.ok(brf.queue && brf.rows.every((r) => r.key));
    assert.strictEqual((await call('GET', '/api/m/beto/nudge', null, buyer)).json.count, 0);
    assert.strictEqual((await call('POST', '/api/m/beto/agenda/snooze', { key: brf.rows[0].key }, buyer)).status, 200);
    assert.strictEqual((await call('POST', '/api/m/beto/agenda/snooze', { key: 'inventado' }, buyer)).status, 404);
    assert.strictEqual((await call('GET', '/api/m/beto/nudge', null, req)).status, 403);
    // pergunta no meio do pedido não perde o rascunho
    let c = (await call('POST', '/api/m/beto/chat', { message: 'criar pedido de compra' }, buyer)).json;
    const side = (await call('POST', '/api/m/beto/chat', { message: 'pedidos atrasados', ctx: { state: c.state } }, buyer)).json;
    assert.strictEqual(side.intent, 'late-orders');
    assert.deepStrictEqual(side.state, c.state);
    c = (await call('POST', '/api/m/beto/chat', { message: 'Continuar o pedido', ctx: { state: side.state } }, buyer)).json;
    assert.strictEqual(c.intent, 'po-flow');
    assert.match(c.text, /Voltando ao pedido/);
    ok('API: aviso some depois de visto, adiar validado, permissões, e pergunta no meio do pedido preserva o rascunho');

    ['agenda.js', 'insights.js', 'match.js', 'lookup.js', 'orderflow.js'].forEach((f) => {
      const src = fs.readFileSync(path.join(__dirname, '..', 'modules', 'beto', f), 'utf8');
      assert.ok(!/slClient|createDocument|fetch\(|require\('https?'\)|INSERT INTO|UPDATE wh_|DELETE FROM/.test(src), `${f} só lê`);
    });
    ok('módulos novos: sem escrita no SAP e sem rede própria');
    console.log('\nBETO ativo: OK');
  } catch (e) { console.error('FALHOU:', e); process.exitCode = 1; } finally { if (server) server.close(); repoMod.closeAll(); }
})();
