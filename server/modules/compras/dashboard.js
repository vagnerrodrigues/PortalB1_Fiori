'use strict';
/**
 * Painel do comprador (tela inicial): compras do ano, pedidos em aberto/atrasados, economia das
 * cotações online e contratos guarda-chuva. Cache de 10 min por empresa/ano: o painel é o mesmo para
 * todos os compradores e não deve disputar a fila da sessão do Service Layer a cada visita.
 */
const store = require('../../core/store');
const ordersCache = require('./ordersCache');

const TTL = 10 * 60000;
const cache = new Map();
const agreementsCache = require('./swr').createSwr();
const agreementsDirty = new Set(); // empresas que gravaram algo desde a última leitura de contratos
const round2 = (n) => Math.round(n * 100) / 100;
const today = () => new Date().toISOString().slice(0, 10);
const addDays = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

/** Meses YYYY-MM de `from` a `to`, inclusive. */
function monthsBetween(from, to) {
  const out = [];
  let [y, m] = from.split('-').map(Number);
  const [ty, tm] = to.split('-').map(Number);
  while (y < ty || (y === ty && m <= tm)) { out.push(`${y}-${String(m).padStart(2, '0')}`); m += 1; if (m > 12) { m = 1; y += 1; } }
  return out;
}

/**
 * Indicadores dos pedidos de um período. `months` (YYYY-MM) define a série mensal; sem ele, janeiro a dezembro
 * do ano dos pedidos (modo por ano, formato anterior: monthly com 12 posições).
 * Rankings de fornecedor: por valor, por nº de pedidos e por ticket médio (este só com 2+ pedidos, para não
 * premiar uma compra isolada). "Volume" em quantidade não entra: unidades diferentes não se somam.
 */
function orderStats(orders, months) {
  const valid = orders.filter((o) => o.status !== 'CANCELLED');
  const idx = new Map((months || []).map((m, i) => [m, i]));
  const monthly = Array(months ? months.length : 12).fill(0);
  valid.forEach((o) => {
    const ym = String(o.date).slice(0, 7);
    const i = months ? idx.get(ym) : Number(ym.slice(5, 7)) - 1;
    if (i !== undefined && i >= 0 && i < monthly.length) monthly[i] += o.total;
  });
  const open = valid.filter((o) => o.status === 'OPEN');
  const late = open.filter((o) => o.dueDate && o.dueDate < today());
  const byVendor = new Map();
  valid.forEach((o) => {
    const v = byVendor.get(o.cardCode) || { cardCode: o.cardCode, cardName: o.cardName, total: 0, count: 0 };
    v.total += o.total; v.count += 1;
    byVendor.set(o.cardCode, v);
  });
  const sum = (a) => round2(a.reduce((s, o) => s + o.total, 0));
  const total = sum(valid);
  const vendors = [...byVendor.values()].map((v) => ({
    ...v, total: round2(v.total), ticket: round2(v.total / v.count), share: total ? Math.round((v.total / total) * 1000) / 10 : 0
  }));
  const top = (arr, key) => arr.slice().sort((a, b) => b[key] - a[key] || b.total - a.total).slice(0, 5);
  const byValue = top(vendors, 'total');
  return {
    count: valid.length, total, monthly: monthly.map(round2),
    open: { count: open.length, total: sum(open) },
    late: { count: late.length, total: sum(late), oldest: late.map((o) => o.dueDate).sort()[0] || null },
    vendorCount: vendors.length,
    topVendors: byValue,
    topByCount: top(vendors, 'count'),
    topByTicket: top(vendors.filter((v) => v.count >= 2), 'ticket'),
    // Concentração: participação do maior fornecedor e dos 3 maiores no valor do período
    concentration: { top1: byValue[0] ? byValue[0].share : 0, top3: Math.round(byValue.slice(0, 3).reduce((s, v) => s + v.share, 0) * 10) / 10 }
  };
}

/**
 * Economia das cotações online adjudicadas: para cada item comprado,
 * (média das propostas válidas − preço escolhido) × quantidade.
 */
