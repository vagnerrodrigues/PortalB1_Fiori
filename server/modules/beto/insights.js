'use strict';
/**
 * BETO — cálculos do dia a dia do comprador sobre o espelho (somente leitura, determinísticos, sem SAP e sem rede).
 * Usado pela conversa (chat.js), pela fila do dia (agenda.js) e pelo assistente de pedido (orderflow.js).
 */
const DAY = 864e5;
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; // data local (não UTC)
const addDays = (d, n) => ymd(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n));
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);
const round2 = (n) => Math.round(Number(n || 0) * 100) / 100;

const JOIN = 'FROM wh_po p JOIN wh_po_line l ON l.tenant_id = p.tenant_id AND l.doc_entry = p.doc_entry';
const OPEN = "p.status = 'O' AND p.canceled = 0 AND l.line_status = 'O' AND COALESCE(l.open_qty, 0) > 0";

/** Pedidos com saldo e entrega entre duas datas (inclusive). */
function dueBetween(repo, from, to) {
  return repo.wh(`SELECT p.doc_entry, p.doc_num, p.card_code, MAX(p.card_name) AS card_name, p.due_date, SUM(COALESCE(l.open_qty, 0) * COALESCE(l.price, 0)) AS open_value
    ${JOIN} WHERE p.tenant_id = ? AND ${OPEN} AND p.due_date >= ? AND p.due_date <= ?
    GROUP BY p.doc_entry, p.doc_num, p.card_code, p.due_date ORDER BY p.due_date, open_value DESC`, from, to);
}

/** Atrasados por fornecedor. `maxDays` separa o que se cobra do que é pedido esquecido (saneamento). */
function lateByVendor(repo, today, maxDays = 180) {
  const t0 = ymd(today);
  const groups = new Map();
  const old = { count: 0, value: 0 };
  dueBetween(repo, '1900-01-01', addDays(today, -1)).forEach((r) => {
    const days = daysBetween(r.due_date, t0);
    if (days > maxDays) { old.count++; old.value = round2(old.value + Number(r.open_value || 0)); return; }
    const g = groups.get(r.card_code) || { cardCode: r.card_code, cardName: r.card_name || r.card_code, count: 0, value: 0, oldest: 0 };
    g.count++; g.value = round2(g.value + Number(r.open_value || 0)); g.oldest = Math.max(g.oldest, days);
    groups.set(r.card_code, g);
  });
  return { vendors: [...groups.values()].sort((a, b) => b.value - a.value), old };
}

/** Solicitações com linha em aberto, uma por documento. */
function openRequests(repo, today) {
  const t0 = ymd(today);
  return repo.wh(`SELECT doc_entry, doc_num, MAX(requester) AS requester, MIN(req_date) AS req_date, COUNT(*) AS n, MAX(item_name) AS item_name
    FROM wh_pr_line WHERE tenant_id = ? AND COALESCE(open_qty, 0) > 0 GROUP BY doc_entry, doc_num ORDER BY req_date IS NULL, req_date, doc_num`)
    .map((r) => ({ ...r, left: r.req_date ? daysBetween(t0, r.req_date) : null }));
}

/** Mesmo item e filial em 2+ solicitações abertas. */
function consolidable(repo) {
  return repo.wh(`SELECT item_code, bpl_id, MAX(item_name) AS item_name, COUNT(DISTINCT doc_entry) AS reqs, SUM(open_qty) AS qty
    FROM wh_pr_line WHERE tenant_id = ? AND item_code IS NOT NULL AND COALESCE(open_qty, 0) > 0
    GROUP BY item_code, bpl_id HAVING COUNT(DISTINCT doc_entry) >= 2 ORDER BY reqs DESC, qty DESC`);
}

