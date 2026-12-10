'use strict';
/**
 * Mesa de consolidação: junta as linhas em aberto de várias solicitações de compra (OPRQ/PRQ1)
 * para o comprador cotar ou pedir de uma vez, com volume para negociar.
 *
 * Função pura (sem SAP): recebe as linhas abertas, o histórico de preços de pedidos (POR1) e os
 * contratos guarda-chuva ativos, e devolve grupos por filial + item com a "inteligência":
 *  - demanda somada, nº de solicitações e solicitantes, necessidade mais cedo e urgência;
 *  - último preço, melhor preço e preço médio em 12 meses, fornecedores que já venderam o item;
 *  - fator de volume (demanda atual ÷ quantidade média por pedido no histórico): argumento de negociação;
 *  - contrato vigente que cobre o item;
 *  - sugestão: consumir contrato, pedir ao fornecedor habitual ou cotar;
 *  - agrupamento por fornecedor sugerido (um pedido cobrindo vários itens).
 *
 * A filial entra na chave porque o pedido do B1 tem uma filial só (BPL_IDAssignedToInvoice).
 */
const DAY = 864e5;
const round2 = (n) => Math.round(n * 100) / 100;
const round4 = (n) => Math.round(n * 10000) / 10000;
const iso = (d) => d.toISOString().slice(0, 10);
const days = (a, b) => Math.round((Date.parse(a) - Date.parse(b)) / DAY);

const LINE_MODES = ['linked', 'merged', 'choose'];
const DEFAULTS = {
  // linked = uma linha por solicitação (vínculo nativo, baixa automática); merged = uma linha por item
  // (o portal baixa as solicitações); choose = o comprador escolhe no pedido
  lineMode: 'linked',
  windowDays: 7, // necessidade além disso: dá para segurar e juntar mais solicitações
  soonDays: 7, // necessidade até isso: urgente, não esperar
  historyMonths: 12
};

/** Estatísticas de preço de um item a partir do histórico de pedidos (mais recente primeiro). */
function priceStats(rows) {
  if (!rows || !rows.length) return null;
  const sorted = [...rows].sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const last = sorted[0];
  const qty = sorted.reduce((s, r) => s + (Number(r.quantity) || 0), 0);
  const value = sorted.reduce((s, r) => s + (Number(r.quantity) || 0) * (Number(r.price) || 0), 0);
  const best = sorted.reduce((m, r) => (Number(r.price) > 0 && (!m || Number(r.price) < Number(m.price)) ? r : m), null);
  const byVendor = new Map();
  sorted.forEach((r) => {
    const v = byVendor.get(r.cardCode) || { cardCode: r.cardCode, cardName: r.cardName || r.cardCode, orders: 0, quantity: 0, value: 0, lastPrice: null, lastDate: null };
    v.orders += 1;
    v.quantity += Number(r.quantity) || 0;
    v.value += (Number(r.quantity) || 0) * (Number(r.price) || 0);
    if (v.lastDate === null) { v.lastPrice = Number(r.price); v.lastDate = r.date; }
    byVendor.set(r.cardCode, v);
  });
  const vendors = [...byVendor.values()]
    .map((v) => ({ ...v, quantity: round4(v.quantity), value: round2(v.value), avgPrice: v.quantity ? round4(v.value / v.quantity) : null }))
    .sort((a, b) => b.value - a.value);
  return {
    orders: sorted.length,
    quantity: round4(qty),
    avgOrderQty: sorted.length ? round4(qty / sorted.length) : null,
    avgPrice: qty ? round4(value / qty) : null,
    lastPrice: Number(last.price), lastDate: last.date, lastCardCode: last.cardCode, lastCardName: last.cardName || last.cardCode,
    bestPrice: best ? Number(best.price) : null, bestCardCode: best ? best.cardCode : null, bestCardName: best ? (best.cardName || best.cardCode) : null,
    vendors: vendors.slice(0, 5)
  };
}

