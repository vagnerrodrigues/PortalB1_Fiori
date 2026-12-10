'use strict';
/** Idiomas do portal (pt, en, es): idioma do cadastro do usuário no SAP, tradução da API e textos da interface. Rodar: npm test */
process.env.MOCK = '1';
process.env.SETTINGS_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'pb1-i18n-'));
process.env.PORTAL_SECRET = 'teste';
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const i18n = require('../core/i18n');
const DICT = require('../i18n/messages');
const app = require('../index');

const H = { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' };
const ok = (msg) => console.log('  ✔', msg);
const ph = (s) => (String(s).match(/\{\d\}/g) || []).sort().join(',');

function readBundle(file) {
  const out = new Map();
  fs.readFileSync(path.join(__dirname, '..', '..', 'webapp', 'i18n', file), 'utf8').split('\n').forEach((ln) => {
    if (!ln.trim() || ln.trim().startsWith('#')) return;
    const i = ln.indexOf('=');
    out.set(ln.slice(0, i).trim(), ln.slice(i + 1).replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16))));
  });
  return out;
}

async function main() {
  // ---------- Idioma do SAP (OUSR.Language / BoSuppLangs) ----------
  assert.strictEqual(i18n.fromSap('ln_Portuguese_Br'), 'pt');
  assert.strictEqual(i18n.fromSap('ln_English'), 'en');
  assert.strictEqual(i18n.fromSap('ln_English_Gb'), 'en');
  assert.strictEqual(i18n.fromSap('ln_Spanish_La'), 'es');
  assert.strictEqual(i18n.fromSap(29), 'pt');
  assert.strictEqual(i18n.fromSap('23'), 'es');
  assert.strictEqual(i18n.fromSap('ln_German'), null);
  assert.strictEqual(i18n.fromSap(null), null);
  ok('idioma do cadastro do SAP → pt / en / es (outros idiomas caem no padrão)');

  // ---------- Arquivos de texto da interface ----------
  const pt = readBundle('i18n.properties');
  for (const f of ['i18n_pt.properties', 'i18n_en.properties', 'i18n_es.properties']) {
    const b = readBundle(f);
    const missing = [...pt.keys()].filter((k) => !b.has(k));
    const extra = [...b.keys()].filter((k) => !pt.has(k));
    assert.deepStrictEqual(missing, [], `${f}: chaves faltando ${missing.join(', ')}`);
    assert.deepStrictEqual(extra, [], `${f}: chaves sobrando ${extra.join(', ')}`);
    const badPh = [...pt.keys()].filter((k) => ph(pt.get(k)) !== ph(b.get(k)));
    assert.deepStrictEqual(badPh, [], `${f}: placeholders diferentes em ${badPh.join(', ')}`);
  }
  ok(`interface: ${pt.size} textos em pt, en e es, com as mesmas chaves e placeholders`);

  // ---------- Dicionário do servidor ----------
  for (const [k, v] of Object.entries(DICT)) {
    assert.ok(v.en && v.es, `servidor: tradução faltando para "${k}"`);
    assert.strictEqual(ph(v.en), ph(k), `servidor (en): placeholders de "${k}"`);
    assert.strictEqual(ph(v.es), ph(k), `servidor (es): placeholders de "${k}"`);
  }
  assert.strictEqual(i18n.t('Linha 3: preço inválido; Inclua ao menos um item', 'en'), 'Line 3: invalid price; Add at least one item');
  assert.strictEqual(i18n.t('2 indicadores pedem atenção.', 'es'), '2 indicadores requieren atención.');
  assert.strictEqual(i18n.t('Gastando mais que no mesmo período de 2025 (+12,3%). Confira se é volume, preço ou concentração.', 'en'),
    'Spending more than in the same period of 2025 (+12,3%). Check whether it is volume, price or concentration.');
  assert.strictEqual(i18n.t('Texto livre do usuário', 'en'), 'Texto livre do usuário');
  ok(`servidor: ${Object.keys(DICT).length} mensagens com en/es; modelos com partes variáveis e listas de erros`);

  // ---------- Ponta a ponta (modo demonstração) ----------
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, p, body, cookie, extra) => {
    const r = await fetch(base + p, { method, headers: { ...H, ...(extra || {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body && JSON.stringify(body) });
    const json = await r.json().catch(() => null);
    const cookies = r.headers.getSetCookie ? r.headers.getSetCookie() : [r.headers.get('set-cookie') || ''];
    return { status: r.status, json, cookies, cookie: (cookies[0] || '').split(';')[0], lang: r.headers.get('content-language') };
  };
  const login = (userName) => call('POST', '/api/login', { tenantId: 'demo', userName, password: '1234' });
  try {
    // Antes do login: idioma da interface (X-Portal-Lang) ou do navegador
    const badEn = await call('POST', '/api/login', { tenantId: 'demo', userName: 'buyer', password: 'x' }, null, { 'X-Portal-Lang': 'en' });
    assert.strictEqual(badEn.status, 401);
    assert.match(badEn.json.error, /^Login failed/);
    const badEs = await call('POST', '/api/login', { tenantId: 'demo', userName: 'x', password: 'x' }, null, { 'Accept-Language': 'es-AR,es;q=0.9' });
    assert.match(badEs.json.error, /^Error de inicio de sesión/);
    const badPt = await call('POST', '/api/login', { tenantId: 'demo', userName: 'x', password: 'x' });
    assert.match(badPt.json.error, /^Falha no login/);
    ok('antes do login: mensagens no idioma da interface/navegador (pt por padrão)');

    // Usuário com idioma inglês no SAP
    const en = await login('buyer');
    assert.strictEqual(en.status, 200);
    assert.strictEqual(en.json.user.language, 'en');
    assert.ok(en.cookies.some((c) => /^pb_lang=en;/.test(c)), 'cookie pb_lang=en');
    const meEn = await call('GET', '/api/me', null, en.cookie);
    assert.strictEqual(meEn.lang, 'en');
    const comprasEn = meEn.json.modules.find((m) => m.id === 'compras');
    assert.strictEqual(comprasEn.title, 'Purchasing');
    assert.ok(comprasEn.tiles.some((t) => t.title === 'Purchase orders'));
    const valEn = await call('POST', '/api/m/compras/orders', {}, en.cookie);
    assert.strictEqual(valEn.status, 400);
    assert.match(valEn.json.error, /Enter the supplier/);
    const kEn = await call('GET', '/api/m/compras/kpis', null, en.cookie);
    assert.ok(kEn.json.kpis.some((k) => k.title === 'Purchases this year'));
    ok('usuário em inglês no SAP: login grava pb_lang=en; menus, validações e indicadores em inglês');

    // Usuário com idioma espanhol no SAP
    const es = await login('compras');
    assert.strictEqual(es.json.user.language, 'es');
    const meEs = await call('GET', '/api/me', null, es.cookie);
    assert.strictEqual(meEs.json.modules.find((m) => m.id === 'compras').tiles.find((t) => t.id === 'new').title, 'Nueva solicitud');
    const rep = await call('GET', '/api/m/relatorios', null, es.cookie);
    if (rep.status === 200) assert.ok(JSON.stringify(rep.json).includes('Ventas por cliente'));
    ok('usuário em espanhol no SAP: menus e relatórios em espanhol');

    // Usuário em português: resposta intocada
    const ptU = await login('requisitante');
    assert.strictEqual(ptU.json.user.language, 'pt');
    const mePt = await call('GET', '/api/me', null, ptU.cookie);
    assert.strictEqual(mePt.json.modules.find((m) => m.id === 'compras').title, 'Compras');
    assert.ok(mePt.json.modules.find((m) => m.id === 'compras').tiles.some((t) => t.title === 'Nova solicitação'));
    ok('usuário em português: nada muda');
  } finally {
    server.close();
  }
  console.log('\nIdiomas: OK');
}

main().catch((e) => { console.error(e); process.exit(1); });
