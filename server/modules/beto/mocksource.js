'use strict';
/**
 * Fonte do espelho no MODO DEMONSTRAÇÃO (MOCK=1): monta pedidos, fornecedores e itens a partir dos dados
 * sintéticos do módulo Compras, no mesmo formato que o warehouse grava a partir do SAP.
 * Inclui de propósito alguns "defeitos" (linha sem CFOP, fornecedor sem UF, item sem depósito) para as skills terem o que achar.
 */
const ITEMS = [['MP-0001', 'Aço carbono chapa 2mm', '01'], ['MP-0002', 'Parafuso sextavado M8', '01'], ['MC-0100', 'Luva de segurança nitrílica', null],
  ['TI-0500', 'Notebook 14" i5 16GB', '02'], ['ES-0010', 'Papel A4 75g (resma)', '01']];

const UNIT_PRICE = { 'MP-0001': 18.9, 'MP-0002': 0.45, 'MC-0100': 12.4, 'TI-0500': 4200, 'ES-0010': 27.9 };

function orders() {
  const db = require('../compras/mock')._db;
  return (db.po || []).map((p, i) => {
    const [code, name] = ITEMS[i % ITEMS.length];
    // Histórico sintético: quantidade × preço unitário realista do item, mantendo o total do pedido
    const unit = UNIT_PRICE[code] || p.total;
    const q = Math.max(1, Math.round(p.total / unit));
    const lines = (p.lines && p.lines.length ? p.lines : [{ lineNum: 0, itemCode: code, itemName: name, quantity: q, openQty: p.status === 'OPEN' ? q : 0,
      unitPrice: Math.round((p.total / q) * 10000) / 10000, lineTotal: p.total }])
      .map((l, k) => ({
        lineNum: l.lineNum ?? k, itemCode: l.itemCode, itemName: l.itemName, quantity: l.quantity, openQty: l.openQty ?? (p.status === 'OPEN' ? l.quantity : 0),
        price: l.unitPrice ?? l.price, lineTotal: l.lineTotal ?? (l.quantity * (l.unitPrice || 0)), shipDate: p.dueDate, lineStatus: p.status === 'OPEN' ? 'O' : 'C',
        cfop: (p.entry + k) % 3 === 0 ? null : '1102', usage: '9', baseType: null, baseEntry: null, agreementNo: l.agreementNo || null
      }));
    return { docEntry: p.entry, docNum: p.docNum, cardCode: p.cardCode, cardName: p.cardName, docDate: String(p.docDate).slice(0, 10), dueDate: p.dueDate ? String(p.dueDate).slice(0, 10) : null,
      status: p.status === 'OPEN' ? 'O' : 'C', canceled: p.status === 'CANCELLED', bplId: null, updateDate: String(p.docDate).slice(0, 10), lines };
  }).concat(staleOrder());
}

// Defeito proposital fixo: um pedido aberto e esquecido (entrega vencida há ~4 meses), independente da data de hoje.
function staleOrder() {
  const day = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
  return [{ docEntry: 9001, docNum: 9001, cardCode: 'F0001', cardName: 'Metalúrgica Paulista Ltda', docDate: day(150), dueDate: day(120),
    status: 'O', canceled: false, bplId: null, updateDate: day(150),
    lines: [{ lineNum: 0, itemCode: 'MP-0001', itemName: 'Aço carbono chapa 2mm', quantity: 40, openQty: 25, price: 182.5, lineTotal: 7300, shipDate: day(120),
      lineStatus: 'O', cfop: '1102', usage: '9', baseType: null, baseEntry: null, agreementNo: null }] }];
}

function vendors() {
  const seen = new Map();
  orders().forEach((o) => { if (o.cardCode && !seen.has(o.cardCode)) seen.set(o.cardCode, o.cardName); });
  return [...seen.entries()].map(([code, name], i) => ({ cardCode: code, cardName: name, active: true, email: i === 1 ? null : `compras@${code.toLowerCase()}.com.br`,
    state: i === 1 ? null : 'SP', updateDate: '2026-01-01' }));
}

const items = () => ITEMS.map(([code, name, wh]) => ({ itemCode: code, itemName: name, purchase: true, active: true, defaultWh: wh, groupCode: 100, updateDate: '2026-01-01' }));

// Linhas em aberto das solicitações da demonstração (mesmo retrato que a mesa de consolidação usa)
function requests() {
  const db = require('../compras/mock')._db;
  const out = [];
  (db.pr || []).filter((d) => d.status === 'OPEN' && d.docType !== 'service').forEach((d) => d.lines.forEach((l) => {
    if (l.lineStatus !== 'bost_Open' || !(l.openQty > 0)) return;
    out.push({ docEntry: d.entry, lineNum: l.lineNum, docNum: d.docNum, docDate: String(d.docDate).slice(0, 10), reqDate: l.requiredDate || d.requiredDate,
      requester: d.requesterName, bplId: d.branch || null, itemCode: l.itemCode, itemName: l.itemName, openQty: l.openQty, uom: l.uom, whsCode: l.warehouse,
      ocrCode: l.costCenter, price: l.unitPrice, updateDate: String(d.docDate).slice(0, 10) });
  }));
  return out;
}

module.exports = { po: orders, vendor: vendors, item: items, pr: requests };