/** Linha de contrato ativo que cobre o item (maior saldo primeiro). */
function agreementFor(agreements, itemCode) {
  let hit = null;
  (agreements || []).forEach((a) => (a.lines || []).forEach((l) => {
    if (l.itemCode !== itemCode || !(Number(l.openQty) > 0)) return;
    if (!hit || Number(l.openQty) > hit.openQty) {
      hit = { agreementNo: a.agreementNo, cardCode: a.cardCode, cardName: a.cardName, endDate: a.endDate, lineNum: l.lineNum,
        unitPrice: l.unitPrice === null || l.unitPrice === undefined ? null : Number(l.unitPrice), openQty: Number(l.openQty) };
    }
  }));
  return hit;
}

/**
 * @param {object} p
 * @param {Array} p.lines       linhas abertas (formato de openRequestLines + inRfq)
 * @param {Array} p.history     [{ itemCode, cardCode, cardName, date, price, quantity }]
 * @param {Array} p.agreements  contratos ativos com linhas (listAgreements activeOnly)
 * @param {object} [p.options]  windowDays, soonDays
 * @param {Date}   [p.today]
 */
function build({ lines = [], history = [], agreements = [], options = {}, today = new Date() }) {
  const opt = { ...DEFAULTS, ...options };
  const t0 = iso(today);
  const hist = new Map();
  history.forEach((h) => {
    if (!h.itemCode) return;
    if (!hist.has(h.itemCode)) hist.set(h.itemCode, []);
    hist.get(h.itemCode).push(h);
  });

  const groups = new Map();
  lines.filter((l) => l.itemCode && Number(l.quantity) > 0).forEach((l) => {
    const key = `${l.branch ?? 0}|${l.itemCode}`;
    if (!groups.has(key)) {
      groups.set(key, { key, branch: l.branch ?? null, itemCode: l.itemCode, itemName: l.itemName || l.itemCode, uom: l.uom || '', lines: [] });
    }
    groups.get(key).lines.push({
      prEntry: Number(l.prEntry), prDocNum: l.prDocNum, prLine: Number(l.prLine), docDate: l.docDate || null, requester: l.requester || '',
      quantity: Number(l.quantity), requiredDate: l.requiredDate || null, warehouse: l.warehouse || '', costCenter: l.costCenter || '',
      freeText: l.freeText || '', estimatedPrice: l.estimatedPrice === null || l.estimatedPrice === undefined ? null : Number(l.estimatedPrice),
      inRfq: l.inRfq || null, inOrder: l.inOrder || null
    });
  });

  const out = [...groups.values()].map((g) => {
    g.lines.sort((a, b) => String(a.requiredDate || '9999').localeCompare(String(b.requiredDate || '9999')) || a.prEntry - b.prEntry);
    const free = g.lines.filter((l) => !l.inRfq && !l.inOrder);
    const freeQty = round4(free.reduce((s, l) => s + l.quantity, 0));
    const requests = new Set(free.map((l) => l.prEntry));
    const requesters = [...new Set(free.map((l) => l.requester).filter(Boolean))];
    const dates = free.map((l) => l.requiredDate).filter(Boolean).sort();
    const earliest = dates[0] || null;
    const slack = earliest ? days(earliest, t0) : null;
    const urgency = slack === null ? 'none' : slack < 0 ? 'late' : slack <= opt.soonDays ? 'soon' : 'ok';
    const price = priceStats(hist.get(g.itemCode));
    const agreement = agreementFor(agreements, g.itemCode);
    const estPrices = free.map((l) => l.estimatedPrice).filter((v) => v > 0);
    const refPrice = agreement && agreement.unitPrice !== null ? agreement.unitPrice
      : price ? price.lastPrice : (estPrices.length ? Math.max(...estPrices) : null);
    const estimatedValue = refPrice !== null ? round2(freeQty * refPrice) : null;
    const volumeFactor = price && price.avgOrderQty ? Math.round((freeQty / price.avgOrderQty) * 10) / 10 : null;
    const savingVsLast = price && price.bestPrice !== null && price.lastPrice > price.bestPrice
      ? round2((price.lastPrice - price.bestPrice) * freeQty) : 0;

    // Sugestão: contrato cobre? -> consumir contrato. Fornecedor habitual e preço estável? -> pedido. Senão -> cotar.
    let suggestion = 'rfq';
    let vendor = null;
    if (agreement && agreement.openQty >= freeQty) {
      suggestion = 'agreement';
      vendor = { cardCode: agreement.cardCode, cardName: agreement.cardName, unitPrice: agreement.unitPrice };
    } else if (price && price.vendors.length === 1 && price.orders >= 2) {
      suggestion = 'order';
      vendor = { cardCode: price.lastCardCode, cardName: price.lastCardName, unitPrice: price.lastPrice };
    } else if (price) {
      vendor = { cardCode: (price.vendors[0] || {}).cardCode || price.lastCardCode, cardName: (price.vendors[0] || {}).cardName || price.lastCardName,
        unitPrice: (price.vendors[0] || {}).lastPrice ?? price.lastPrice };
    }

    const consolidable = requests.size >= 2;
    const canWait = urgency === 'ok' && slack > opt.windowDays;
    const reasons = [];
    if (consolidable) reasons.push({ code: 'multi', requests: requests.size, requesters: requesters.length });
    if (volumeFactor !== null && volumeFactor >= 1.5) reasons.push({ code: 'volume', factor: volumeFactor });
    if (savingVsLast > 0) reasons.push({ code: 'bestPrice', saving: savingVsLast, bestPrice: price.bestPrice, cardName: price.bestCardName });
    if (agreement) reasons.push({ code: 'agreement', agreementNo: agreement.agreementNo, openQty: agreement.openQty, covers: agreement.openQty >= freeQty });
    if (price && price.orders >= 4 && !agreement) reasons.push({ code: 'recurring', orders: price.orders });
    if (canWait) reasons.push({ code: 'canWait', until: iso(new Date(Date.parse(earliest) - opt.windowDays * DAY)) });

    return {
      ...g,
      lineCount: g.lines.length, freeLines: free.length, inRfqLines: g.lines.filter((l) => l.inRfq).length,
      inOrderLines: g.lines.filter((l) => l.inOrder).length,
      quantity: freeQty, requests: requests.size, requesters, requestNums: [...new Set(free.map((l) => l.prDocNum))],
      warehouses: [...new Set(free.map((l) => l.warehouse).filter(Boolean))],
      costCenters: [...new Set(free.map((l) => l.costCenter).filter(Boolean))],
      earliestDate: earliest, slackDays: slack, urgency, canWait,
      price, agreement, refPrice, estimatedValue, volumeFactor, savingVsLast,
      suggestion, vendor, consolidable, reasons,
      // prioridade: valor em jogo × solicitações que deixam de virar pedidos separados; urgentes sobem
      priority: round2((estimatedValue || 0) * Math.max(requests.size, 1) * (urgency === 'late' ? 1.5 : urgency === 'soon' ? 1.2 : 1))
    };
  }).filter((g) => g.freeLines > 0 || g.inRfqLines > 0 || g.inOrderLines > 0)
    .sort((a, b) => (b.consolidable - a.consolidable) || (b.priority - a.priority) || a.itemCode.localeCompare(b.itemCode));

  // Por fornecedor sugerido: quantos itens um pedido único cobriria (mesma filial)
  const vendors = new Map();
  out.filter((g) => g.vendor && g.freeLines).forEach((g) => {
    const k = `${g.branch ?? 0}|${g.vendor.cardCode}`;
    const v = vendors.get(k) || { key: k, branch: g.branch, cardCode: g.vendor.cardCode, cardName: g.vendor.cardName, items: 0, requests: new Set(), estimatedValue: 0, groupKeys: [], agreement: false };
    v.items += 1;
    g.lines.filter((l) => !l.inRfq && !l.inOrder).forEach((l) => v.requests.add(l.prEntry));
    v.estimatedValue += g.estimatedValue || 0;
    v.groupKeys.push(g.key);
    if (g.suggestion === 'agreement') v.agreement = true;
    vendors.set(k, v);
  });
  const byVendor = [...vendors.values()].map((v) => ({ ...v, requests: v.requests.size, estimatedValue: round2(v.estimatedValue) }))
    .sort((a, b) => b.items - a.items || b.estimatedValue - a.estimatedValue);

  const cons = out.filter((g) => g.consolidable);
  const summary = {
    groups: out.length,
    consolidable: cons.length,
    openLines: out.reduce((s, g) => s + g.freeLines, 0),
    linesInConsolidable: cons.reduce((s, g) => s + g.freeLines, 0),
    requests: new Set(out.flatMap((g) => g.lines.filter((l) => !l.inRfq && !l.inOrder).map((l) => l.prEntry))).size,
    estimatedValue: round2(out.reduce((s, g) => s + (g.estimatedValue || 0), 0)),
    consolidableValue: round2(cons.reduce((s, g) => s + (g.estimatedValue || 0), 0)),
    // cada grupo consolidável vira 1 documento em vez de N
    documentsAvoided: cons.reduce((s, g) => s + g.requests - 1, 0),
    potentialSaving: round2(out.reduce((s, g) => s + (g.savingVsLast || 0), 0)),
    late: out.filter((g) => g.urgency === 'late').length,
    multiItemVendors: byVendor.filter((v) => v.items >= 2).length
  };

  return { generatedAt: new Date().toISOString(), options: opt, summary, groups: out, byVendor };
}