/** Compras de um item, da mais recente para a mais antiga. */
function itemHistory(repo, itemCode, since = '1900-01-01') {
  return repo.wh(`SELECT p.doc_entry, p.doc_num, p.card_code, p.card_name, p.doc_date, l.price, l.quantity
    ${JOIN} WHERE p.tenant_id = ? AND p.canceled = 0 AND l.item_code = ? AND COALESCE(l.price, 0) > 0 AND p.doc_date >= ?
    ORDER BY p.doc_date DESC, p.doc_entry DESC`, itemCode, since);
}

/** Último preço pago; com fornecedor informado, prefere o dele. */
function lastPrice(repo, itemCode, cardCode) {
  const h = itemHistory(repo, itemCode);
  const r = (cardCode && h.find((x) => x.card_code === cardCode)) || h[0];
  return r ? { price: Number(r.price), date: r.doc_date, cardCode: r.card_code, cardName: r.card_name } : null;
}

/** Quem já vendeu os itens nos últimos 24 meses: cobre mais itens primeiro, depois quem vendeu mais vezes. */
function vendorsForItems(repo, itemCodes, today) {
  const since = addDays(today, -730);
  const by = new Map();
  [...new Set(itemCodes)].forEach((code) => {
    itemHistory(repo, code, since).forEach((h) => {
      const v = by.get(h.card_code) || { cardCode: h.card_code, cardName: h.card_name || h.card_code, items: new Map(), orders: new Set() };
      if (!v.items.has(code)) v.items.set(code, { price: Number(h.price), date: h.doc_date });
      v.orders.add(h.doc_entry);
      by.set(h.card_code, v);
    });
  });
  return [...by.values()].map((v) => ({ ...v, covers: v.items.size, orders: v.orders.size }))
    .sort((a, b) => b.covers - a.covers || b.orders - a.orders);
}

/** Fornecedores mais usados nos últimos 6 meses. */
function recentVendors(repo, today, limit = 3) {
  return repo.wh(`SELECT p.card_code, MAX(p.card_name) AS card_name, COUNT(*) AS n FROM wh_po p
    WHERE p.tenant_id = ? AND p.canceled = 0 AND p.doc_date >= ? GROUP BY p.card_code ORDER BY n DESC, p.card_code LIMIT ?`, addDays(today, -183), limit)
    .map((r) => ({ cardCode: r.card_code, cardName: r.card_name || r.card_code }));
}

/**
 * Pedidos em aberto, emitidos há pouco, com preço acima da compra anterior do mesmo item.
 * Acima de 5x quase sempre é outra unidade de medida ou moeda, não aumento: fica de fora para não dar alarme falso.
 */
function priceAlerts(repo, today, { days = 15, minUp = 0.1 } = {}) {
  const recent = repo.wh(`SELECT p.doc_entry, p.doc_num, p.card_code, p.card_name, p.doc_date, l.item_code, l.item_name, l.price, l.quantity
    ${JOIN} WHERE p.tenant_id = ? AND ${OPEN} AND l.item_code IS NOT NULL AND COALESCE(l.price, 0) > 0 AND p.doc_date >= ?`, addDays(today, -days));
  const cache = new Map();
  const out = [];
  recent.forEach((r) => {
    if (!cache.has(r.item_code)) cache.set(r.item_code, itemHistory(repo, r.item_code, addDays(today, -730)));
    const prev = cache.get(r.item_code).find((h) => h.doc_date < r.doc_date && h.doc_entry !== r.doc_entry);
    if (!prev) return;
    const up = Number(r.price) / Number(prev.price) - 1;
    if (up < minUp || up > 4) return;
    out.push({ ...r, up, prevPrice: Number(prev.price), prevDate: prev.doc_date, prevVendor: prev.card_name, impact: round2((r.price - prev.price) * r.quantity) });
  });
  return out.sort((a, b) => b.impact - a.impact);
}

module.exports = { ymd, addDays, daysBetween, dueBetween, lateByVendor, openRequests, consolidable, itemHistory, lastPrice, vendorsForItems, recentVendors, priceAlerts };