function rfqStats(tenantId, year, buildMap, period) {
  const inPeriod = period
    ? (r) => { const ym = String(r.createdAt).slice(0, 7); return ym >= period.from && ym <= period.to; }
    : (r) => String(r.createdAt).startsWith(String(year));
  const list = store.list('rfq', tenantId).filter(inPeriod);
  let saving = 0; let bought = 0; let invited = 0; let answered = 0;
  list.forEach((r) => {
    invited += r.suppliers.length;
    answered += r.suppliers.filter((s) => s.status === 'ANSWERED').length;
    if (!r.award) return;
    const map = buildMap(r);
    r.award.lines.forEach((a) => {
      const l = map.lines.find((x) => x.key === a.key);
      const quoted = l ? l.offers.filter((o) => o.quoted) : [];
      const chosen = quoted.find((o) => o.cardCode === a.cardCode);
      if (!chosen) return;
      const avg = quoted.reduce((s, o) => s + o.unitPrice, 0) / quoted.length;
      saving += (avg - chosen.unitPrice) * l.quantity;
      bought += chosen.total;
    });
  });
  return {
    count: list.length,
    open: list.filter((r) => r.status === 'OPEN' && r.deadline >= today()).length,
    awarded: list.filter((r) => r.award).length,
    responseRate: invited ? Math.round((answered / invited) * 100) : null,
    saving: round2(saving),
    savingPct: bought + saving > 0 ? Math.round((saving / (bought + saving)) * 1000) / 10 : null
  };
}

function agreementStats(list) {
  const active = list.filter((a) => a.status === 'ACTIVE');
  const planned = active.reduce((s, a) => s + (a.plannedAmount || 0), 0);
  const used = active.reduce((s, a) => s + (a.usedAmount || 0), 0);
  const limit = addDays(60);
  return {
    active: active.length,
    planned: round2(planned), used: round2(used),
    consumption: planned ? Math.round((used / planned) * 1000) / 10 : null,
    expiring: active.filter((a) => a.endDate && a.endDate <= limit).length,
    overConsumed: active.filter((a) => a.consumption !== null && a.consumption >= 90).length
  };
}

/**
 * Painel. Modo ano (`year`) ou período (`from`/`to` em YYYY-MM, até 24 meses, pode cruzar anos).
 * No modo período, `orders.monthly` acompanha `months`.
 */
async function build({ tenant, ctx, b1, year, from, to, buildMap, force = false }) {
  const period = from && to ? { from, to } : null;
  const key = period ? `${tenant.id}:${from}:${to}` : `${tenant.id}:${year}`;
  const hit = cache.get(key);
  if (hit && !force && Date.now() - hit.at < TTL) return hit.value;
  const months = period ? monthsBetween(from, to) : null;
  const years = period ? [...new Set(months.map((m) => Number(m.slice(0, 4))))] : [Number(year)];
  // Em sequência (e não em paralelo): a sessão do SL atende uma chamada por vez
  let orders = [];
  let old = false;
  for (const y of years) {
    const part = await ordersCache.get({ tenant, ctx, b1, year: y, force }).catch((e) => { console.error('[painel] pedidos:', e.message); return null; });
    old = old || ordersCache.updating(tenant.id); // conferido após cada ano: dado anterior não é guardado
    if (!part) { orders = null; break; }
    orders = orders.concat(part);
  }
  if (orders && period) orders = orders.filter((o) => { const ym = String(o.date).slice(0, 7); return ym >= from && ym <= to; });
  const fresh = agreementsDirty.delete(tenant.id) ? 0 : TTL;
  const agreements = await agreementsCache.get(tenant.id, { fresh, stale: 24 * 3600e3, force }, () => b1.listAgreements(tenant, ctx, {})).catch((e) => { console.error('[painel] contratos:', e.message); return null; });
  const value = {
    year: period ? Number(to.slice(0, 4)) : Number(year), generatedAt: new Date().toISOString(),
    period: period ? { from, to, months } : null,
    orders: orders ? orderStats(orders, months) : null,
    rfq: rfqStats(tenant.id, year, buildMap, period),
    agreements: agreements ? agreementStats(agreements) : null
  };
  old = old || agreementsCache.updating(tenant.id);
  if (!old) cache.set(key, { at: Date.now(), value });
  return value;
}

const clear = (tenantId) => { ordersCache.clear(tenantId); agreementsDirty.add(tenantId); for (const k of cache.keys()) if (k.startsWith(`${tenantId}:`)) cache.delete(k); };

module.exports = { build, clear, orderStats, rfqStats, agreementStats, monthsBetween };