/**
 * Validação do pedido consolidado contra as linhas abertas lidas agora do B1.
 * Retorna { errors, lines } com as linhas enriquecidas (item, filial) para gravar.
 */
function validateOrder(p, openLines, today = iso(new Date())) {
  const e = [];
  if (!p || typeof p !== 'object') return { errors: ['Payload inválido'], lines: [] };
  if (!p.cardCode) e.push('Informe o fornecedor');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(p.dueDate || '')) || isNaN(Date.parse(p.dueDate))) e.push('Data de entrega inválida');
  else if (p.dueDate < today) e.push('Data de entrega no passado');
  if (p.comments && String(p.comments).length > 254) e.push('Observações: máximo 254 caracteres');
  const src = Array.isArray(p.lines) ? p.lines : [];
  if (!src.length) e.push('Inclua ao menos um item');
  if (src.length > 100) e.push('Máximo de 100 itens por pedido');
  const idx = new Map(openLines.map((l) => [`${l.prEntry}:${l.prLine}`, l]));
  const seen = new Set();
  const lines = [];
  src.forEach((x, i) => {
    const k = `${Number(x.prEntry)}:${Number(x.prLine)}`;
    const o = idx.get(k);
    if (!o) { e.push(`Linha ${i + 1}: não está mais em aberto na solicitação`); return; }
    if (seen.has(k)) { e.push(`Linha ${i + 1}: repetida`); return; }
    seen.add(k);
    const qty = x.quantity === undefined || x.quantity === null || x.quantity === '' ? o.quantity : Number(x.quantity);
    if (!(qty > 0)) e.push(`Linha ${i + 1}: quantidade deve ser maior que zero`);
    else if (qty > o.quantity + 1e-9) e.push(`${o.itemName || o.itemCode}: pedindo ${qty}, mas a solicitação ${o.prDocNum} só tem ${o.quantity} em aberto`);
    if (x.unitPrice !== undefined && x.unitPrice !== null && x.unitPrice !== '' && !(Number(x.unitPrice) >= 0)) e.push(`Linha ${i + 1}: preço inválido`);
    if (x.shipDate && (!/^\d{4}-\d{2}-\d{2}$/.test(String(x.shipDate)) || isNaN(Date.parse(x.shipDate)))) e.push(`Linha ${i + 1}: data de entrega inválida`);
    if (x.agreementNo !== undefined && x.agreementNo !== null && x.agreementNo !== '' && !/^\d+$/.test(String(x.agreementNo))) e.push(`Linha ${i + 1}: contrato inválido`);
    lines.push({ ...o, quantity: qty, unitPrice: x.unitPrice === '' || x.unitPrice === undefined ? null : x.unitPrice, shipDate: x.shipDate || null,
      agreementNo: x.agreementNo ? Number(x.agreementNo) : null, agreementLine: x.agreementNo && x.agreementLine !== undefined && x.agreementLine !== null ? Number(x.agreementLine) : null });
  });
  if (p.mode === 'merged') {
    // Linha única: a solicitação é baixada inteira pelo portal, então não dá para atender só parte da linha
    lines.filter((l) => {
      const o = idx.get(`${l.prEntry}:${l.prLine}`);
      return o && Math.abs(l.quantity - o.quantity) > 1e-9;
    }).forEach((l) => e.push(`${l.itemName || l.itemCode} (solicitação ${l.prDocNum}): em linha única por item, peça a quantidade em aberto inteira (${l.quantity} de ${idx.get(`${l.prEntry}:${l.prLine}`).quantity})`));
  }
  const branches = [...new Set(lines.map((l) => String(l.branch ?? '')))];
  if (branches.length > 1) e.push('O pedido tem uma filial só: separe as solicitações de filiais diferentes');
  return { errors: e, lines, branch: lines.length ? lines[0].branch ?? null : null };
}

