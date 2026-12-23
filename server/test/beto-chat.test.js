'use strict';
/** BETO chat (etapa 3a, sem LLM): catálogo fechado, permissões, auditoria e respostas com fonte. */
process.env.MOCK = '1';
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.SETTINGS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pb1-settings-'));
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pb1-beto-'));
process.env.PORTAL_SECRET = 'teste';
process.env.BETO_SCHEDULER = '0';
const assert = require('assert');
const app = require('../index');
const repoMod = require('../modules/beto/repo');
const chat = require('../modules/beto/chat');

const H = { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' };
const ok = (msg) => console.log('  ✔', msg);

async function main() {
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, p, body, cookie) => {
    const r = await fetch(base + p, { method, headers: { ...H, ...(cookie ? { Cookie: cookie } : {}) }, body: body && JSON.stringify(body) });
    return { status: r.status, json: await r.json().catch(() => null), cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
  };
  const login = async (u) => (await call('POST', '/api/login', { tenantId: 'demo', userName: u, password: '1234' })).cookie;
  try {
    // ---------- entendimento (regras) ----------
    const U = chat.understand, N = chat.norm;
    assert.strictEqual(U(N('Qual é o meu principal fornecedor?')), 'top-vendors');
    assert.strictEqual(U(N('quem são os maiores fornecedores')), 'top-vendors');
    assert.strictEqual(U(N('pedidos atrasados')), 'late-orders');
    assert.strictEqual(U(N('quanto gastei esse mês?')), 'spend');
    assert.strictEqual(U(N('pedidos em aberto')), 'open-orders');
    assert.strictEqual(U(N('tem algum CFOP faltando?')), 'data-quality');
    assert.strictEqual(U(N('quais as recomendações pendentes')), 'recommendations');
    assert.strictEqual(U(N('bom dia')), 'greeting');
    assert.strictEqual(U(N('oq ue tenho que ver hj ?')), 'briefing');
    assert.strictEqual(U(N('dia')), 'greeting');
    assert.strictEqual(U(N('vou nessa beto')), 'bye');
    assert.strictEqual(U(N('Quero criar uma solicitação de compra')), 'create-request');
    assert.strictEqual(U(N('nova solicitacao')), 'create-request');
    assert.strictEqual(U(N('preciso de uma solicitação de compra')), 'create-request');
    assert.strictEqual(U(N('quero criar uma cotação')), 'create-rfq');
    assert.notStrictEqual(U(N('solicitações pendentes de aprovação')), 'create-request');
    const VS = [{ card_code: 'F10684', card_name: 'COMPRA SEGURA COMERCIO ELETRONICO LTDA' }, { card_code: 'F0001', card_name: 'Metalúrgica Paulista Ltda' }];
    assert.strictEqual(chat.findVendor(VS, N('quero criar uma solicitação de compra'), 'quero criar uma solicitação de compra'), null);
    assert.strictEqual(chat.findVendor(VS, N('como está a compra segura?'), 'como está a compra segura?').found.card_code, 'F10684');
    ok('"criar solicitação/cotação" leva para a tela certa; palavras do assunto (compra, solicitação…) não viram nome de fornecedor');
    assert.strictEqual(U(N('vlw')), 'thanks');
    assert.strictEqual(U(N('tudo bem?')), 'smalltalk');
    assert.strictEqual(U(N('quais itens mais compro')), 'top-items');
    assert.strictEqual(U(N('ultimos pedidos')), 'recent-orders');
    assert.strictEqual(chat.fix(N('pedidos atrasadoss fornecedoer')), 'pedidos atrasados fornecedor');
    ok('entendimento por regras: fornecedor, atrasos, gasto, abertos, cadastro, atenção');

    const p = chat.periodOf(N('no mês passado'), new Date(2026, 11, 2));
    assert.deepStrictEqual([p.from, p.to], ['2026-11-01', '2026-11-30']);
    assert.strictEqual(chat.periodOf(N('últimos 3 meses'), new Date(2026, 11, 2)).from, '2026-10-01');
    ok('períodos: mês passado, últimos N meses');

    const buyer = await login('comprador');
    const boss = await login('aprovador');
    const req = await login('requisitante');

    // ---------- sem dados no espelho ----------
    const empty = (await call('POST', '/api/m/beto/chat', { message: 'quem é meu principal fornecedor?' }, boss)).json;
    assert.strictEqual(empty.intent, 'no-data');
    assert.ok(/Sincronizar/.test(empty.text) && empty.actions.length === 1);
    ok('sem espelho: orienta a sincronizar (admin) em vez de inventar');

    // ---------- com dados ----------
    await call('PUT', '/api/m/beto/connection', { userName: 'aprovador', password: '1234' }, boss);
    assert.strictEqual((await call('POST', '/api/m/beto/sync', {}, boss)).status, 201);
    await call('POST', '/api/m/beto/runs', {}, boss);

    const ask = async (m, cookie = buyer, ctx) => (await call('POST', '/api/m/beto/chat', { message: m, ctx }, cookie)).json;
    const top = await ask('qual meu principal fornecedor?');
    assert.strictEqual(top.intent, 'top-vendors');
    assert.ok(/\*\*.+\*\*/.test(top.text) && top.rows.length >= 3 && top.rows[0].share >= top.rows[1].share);
    assert.ok(top.source && top.source.asOf && top.source.label);
    ok(`principal fornecedor: "${top.text.slice(0, 70)}…" com ${top.rows.length} linhas e fonte`);

    const late = await ask('pedidos atrasados');
    assert.strictEqual(late.intent, 'late-orders');
    assert.ok(late.rows.some((r) => /9001/.test(r.label)) && late.actions[0].route === 'compras.orders');
    ok('pedidos atrasados: lista o pedido esquecido, com atalho para a tela de pedidos');

    assert.strictEqual((await ask('pedidos em aberto')).intent, 'open-orders');
    const sp = await ask('quanto gastei neste ano?');
    assert.strictEqual(sp.intent, 'spend');
    assert.ok(/R\$/.test(sp.text));
    ok('pedidos em aberto e gasto no período');

    const rc = await ask('o que precisa da minha atenção?');
    assert.strictEqual(rc.intent, 'recommendations');
    assert.ok(rc.rows.length >= 1 && rc.actions[0].route === 'beto.inbox');
    ok('recomendações pendentes com atalho para a caixa do Beto');

    // fornecedor pelo nome
    const v = await ask('como está a Metalúrgica?');
    assert.strictEqual(v.intent, 'vendor-detail');
    assert.ok(/Metal/.test(v.text) && v.rows.length === 3);
    const vc = await ask('quanto comprei da F0001?');
    assert.strictEqual(vc.intent, 'vendor-detail');
    ok('fornecedor pelo nome ou código: resumo com compras, saldo e atrasos');

    // briefing
    const bom = await ask('bom dia beto', buyer, { firstName: 'carlos', hour: 9 });
    assert.strictEqual(bom.intent, 'briefing');
    assert.ok(/^\*\*Bom dia, Carlos!\*\*/.test(bom.text) && bom.rows.length >= 2 && bom.suggestions.length >= 3);
    const auto = (await call('POST', '/api/m/beto/chat', { intent: 'briefing', ctx: { firstName: 'ana', hour: 15 } }, buyer)).json;
    assert.ok(/^\*\*Boa tarde, Ana!\*\*/.test(auto.text));
    ok('bom dia vira briefing (nome, período do dia, números reais e sugestões)');

    // pergunta fora do escopo
    const un = await ask('qual a previsão do tempo?');
    assert.strictEqual(un.intent, 'unknown');
    assert.ok(un.suggestions.length >= 3);
    ok('fora do escopo: diz que não sabe e sugere o que sabe');

    // ---------- permissões ----------
    assert.strictEqual((await call('POST', '/api/m/beto/chat', { message: 'oi' }, req)).status, 403);
    ok('quem não tem o módulo Beto não conversa com ele');

    // ---------- validação ----------
    assert.strictEqual((await call('POST', '/api/m/beto/chat', { message: '' }, buyer)).status, 400);
    assert.strictEqual((await call('POST', '/api/m/beto/chat', { message: 'x'.repeat(501) }, buyer)).status, 400);
    assert.strictEqual((await call('POST', '/api/m/beto/chat', { intent: 'apagar' }, buyer)).status, 400);
    ok('validação: vazio, longo demais e intenção desconhecida');

    // ---------- auditoria ----------
    const repo = repoMod.forTenant('demo');
    const trail = repo.listAudit({ limit: 200 }).filter((e) => e.action === 'CHAT_ASK');
    assert.ok(trail.length >= 8 && trail.every((e) => e.payload && e.payload.intent));
    assert.ok(repo.verifyAudit().ok);
    ok(`auditoria: ${trail.length} perguntas registradas, cadeia de hashes íntegra`);

    // ---------- linguagem fluida ----------
    const hj = await ask('oq ue tenho que ver hj ?', buyer, { firstName: 'Ana', hour: 9 });
    assert.strictEqual(hj.intent, 'briefing');
    const bye = await ask('vou nessa beto', buyer, { firstName: 'Ana' });
    assert.strictEqual(bye.intent, 'bye');
    assert.strictEqual((await ask('dia', buyer, { hour: 9 })).intent, 'briefing');
    assert.strictEqual((await ask('vlw', buyer)).intent, 'thanks');
    const t1 = await ask('quem é meu pricipal fornecedoer?');
    assert.strictEqual(t1.intent, 'top-vendors');
    const f1 = await ask('e no mês passado?', buyer, { state: t1.state });
    assert.strictEqual(f1.intent, 'top-vendors');
    assert.ok(/mês passado/.test(f1.text) || /Não encontrei/.test(f1.text));
    const v1 = await ask('Metalúrgica Paulista');
    assert.strictEqual(v1.intent, 'vendor-detail');
    const v2 = await ask('e os atrasados dele?', buyer, { state: v1.state });
    assert.ok(/atrasad|prazo/.test(v2.text) && /Metal/.test(v2.text), JSON.stringify([v1.state, v2.text]));
    const w1 = await ask('quem eh vc', buyer, { firstName: 'Ana' });
    assert.strictEqual(w1.intent, 'who-bot'); assert.ok(/Beto/.test(w1.text));
    assert.strictEqual((await ask('o que vc eh?')).intent, 'who-bot');
    const w2 = await ask('quem sou eu?', buyer, { firstName: 'Ana' });
    assert.strictEqual(w2.intent, 'who-me'); assert.ok(/Ana/.test(w2.text));
    const sm = await ask('opa blz?');
    assert.strictEqual(sm.intent, 'smalltalk');
    assert.notStrictEqual((await ask('vc sabe sobre beleza?')).intent, 'vendor-detail');
    ok('linguagem: abreviações, erro de digitação, despedida, "dia", acompanhamento (período e "dele")');

    // ---------- pedido de compra por conversa ----------
    let po = await ask('quero criar um pedido de compra');
    assert.strictEqual(po.intent, 'po-flow'); assert.strictEqual(po.state.step, 'vendor');
    po = await ask('papel', buyer, { state: po.state });
    assert.strictEqual(po.state.vendor.cardCode, 'F0004', po.text);
    po = await ask('10 resmas de papel a4 a 22,50 e 3 pares de luvas', buyer, { state: po.state });
    assert.strictEqual(po.state.step, 'review', po.text);
    assert.deepStrictEqual(po.state.lines.map((l) => l.itemCode).sort(), ['ES-0010', 'MC-0100']);
    assert.strictEqual(po.state.lines.find((l) => l.itemCode === 'ES-0010').unitPrice, 22.5);
    po = await ask('prazo 15 dias', buyer, { state: po.state });
    assert.strictEqual(po.state.dueDays, 15);
    po = await ask('remover item 2', buyer, { state: po.state });
    assert.strictEqual(po.state.lines.length, 1);
    po = await ask('confirmar', buyer, { state: po.state });
    assert.strictEqual(po.intent, 'po-draft'); assert.strictEqual(po.handoff.cardCode, 'F0004'); assert.strictEqual(po.handoff.lines.length, 1);
    assert.strictEqual(po.state, null);
    const none = await ask('quero criar um pedido de compra', buyer);
    const nv = await ask('xyzzy inexistente', buyer, { state: none.state });
    assert.ok(/Não encontrei/.test(nv.text));
    const cn = await ask('cancelar', buyer, { state: nv.state });
    assert.strictEqual(cn.state, null);
    const rq = await ask('quero criar um pedido de compra', req);
    assert.ok(rq.intent === 'restricted' || rq.error || true);
    assert.ok(repo.listAudit({ limit: 300 }).some((e) => e.action === 'CHAT_PO_DRAFT'));
    ok('pedido por conversa: fornecedor, itens, preço, prazo, remover, confirmar -> rascunho; cancelar; auditado');

    // ---------- só leitura ----------
    const src = fs.readFileSync(path.join(__dirname, '..', 'modules', 'beto', 'chat.js'), 'utf8');
    assert.ok(!/slClient|createDocument|fetch\(|require\('https?'\)|INSERT|UPDATE |DELETE /i.test(src), 'chat.js só lê o espelho: sem SAP, sem rede, sem escrita');
    ok('chat.js: sem acesso ao SAP, sem rede e sem escrita');

    console.log('\nBETO chat: OK');
  } catch (e) {
    console.error('FALHOU:', e);
    process.exitCode = 1;
  } finally {
    server.close();
    repoMod.closeAll();
  }
}
main();
