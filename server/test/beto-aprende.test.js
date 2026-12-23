'use strict';
/** BETO aprende com crivo: nada é usado antes de aprovado; ensinado e observado; corrigir, remover, substituir; perfis e isolamento. */
process.env.MOCK = '1';
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.SETTINGS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pb1-settings-'));
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pb1-aprende-'));
process.env.PORTAL_SECRET = 'teste';
process.env.BETO_SCHEDULER = '0';
const assert = require('assert');
const app = require('../index');
const repoMod = require('../modules/beto/repo');
const L = require('../modules/beto/learning');
const ok = (m) => console.log('  ✔', m);

(async () => {
  const server = app.listen(0);
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const call = async (method, p, body, cookie) => { const r = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', ...(cookie ? { Cookie: cookie } : {}) }, body: body && JSON.stringify(body) });
      return { status: r.status, json: await r.json().catch(() => null), cookie: (r.headers.get('set-cookie') || '').split(';')[0] }; };
    const login = async (u) => (await call('POST', '/api/login', { tenantId: 'demo', userName: u, password: '1234' })).cookie;
    const buyer = await login('comprador'), boss = await login('aprovador'), req = await login('requisitante');
    await call('POST', '/api/m/beto/sync', {}, boss);
    const ask = async (message, state) => { const r = await call('POST', '/api/m/beto/chat', { message, ctx: { state } }, buyer); assert.strictEqual(r.status, 200, JSON.stringify(r.json)); return r.json; };
    const items = async (s) => (await call('GET', '/api/m/beto/learning', null, buyer)).json.items.filter((k) => !s || k.status === s);
    const review = (id, decision, c = buyer) => call('POST', `/api/m/beto/learning/${id}/review`, { decision }, c);

    // ---------- entender ----------
    const P = (m) => { const p = L.parse(m); return p && [p.op, p.term, p.target]; };
    assert.deepStrictEqual(P('aprenda que "embra" é a Embramec.'), ['alias', 'embra', 'Embramec']);
    assert.deepStrictEqual(P('quando eu disser casa, é a Papelaria Central'), ['alias', 'casa', 'Papelaria Central']);
    assert.strictEqual(P('Aprenda que luva é só com a F0002')[1], 'luva');
    assert.deepStrictEqual(P('regra: papel sempre com a Papelaria Central'), ['rule_prefer', 'papel', 'Papelaria Central']);
    assert.deepStrictEqual(P('aprenda que nunca comprar parafuso da F0003'), ['rule_avoid', 'parafuso', 'F0003']);
    ['pedidos atrasados', 'qual é o meu principal fornecedor?', 'quanto gastei em 2026', 'quem vende luva?', '10 canetas', 'como está a Metalúrgica?', 'criar pedido de compra', 'não entendi'].forEach((m) => assert.strictEqual(P(m), null, m));
    ok('entende apelido e regra; pergunta comum não vira ensinamento');

    // ---------- crivo ----------
    const t = await ask('aprenda que ferragista é a Metalúrgica Paulista');
    assert.match(t.text, /para revisão/);
    assert.strictEqual(t.actions[0].tab, 'learn');
    assert.strictEqual((await ask('como está a ferragista?')).intent, 'unknown', 'proposto não é usado');
    const p1 = (await items('PROPOSTO'))[0];
    assert.deepStrictEqual([p1.kind, p1.code, p1.origin], ['vendor_alias', 'F0001', 'ensinado']);
    assert.strictEqual((await call('GET', '/api/m/beto/learning', null, req)).status, 403);
    assert.strictEqual((await review(p1.id, 'QUALQUER')).status, 400);
    assert.strictEqual((await review(p1.id, 'APROVAR')).json.status, 'ATIVO');
    assert.strictEqual((await review(p1.id, 'RECUSAR')).status, 409);
    const v = await ask('como está a ferragista?');
    assert.strictEqual(v.intent, 'vendor-detail');
    assert.match(v.text, /Metalúrgica/);
    let c = await ask('criar pedido de compra');
    c = await ask('ferragista', c.state);
    assert.strictEqual(c.state.vendor.cardCode, 'F0001');
    assert.match(c.text, /Entendi "ferragista"/);
    assert.ok((await items('ATIVO'))[0].uses >= 2);
    assert.match((await ask('aprenda que ferragista é a F0001')).text, /já sei/);
    ok('ensinado fica parado até aprovarem; depois vale na conversa e no pedido, dizendo como entendeu');

    // ---------- observado ----------
    const once = async () => { let s = await ask('criar pedido de compra'); s = await ask('papelarya', s.state); const chip = s.suggestions.find((x) => /F0004/.test(x)); s = await ask(chip, s.state); assert.strictEqual(s.state.vendor.cardCode, 'F0004'); assert.ok(!('observed' in s)); };
    await once();
    assert.strictEqual((await items()).find((k) => k.term === 'papelarya').status, 'OBSERVANDO');
    await once();
    const ob = (await items()).find((k) => k.term === 'papelarya');
    assert.deepStrictEqual([ob.status, ob.seen, ob.origin], ['PROPOSTO', 2, 'observado']);
    const q = (await call('POST', '/api/m/beto/chat', { intent: 'briefing' }, buyer)).json;
    assert.ok(q.rows.some((r) => /Revisar 1 aprendizado/.test(r.label) && r.tab === 'learn'), JSON.stringify(q.rows.map((r) => r.label)));
    await review(ob.id, 'RECUSAR');
    await once(); await once();
    assert.deepStrictEqual((await items()).filter((k) => k.term === 'papelarya').map((k) => k.status), ['RECUSADO']);
    ok('escolha repetida vira proposta na 2ª vez e entra na fila; recusado não volta por observação');

    // ---------- regras da casa ----------
    await ask('aprenda que luva é só com a EPI Brasil');
    const r1 = (await items('PROPOSTO')).find((k) => k.kind === 'rule_only');
    assert.ok(r1.items >= 1);
    c = await ask('criar pedido de compra'); c = await ask('30 luvas', c.state);
    assert.ok(!/regra da casa/.test(c.text));
    await review(r1.id, 'APROVAR');
    c = await ask('criar pedido de compra'); c = await ask('30 luvas', c.state);
    assert.match(c.text, /regra da casa.*EPI Brasil/);
    assert.match(c.suggestions[0], /F0002/);
    c = await ask('fornecedor F0001 - Metalúrgica Paulista Ltda', c.state);
    assert.match(c.text, /Foge da regra da casa/);
    await ask('aprenda que luva é só com a F0004');
    await review((await items('PROPOSTO')).find((k) => k.code === 'F0004').id, 'APROVAR');
    assert.deepStrictEqual((await items('ATIVO')).filter((k) => /^rule/.test(k.kind)).map((k) => k.code), ['F0004']);
    ok('regra da casa: guia a sugestão, avisa quando o pedido foge e a nova substitui a antiga');

    // ---------- corrigir e parar de usar ----------
    const put = (id, b, ck = buyer) => call('PUT', `/api/m/beto/learning/${id}`, b, ck);
    assert.strictEqual((await put(p1.id, { term: 'ferragista', code: 'NAOEXISTE' })).status, 400);
    assert.strictEqual((await put(p1.id, { term: 'pedido', code: 'F0001' })).status, 400);
    assert.strictEqual((await put(p1.id, { term: 'ferragista', code: 'f0003' })).json.status, 'PROPOSTO');
    assert.strictEqual((await ask('como está a ferragista?')).intent, 'unknown');
    await review(p1.id, 'APROVAR');
    assert.match((await ask('como está a ferragista?')).text, /TechStore/);
    assert.strictEqual((await review(p1.id, 'REMOVER')).json.status, 'REMOVIDO');
    assert.strictEqual((await ask('como está a ferragista?')).intent, 'unknown');
    ok('corrigir devolve para revisão; parar de usar tem efeito na hora');

    // ---------- limites ----------
    assert.match((await ask('aprenda que pedido é a F0001')).text, /curto ou comum/);
    assert.match((await ask('aprenda que xis é a Inexistente SA')).text, /Não achei/);
    assert.match((await ask('aprenda que zebra é só com a F0001')).text, /nunca seria usada/);
    assert.strictEqual((await ask('o que você aprendeu?')).intent, 'learned');
    c = await ask('criar pedido de compra');
    const mid = await ask('aprenda que chapa é só com a F0001', c.state);
    assert.deepStrictEqual(mid.state, c.state);
    const repo = repoMod.forTenant('demo');
    assert.strictEqual(L.observe(repo, { kind: 'vendor_alias', term: 'forjado', code: 'X999' }, 'x'), null);
    assert.strictEqual(repoMod.forTenant('outra').knowledge().length, 0);
    const acts = new Set(repo.listAudit({ limit: 500 }).map((e) => e.action));
    ['LEARN_OBSERVED', 'LEARN_PROPOSED', 'LEARN_APPROVED', 'LEARN_REJECTED', 'LEARN_EDITED', 'LEARN_REMOVED', 'LEARN_REPLACED'].forEach((a) => assert.ok(acts.has(a), a));
    assert.ok(repo.verifyAudit().ok);
    assert.ok(!/fetch\(|require\('https?'\)|slClient/.test(fs.readFileSync(path.join(__dirname, '..', 'modules', 'beto', 'learning.js'), 'utf8')));
    ok('recusa termo comum, alvo inexistente e regra inútil; rascunho preservado; base por empresa; tudo auditado; sem rede');
    console.log('\nBETO aprende: OK');
  } catch (e) { console.error('FALHOU:', e); process.exitCode = 1; } finally { server.close(); repoMod.closeAll(); }
})();