/**
 * Consumo de contrato guarda-chuva no pedido consolidado: o contrato precisa estar ativo, ser do fornecedor do
 * pedido, ter o item e saldo para a quantidade somada do item. O preço da linha passa a ser o do contrato.
 * Devolve os erros; ajusta agreementLine/unitPrice nas linhas válidas.
 */
function applyAgreements(lines, agreements, cardCode) {
  const e = [];
  const used = new Map();
  lines.filter((l) => l.agreementNo).forEach((l) => {
    const ag = (agreements || []).find((a) => Number(a.agreementNo) === Number(l.agreementNo));
    const name = l.itemName || l.itemCode;
    if (!ag) { e.push(`${name}: contrato ${l.agreementNo} não está vigente`); return; }
    if (ag.cardCode !== cardCode) { e.push(`${name}: o contrato ${l.agreementNo} é de outro fornecedor (${ag.cardName || ag.cardCode})`); return; }
    const al = (ag.lines || []).find((x) => x.itemCode === l.itemCode && (l.agreementLine === null || Number(x.lineNum) === Number(l.agreementLine)));
    if (!al) { e.push(`${name}: item fora do contrato ${l.agreementNo}`); return; }
    const k = `${ag.agreementNo}:${al.lineNum}`;
    used.set(k, (used.get(k) || 0) + Number(l.quantity));
    if (used.get(k) > Number(al.openQty) + 1e-9) e.push(`${name}: o contrato ${l.agreementNo} tem saldo de ${al.openQty} e o pedido usa ${round4(used.get(k))}`);
    l.agreementLine = Number(al.lineNum);
    if (al.unitPrice !== null && al.unitPrice !== undefined) l.unitPrice = Number(al.unitPrice);
  });
  return [...new Set(e)];
}

