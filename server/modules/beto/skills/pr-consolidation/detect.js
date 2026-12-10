'use strict';
/**
 * S12 — Consolidação de solicitações. Lê só o espelho (wh_pr_line + histórico wh_po/wh_po_line). Determinística.
 * Achado = mesmo item, mesma filial, em >= minRequests solicitações abertas diferentes.
 * Valor estimado = quantidade em aberto × último preço de compra do item (sem histórico: preço da solicitação).
 * Fator de volume = demanda atual ÷ quantidade média por pedido do item no período (argumento de negociação).
 * Ação: abrir a mesa de consolidação (o Beto não cria documentos).
 */
const money = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const qty = (v) => Number(v || 0).toLocaleString('pt-BR', { maximumFractionDigits: 3 });
const round2 = (n) => Math.round(n * 100) / 100;

function detect({ repo, params, today = new Date() }) {
  const minRequests = Math.max(2, Number(params.minRequests) || 2);
  const minValue = Number(params.minValue) || 0;
  const maxItems = Math.max(1, Number(params.maxItems) || 10);
  const since = new Date(today.getTime() - (Number(params.historyMonths) || 12) * 30.5 * 864e5).toISOString().slice(0, 10);

  const lines = repo.wh(`SELECT doc_entry, doc_num, line_num, requester, bpl_id, item_code, item_name, open_qty, uom, req_date, price
    FROM wh_pr_line WHERE tenant_id = ? AND item_code IS NOT NULL AND COALESCE(open_qty, 0) > 0 ORDER BY req_date, doc_entry`);
  const groups = new Map();
  lines.forEach((l) => {
    const k = `${l.bpl_id ?? 0}:${l.item_code}`;
    if (!groups.has(k)) groups.set(k, { key: k, branch: l.bpl_id ?? null, itemCode: l.item_code, itemName: l.item_name, uom: l.uom, lines: [] });
    groups.get(k).lines.push(l);
  });

  const hist = repo.wh(`SELECT l.item_code, p.card_code, p.card_name, p.doc_date, l.price, l.quantity
    FROM wh_po p JOIN wh_po_line l ON l.tenant_id = p.tenant_id AND l.doc_entry = p.doc_entry
    WHERE p.tenant_id = ? AND p.canceled = 0 AND p.doc_date >= ? AND COALESCE(l.price, 0) > 0 ORDER BY p.doc_date DESC`, since);
  const byItem = new Map();
  hist.forEach((h) => { if (!byItem.has(h.item_code)) byItem.set(h.item_code, []); byItem.get(h.item_code).push(h); });

  const out = [];
  groups.forEach((g) => {
    const reqs = new Set(g.lines.map((l) => l.doc_entry));
    if (reqs.size < minRequests) return;
    const total = g.lines.reduce((s, l) => s + Number(l.open_qty || 0), 0);
    const h = byItem.get(g.itemCode) || [];
    const last = h[0] || null;
    const est = g.lines.map((l) => Number(l.price) || 0).filter((v) => v > 0);
    const price = last ? Number(last.price) : (est.length ? Math.max(...est) : 0);
    const value = round2(total * price);
    if (value < minValue) return;
    const histQty = h.reduce((s, x) => s + Number(x.quantity || 0), 0);
    const factor = h.length && histQty ? Math.round((total / (histQty / h.length)) * 10) / 10 : null;
    const requesters = [...new Set(g.lines.map((l) => l.requester).filter(Boolean))];
    out.push({
      naturalKey: `pr-consolidation:${g.key}`,
      severity: value >= 20000 || reqs.size >= 4 ? 'alta' : value >= 5000 || reqs.size >= 3 ? 'media' : 'baixa',
      metricValue: reqs.size, threshold: minRequests, impactBRL: value,
      data: { itemCode: g.itemCode, itemName: g.itemName, uom: g.uom || '', branch: g.branch, requests: reqs.size, requesters: requesters.length,
        quantity: total, lastPrice: last ? Number(last.price) : null, lastVendor: last ? last.card_name || last.card_code : null, value, factor,
        earliest: g.lines.map((l) => l.req_date).filter(Boolean).sort()[0] || null },
      evidence: g.lines.map((l) => ({ kind: 'pr', docEntry: l.doc_entry, docNum: l.doc_num, lineNum: l.line_num, itemCode: g.itemCode,
        values: { requester: l.requester, openQty: l.open_qty, uom: l.uom, requiredDate: l.req_date } }))
    });
  });
  return out.sort((a, b) => b.impactBRL - a.impactBRL || b.metricValue - a.metricValue).slice(0, maxItems);
}

function describe(f) {
  const d = f.data;
  // Cada frase é uma entrada do dicionário (server/i18n/messages.js) para sair em en/es
  const price = d.lastPrice !== null
    ? `Último preço: ${money(d.lastPrice)} (${d.lastVendor}). Valor estimado: ${money(d.value)}.`
    : 'Sem histórico de compra do item: cote com fornecedores.';
  const vol = d.factor !== null && d.factor >= 1.5 ? ` A demanda é ${String(d.factor).replace('.', ',')}× a compra média: use o volume para negociar.` : '';
  return {
    title: `${d.itemName || d.itemCode}: ${d.requests} solicitações abertas pedem o mesmo item`,
    explanation: `Juntas somam ${qty(d.quantity)} ${d.uom}`.trim() + `, de ${d.requesters} solicitante(s). ${price}${vol} Junte numa cotação ou num pedido só na mesa de consolidação.`,
    action: { type: 'open_list', route: 'compras.consolidation', params: {}, label: 'Abrir mesa de consolidação' }
  };
}

module.exports = { detect, describe };
