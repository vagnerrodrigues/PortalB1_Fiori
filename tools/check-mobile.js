'use strict';
/**
 * Verificação de responsividade: abre o portal em tamanhos de celular/tablet, passa por todas as telas
 * (e pelo painel do Beto) e acusa qualquer elemento que ultrapasse a largura da tela (corte/rolagem lateral).
 *
 *   node tools/check-mobile.js [urlBase] [pastaPrints]
 *   urlBase padrão http://localhost:3099 (servidor com MOCK=1). Requer o pacote "playwright" com um Chrome.
 *   Variáveis: PW_MODULE (caminho do playwright), PW_CHROME (executável do Chrome), UI5_LOCAL (servir o
 *   UI5 de outro endereço, ex.: http://localhost:8089 quando ui5.sap.com não estiver acessível).
 * Sai com código 1 se encontrar estouro de largura ou erro de console.
 */
const { chromium } = require(process.env.PW_MODULE || 'playwright');
const fs = require('fs');

const B = process.argv[2] || 'http://localhost:3099';
const OUT = process.argv[3] || '';
const H = { 'X-Requested-With': 'XMLHttpRequest' };
const DEVICES = [
  { name: 'iphone', viewport: { width: 390, height: 844 }, ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' },
  { name: 'android-pequeno', viewport: { width: 360, height: 740 }, ua: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36' },
  { name: 'tablet', viewport: { width: 820, height: 1180 }, ua: 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' }
];
const ROUTES = process.env.ROUTES ? process.env.ROUTES.split(',') : ['', 'compras/nova', 'compras/minhas', 'compras/aprovacoes', 'compras/consolidacao', 'compras/cotacoes', 'compras/cotacoes/nova',
  'compras/cotacoes/{rfq}', 'compras/ofertas', 'compras/pedidos', 'compras/pedidos/novo', 'compras/pedido/doc/{po}', 'compras/indicadores',
  'compras/contratos', 'compras/contratos/novo', 'compras/contratos/11', 'compras/recebimentos', 'compras/receber/{po}', 'despesas/nova',
  'despesas/minhas', 'parceiros', 'parceiros/novo', 'parceiros/pn/F0001', 'relatorios', 'relatorios/solicitacoes-abertas', 'beto', 'moedas',
  'assistente-ia', 'configuracoes'];
const ONLY = (process.env.DEVICES || '').split(',').filter(Boolean);

// Estresse: simula dados reais longos (razão social enorme, valores na casa dos milhões) nos textos já renderizados
function stressTexts() {
  const LONG = 'TRANSPORTE TERCEIRIZADO DE CLIENTES COMERCIO ELETRONICO LTDA';
  document.querySelectorAll('.sapMText, .sapMTitleText, .sapMLabelTextWrapper bdi, .sapMObjectNumberText, .sapMObjStatusText, .sapMLnk, .pbBub b, .pbRowLbl, .pbRowVal, .pbChip, .sapMSltLabel, .sapMListTblCell .sapMText, .pb-kpi-value, .pb-stat-value').forEach((el) => {
    if (el.children.length || el.closest('.pbPulse, .sapMBtn, .sapMITBHead, .pbDpCrumbs')) return;
    const t = (el.textContent || '').trim();
    if (t.length < 3) return;
    el.textContent = /\d/.test(t) && /R\$|,\d\d$|\d\.\d{3}/.test(t) ? 'R$ 177.145.204.555,22' : t + ' ' + LONG;
  });
}

const CHAT = ['Resumo de hoje', 'Quero criar uma solicitação de compra', 'Quem é meu principal fornecedor?', 'Metalúrgica Paulista'];

// Elementos visíveis cuja borda direita passa da tela (ignora o que está dentro de algo com rolagem horizontal própria)
function overflowProbe() {
  const W = document.documentElement.clientWidth;
  const out = [];
  const scrollsX = (el) => { for (let p = el.parentElement; p; p = p.parentElement) { const s = getComputedStyle(p); if (/(auto|scroll)/.test(s.overflowX) && p.scrollWidth > p.clientWidth + 1) return true; if (s.position === 'fixed') break; } return false; };
  const clipped = (el) => { for (let p = el.parentElement; p; p = p.parentElement) { const s = getComputedStyle(p); if (s.overflowX === 'hidden' || s.overflow === 'hidden') { const r = p.getBoundingClientRect(); if (r.right <= W + 1) return true; } } return false; };
  document.querySelectorAll('body *').forEach((el) => {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height || r.right <= W + 1 || r.left >= W) return;
    const s = getComputedStyle(el);
    if (s.visibility === 'hidden' || s.display === 'none' || +s.opacity === 0) return;
    if (el.closest('[aria-hidden="true"], .sapUiInvisibleText, .pbPulseWave')) return;
    if (scrollsX(el) || clipped(el)) return;
    if ([...el.children].some((c) => c.getBoundingClientRect().right > W + 1)) return; // reporta o mais interno
    out.push({ el: el.tagName.toLowerCase() + (el.id ? '#' + el.id.replace(/^__\w+\d+--/, '') : '') + '.' + String(el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className).trim().split(/\s+/).slice(0, 3).join('.'), right: Math.round(r.right), text: (el.textContent || '').trim().slice(0, 40) });
  });
  // campos com fonte < 16px: no iPhone, tocar neles amplia a página e ela fica "cortada"
  const zoom = [...document.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=hidden]), textarea, select')]
    .filter((el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); const fs = parseFloat(cs.fontSize); return r.width > 2 && r.height > 2 && +cs.opacity > 0 && fs > 0 && fs < 16 && !el.readOnly; })
    .map((el) => ({ el: 'campo ' + (el.placeholder || el.getAttribute('aria-label') || el.id || el.tagName).slice(0, 40), right: Math.round(parseFloat(getComputedStyle(el).fontSize)), text: 'fonte < 16px (zoom do iPhone)' }));
  // coluna de tabela espremida: texto quebrando quase letra por letra (linhas altíssimas)
  const squeezed = [...document.querySelectorAll('td.sapMListTblCell, th.sapMListTblCell')]
    .filter((c) => { const r = c.getBoundingClientRect(); return r.width > 0 && r.width < 56 && (c.innerText || '').trim().length > 3; })
    .slice(0, 3).map((c) => ({ el: 'coluna espremida', right: Math.round(c.getBoundingClientRect().width), text: (c.innerText || '').trim().slice(0, 30) }));
  return { W, docW: document.documentElement.scrollWidth, items: out.slice(0, 8).concat(zoom.slice(0, 4), squeezed) };
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.PW_CHROME || undefined, args: ['--no-sandbox'] });
  let problems = 0;
  for (const d of DEVICES.filter((x) => !ONLY.length || ONLY.includes(x.name))) {
    const ctx = await browser.newContext({ viewport: d.viewport, userAgent: d.ua, isMobile: true, hasTouch: true, deviceScaleFactor: 2, locale: 'pt-BR' });
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', (e) => errs.push('PAGEERR ' + e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/401|favicon|unload|Popup\.Dock|passive event/.test(m.text())) errs.push(m.text().slice(0, 160)); });
    if (process.env.UI5_LOCAL) {
      await page.route(/https:\/\/ui5\.sap\.com\/[\d.]+\/(.*)/, async (route) => {
        const r = await fetch(route.request().url().replace(/https:\/\/ui5\.sap\.com\/[\d.]+\//, process.env.UI5_LOCAL + '/'));
        route.fulfill({ status: r.status, body: Buffer.from(await r.arrayBuffer()), headers: { 'content-type': r.headers.get('content-type') || 'application/javascript' } });
      });
    }
    await page.goto(B + '/#/login'); await page.waitForTimeout(5000);
    const report = async (name) => {
      if (process.env.STRESS !== '0') await page.evaluate(stressTexts);
      const o = await page.evaluate(overflowProbe);
      const bad = o.docW > o.W + 1 || o.items.length;
      if (OUT) await page.screenshot({ path: `${OUT}/${d.name}-${name.replace(/[^\w-]+/g, '_') || 'home'}.png` });
      if (bad) { problems++; console.log(`  ✘ [${d.name}] ${name || 'inicio'}: largura ${o.docW}/${o.W}`); o.items.forEach((x) => console.log(`      ${x.el} → ${x.right}px  "${x.text}"`)); }
      return !bad;
    };
    await report('login');
    await page.request.post(B + '/api/login', { data: { tenantId: 'demo', userName: 'aprovador', password: '1234' }, headers: H });
    // dados para as telas de detalhe
    const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
    const src = await (await page.request.get(B + '/api/m/compras/rfq/sources', { headers: H })).json();
    const rfq = await (await page.request.post(B + '/api/m/compras/rfq', { headers: H, data: { title: 'Cotação de teste com um título bem comprido para ver a quebra', deadline: day(5), lines: src.slice(0, 3), suppliers: [{ cardCode: 'F0001' }, { cardCode: 'F0004' }, { cardCode: 'F0002' }] } })).json();
    const pos = await (await page.request.get(B + '/api/m/compras/orders?status=open', { headers: H })).json();
    const po = (pos.find((x) => x.source === 'doc') || pos[0]).entry;
    await page.request.post(B + '/api/m/beto/sync', { headers: H, data: {} }).catch(() => {}); // Beto responde com dados (cards)
    let ok = 0;
    for (const r of ROUTES) {
      const hash = r.replace('{rfq}', rfq.id).replace('{po}', po);
      await page.goto(`${B}/?m=${Date.now()}#/${hash}`); await page.waitForTimeout(3000);
      if (await report(r)) ok++;
    }
    // painel do Beto com respostas reais (cards, botões, sugestões)
    if (await page.locator('.pbFab').count()) {
      await page.goto(`${B}/?m=${Date.now()}#/`); await page.waitForTimeout(3000);
      await page.click('.pbFab'); await page.waitForTimeout(800);
      for (const q of CHAT) { await page.fill('.pbChatField input', q); await page.keyboard.press('Enter'); await page.waitForTimeout(1500); }
      if (await report('beto-chat')) ok++;
    }
    console.log(`[${d.name} ${d.viewport.width}px] ${ok}/${ROUTES.length + 1} telas sem corte` + (errs.length ? ` · console: ${errs.length} erro(s): ${[...new Set(errs)].slice(0, 3).join(' | ')}` : ''));
    if (errs.length) problems++;
    await ctx.close();
  }
  await browser.close();
  console.log(problems ? `\nRESPONSIVO: ${problems} problema(s)` : '\nRESPONSIVO: OK');
  process.exit(problems ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