/**
 * Linhas do pedido em "linha única por item": junta por item + depósito (o recebimento entra num depósito só por linha).
 * Centro de custo só vai quando é o mesmo em todas as solicitações do grupo. As solicitações de origem vão no texto da linha.
 */
function mergeLines(lines, dueDate) {
  const groups = new Map();
  lines.forEach((l) => {
    const k = `${l.itemCode}|${l.warehouse || ''}|${l.agreementNo || ''}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(l);
  });
  return [...groups.values()].map((ls) => {
    const ccs = [...new Set(ls.map((l) => l.costCenter || ''))];
    const nums = [...new Set(ls.map((l) => l.prDocNum))].sort((a, b) => a - b);
    const priced = ls.filter((l) => l.unitPrice !== null && l.unitPrice !== undefined && l.unitPrice !== '');
    return {
      itemCode: ls[0].itemCode, quantity: round4(ls.reduce((s, l) => s + Number(l.quantity), 0)),
      unitPrice: priced.length ? Number(priced[0].unitPrice) : undefined,
      warehouse: ls[0].warehouse || undefined, costCenter: ccs.length === 1 && ccs[0] ? ccs[0] : undefined,
      shipDate: dueDate,
      freeText: `Solic. ${nums.join(', ')}`.slice(0, 100),
      agreementNo: ls[0].agreementNo || undefined, agreementLine: ls[0].agreementNo ? ls[0].agreementLine : undefined,
      sources: ls.map((l) => ({ prEntry: l.prEntry, prLine: l.prLine, prDocNum: l.prDocNum }))
    };
  });
}

module.exports = { build, validateOrder, applyAgreements, mergeLines, priceStats, agreementFor, DEFAULTS, LINE_MODES };
