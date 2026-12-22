'use strict';
/**
 * Adapter real (Service Layer) do ciclo de compras além da solicitação:
 *  - Oferta de compra (OPQT/PQT1)   -> uma por fornecedor na cotação online
 *  - Pedido de compra (OPOR/POR1)   -> manual, a partir da oferta vencedora ou consumindo contrato
 *  - Contrato guarda-chuva (OOAT/OAT1) -> BlanketAgreements
 * Tudo em campos nativos. Vínculos: BaseType/BaseEntry/BaseLine (solicitação -> oferta -> pedido)
 * e AgreementNo/AgreementRowNumber (linha do pedido -> contrato).
 */
const sl = require('../../core/slClient');
const base = require('./sl');

const { KINDS } = base;
const q = (s) => String(s || '').replace(/'/g, "''");
const enc = encodeURIComponent;
const today = () => new Date().toISOString().slice(0, 10);
const d10 = (s) => (s ? String(s).slice(0, 10) : null);

// ---------- Fornecedor ----------
async function vendorContact(tenant, ctx, cardCode) {
  const b = await sl.request(tenant, ctx.cookie, 'GET',
    `/BusinessPartners('${enc(q(cardCode))}')?$select=CardCode,CardName,EmailAddress,ContactPerson,Phone1`);
  return { cardCode: b.CardCode, cardName: b.CardName, email: b.EmailAddress || '', contact: b.ContactPerson || '', phone: b.Phone1 || '' };
}

// ---------- Listas ----------
const LIST_SEL = '$select=DocEntry,DocNum,DocDate,DocDueDate,CardCode,CardName,DocTotal,DocCurrency,DocumentStatus,Cancelled,Comments,NumAtCard,BPL_IDAssignedToInvoice';

/** Pedidos de compra do ano (painel): só cabeçalho, 500 por página. */
async function ordersForYear(tenant, ctx, year) {
  const y = Number(year);
  const rows = await sl.getAll(tenant, ctx.cookie,
    `/PurchaseOrders?$select=DocEntry,DocNum,DocDate,DocDueDate,DocTotal,DocumentStatus,Cancelled,CardCode,CardName` +
    `&$filter=DocDate ge '${y}-01-01' and DocDate le '${y}-12-31'&$orderby=DocEntry`, 20000, 500);
  return rows.map((d) => ({
    entry: d.DocEntry, docNum: d.DocNum, date: d10(d.DocDate), dueDate: d10(d.DocDueDate), total: Number(d.DocTotal) || 0,
    status: base.mapDocStatus(d), cardCode: d.CardCode, cardName: d.CardName
  }));
}

/** Contagem leve (tile): pedidos/ofertas em aberto, sem ler documentos. */
async function countOpen(tenant, ctx, kind) {
  return Number(await sl.request(tenant, ctx.cookie, 'GET',
    `/${KINDS[kind].coll}/$count?$filter=DocumentStatus eq 'bost_Open' and Cancelled eq 'tNO'`)) || 0;
}

/** Documentos (pq/po) + rascunhos meus aguardando aprovação. */
async function listDocs(tenant, ctx, user, kind, { status = 'open', cardCode } = {}) {
  const k = KINDS[kind];
  const f = [];
  if (status === 'open') f.push(`DocumentStatus eq 'bost_Open' and Cancelled eq 'tNO'`);
  if (status === 'closed') f.push(`DocumentStatus eq 'bost_Close'`);
  if (cardCode) f.push(`CardCode eq '${enc(q(cardCode))}'`);
  const filter = f.length ? `&$filter=${f.join(' and ')}` : '';
  const [docs, approvals] = await Promise.all([
    sl.getAll(tenant, ctx.cookie, `/${k.coll}?${LIST_SEL}${filter}&$orderby=DocEntry desc`, 200),
    status === 'closed' ? new Map() : base.approvalsForDrafts(tenant, ctx, ` and OriginatorID eq ${Number(user.internalKey)}`, [k.obj], { owner: user.internalKey })
  ]);
  const out = [];
  const open = [...approvals].filter(([, a]) => !['GENERATED', 'CANCELLED'].includes(base.mapApprovalStatus(a.Status)));
  const headMap = await base.readDraftHeaders(tenant, ctx, open.filter(([, a]) => !a._draft).map(([e]) => e));
  const heads = open.map(([e, a]) => a._draft || headMap.get(Number(e)) || null);
  for (const [idx, [draftEntry, a]] of open.entries()) {
    const st = base.mapApprovalStatus(a.Status);
    const d = heads[idx] || { DocEntry: draftEntry, DocDate: a.CreationDate };
    if (cardCode && d.CardCode && d.CardCode !== cardCode) continue;
    out.push({ ...base.summary('draft', d, st, a), kind });
  }
  docs.forEach((d) => out.push({ ...base.summary('doc', d, base.mapDocStatus(d)), kind, numAtCard: d.NumAtCard || '' }));
  return out.sort(base.byRecent);
}

/**
 * Linhas em aberto de solicitações de compra (insumo da cotação).
 * Uma única consulta SQL (SQLQueries em OPRQ/PRQ1) em vez de ler até 200 documentos inteiros pelo SL.
 * Se o SL não liberar essas tabelas para SQLQueries, cai na leitura via OData.
 */
const sqlQuery = require('../../core/sqlQuery');
const OPEN_PR_LINES = {
  code: 'PB_PR_OPEN_LINES', name: 'Portal B1 - linhas abertas de solicitacoes de compra',
  sql: 'SELECT T0."DocEntry", T0."DocNum", T0."DocDate", T0."ReqDate", T0."Requester", T0."ReqName", T0."BPLId", ' +
       'T1."LineNum", T1."ItemCode", T1."Dscription", T1."OpenQty", T1."unitMsr", T1."PQTReqDate", T1."WhsCode", T1."OcrCode", T1."FreeTxt", T1."Price" ' +
       'FROM "OPRQ" T0 INNER JOIN "PRQ1" T1 ON T0."DocEntry" = T1."DocEntry" ' +
       'WHERE T0."DocStatus" = \'O\' AND T0."CANCELED" = \'N\' AND T0."DocType" = \'I\' AND T1."LineStatus" = \'O\' AND T1."OpenQty" > 0 ' +
       'AND (:branch = 0 OR T0."BPLId" = :branch) ORDER BY T0."DocEntry" DESC, T1."LineNum"'
};
let sqlOpenLinesOff = false;

async function openRequestLines(tenant, ctx, opts = {}) {
  if (!sqlOpenLinesOff) {
    try {
      const { rows } = await sqlQuery.run(tenant, ctx, OPEN_PR_LINES, { branch: Number(opts.branch) || 0 }, 3000);
      return rows.map((r) => ({
        prEntry: r.DocEntry, prDocNum: r.DocNum, prLine: r.LineNum, docDate: d10(r.DocDate), requester: r.ReqName || r.Requester,
        branch: r.BPLId ?? null, itemCode: r.ItemCode, itemName: r.Dscription, uom: r.unitMsr || '', quantity: Number(r.OpenQty),
        requiredDate: d10(r.PQTReqDate || r.ReqDate), warehouse: r.WhsCode || '', costCenter: r.OcrCode || '', freeText: r.FreeTxt || '',
        estimatedPrice: r.Price ?? null
      }));
    } catch (e) {
      if (e.status === 401) throw e;
      sqlOpenLinesOff = e.status !== 504 && e.code !== 'NETWORK'; // demora ou queda não é tabela bloqueada
      console.error(`[compras] SQL de linhas abertas indisponível (${e.message}); usando leitura OData`);
    }
  }
  return openRequestLinesOData(tenant, ctx, opts);
}

async function openRequestLinesOData(tenant, ctx, { branch } = {}) {
  const f = [`DocumentStatus eq 'bost_Open'`, `Cancelled eq 'tNO'`, `DocType eq 'dDocument_Items'`];
  if (branch) f.push(`BPL_IDAssignedToInvoice eq ${Number(branch)}`);
  const docs = await sl.getAll(tenant, ctx.cookie,
    `/PurchaseRequests?$select=DocEntry,DocNum,DocDate,RequriedDate,Requester,RequesterName,BPL_IDAssignedToInvoice,Comments,DocumentLines&$filter=${f.join(' and ')}&$orderby=DocEntry desc`, 200);
  const out = [];
  docs.forEach((d) => (d.DocumentLines || []).forEach((l) => {
    if (l.LineStatus && l.LineStatus !== 'bost_Open') return;
    const open = l.RemainingOpenQuantity ?? l.Quantity;
    if (!(Number(open) > 0)) return;
    out.push({
      prEntry: d.DocEntry, prDocNum: d.DocNum, prLine: l.LineNum, docDate: d.DocDate, requester: d.RequesterName || d.Requester,
      branch: d.BPL_IDAssignedToInvoice ?? null, itemCode: l.ItemCode, itemName: l.ItemDescription, uom: l.UoMCode || l.MeasureUnit || '',
      quantity: Number(open), requiredDate: d10(l.RequiredDate || d.RequriedDate), warehouse: l.WarehouseCode || '',
      costCenter: l.CostingCode || '', freeText: l.FreeText || '', estimatedPrice: l.UnitPrice ?? null
    });
  }));
  return out;
}

/**
 * Histórico de preços de compra por item (mesa de consolidação): linhas de pedidos não cancelados desde `since`.
 * SQL (POR1/OPOR) quando liberado; senão OData dos pedidos mais recentes (limitado, para não pesar no SL).
 */
const PO_PRICE_HISTORY = {
  code: 'PB_PO_ITEM_PRICES', name: 'Portal B1 - historico de precos de compra por item',
  sql: 'SELECT T1."ItemCode", T0."CardCode", T0."CardName", T0."DocDate", T1."Price", T1."Quantity", T1."Currency" ' +
       'FROM "OPOR" T0 INNER JOIN "POR1" T1 ON T0."DocEntry" = T1."DocEntry" ' +
       'WHERE T0."CANCELED" = \'N\' AND T0."DocDate" >= :since AND T1."ItemCode" IS NOT NULL AND T1."Price" > 0 ' +
       'ORDER BY T0."DocDate" DESC'
};
let sqlPricesOff = false;

async function itemPriceHistory(tenant, ctx, { since } = {}) {
  const from = since || new Date(Date.now() - 365 * 864e5).toISOString().slice(0, 10);
  if (!sqlPricesOff) {
    try {
      const { rows } = await sqlQuery.run(tenant, ctx, PO_PRICE_HISTORY, { since: from }, 20000);
      return { mode: 'sql', rows: rows.map((r) => ({ itemCode: r.ItemCode, cardCode: r.CardCode, cardName: r.CardName, date: d10(r.DocDate),
        price: Number(r.Price), quantity: Number(r.Quantity), currency: r.Currency || '' })) };
    } catch (e) {
      if (e.status === 401) throw e;
      sqlPricesOff = e.status !== 504 && e.code !== 'NETWORK'; // demora ou queda não é tabela bloqueada
      console.error(`[compras] SQL de histórico de preços indisponível (${e.message}); usando leitura OData`);
    }
  }
  const docs = await sl.getAll(tenant, ctx.cookie,
    `/PurchaseOrders?$select=DocEntry,DocDate,CardCode,CardName,DocumentLines&$filter=Cancelled eq 'tNO' and DocDate ge '${q(from)}'&$orderby=DocEntry desc`, 300, 50);
  const rows = [];
  docs.forEach((d) => (d.DocumentLines || []).forEach((l) => {
    const price = Number(l.Price ?? l.UnitPrice);
    if (!l.ItemCode || !(price > 0)) return;
    rows.push({ itemCode: l.ItemCode, cardCode: d.CardCode, cardName: d.CardName, date: d10(d.DocDate), price, quantity: Number(l.Quantity), currency: l.Currency || '' });
  }));
  return { mode: 'odata', rows };
}

// ---------- Campos fiscais de linhas criadas sem vínculo de base ----------
/**
 * Linha criada sem copiar da solicitação (pasta de anexos inacessível, linha única por item) não herda os campos
 * fiscais, e o SAP preenche padrões que podem não existir (reforma tributária: CST de CBS "00").
 * Ordem (o de baixo ganha):
 *   1. linha da solicitação de origem: código de imposto, utilização, CFOP e CST/CBS/IBS;
 *   2. último pedido de compra do item (já aceito pelo SAP): CST/CBS/IBS/classificação; sem o item, o pedido mais recente;
 *   3. tenants.json → defaults.lineDefaults (nomes de campo do Service Layer), definido pelo administrador.
 */
const TAX_FIELD = /^(TaxCode|Usage|CFOPCode|CSTCode)$|^CST|CBS|IBS|ClassTrib/i;
const REFORM_FIELD = /^CST.*(CBS|IBS)|CBS|IBS|ClassTrib/i;
const pick = (line, re) => Object.fromEntries(Object.entries(line || {})
  .filter(([k, v]) => re.test(k) && v !== null && v !== undefined && v !== '' && typeof v !== 'object'));

async function prTaxFields(tenant, ctx, refs) {
  const out = new Map();
  const entries = [...new Set(refs.filter((r) => r && r.prEntry).map((r) => Number(r.prEntry)))];
  for (const e of entries) {
    try {
      const d = await sl.request(tenant, ctx.cookie, 'GET', `/PurchaseRequests(${e})?$select=DocumentLines`);
      // Da solicitação só código de imposto, utilização e CFOP: o CST de CBS/IBS da solicitação costuma vir "00" (inválido)
      (d.DocumentLines || []).forEach((l) => {
        const f = pick(l, TAX_FIELD);
        Object.keys(f).filter((k) => REFORM_FIELD.test(k)).forEach((k) => delete f[k]);
        // Unidade de medida da linha: sem ela, item com grupo de UM dá "specify a UoM code" (1470000315)
        if (Number.isInteger(l.UoMEntry) && l.UoMEntry > 0) f.UoMEntry = l.UoMEntry;
        out.set(`${e}:${l.LineNum}`, f);
      });
    } catch (err) {
      if (err.status === 401) throw err;
      console.warn(`[compras] campos fiscais da solicitação ${e} não lidos: ${err.message}`);
    }
  }
  return out;
}

/**
 * Unidade de medida de compra padrão do item, para linha sem base que ainda não tem UoMEntry
 * (item avulso, ou solicitação sem a informação). Item com grupo "Manual" (-1) não precisa.
 */
async function ensureUoM(tenant, ctx, lines) {
  const need = [...new Set(lines.filter((l) => l && l.ItemCode && !l.BaseType && l.UoMEntry === undefined).map((l) => l.ItemCode))];
  if (!need.length) return lines;
  const uom = new Map();
  for (const code of need) {
    try {
      const it = await sl.request(tenant, ctx.cookie, 'GET', `/Items('${encodeURIComponent(String(code).replace(/'/g, "''"))}')?$select=UoMGroupEntry,DefaultPurchasingUoMEntry`);
      if (it && Number(it.UoMGroupEntry) > 0 && Number(it.DefaultPurchasingUoMEntry) > 0) uom.set(code, Number(it.DefaultPurchasingUoMEntry));
    } catch (err) {
      if (err.status === 401) throw err;
      console.warn(`[compras] unidade de compra do item ${code} não lida: ${err.message}`);
    }
  }
  lines.forEach((l) => { if (l && !l.BaseType && l.UoMEntry === undefined && uom.has(l.ItemCode)) l.UoMEntry = uom.get(l.ItemCode); });
  return lines;
}

/** Campos da reforma tributária do último pedido de compra aceito: por item, e o mais recente como reserva. */
async function lastPoReformFields(tenant, ctx) {
  try {
    const docs = await sl.getAll(tenant, ctx.cookie,
      "/PurchaseOrders?$select=DocEntry,DocumentLines&$filter=Cancelled eq 'tNO'&$orderby=DocEntry desc", 30, 10);
    const byItem = new Map();
    let any = null;
    docs.forEach((d) => (d.DocumentLines || []).forEach((l) => {
      const f = pick(l, REFORM_FIELD);
      if (!Object.keys(f).length) return;
      if (!any) any = f;
      if (l.ItemCode && !byItem.has(l.ItemCode)) byItem.set(l.ItemCode, f);
    }));
    return { byItem, any: any || {}, count: byItem.size };
  } catch (err) {
    if (err.status === 401) throw err;
    console.warn(`[compras] campos fiscais do último pedido não lidos: ${err.message}`);
    return { byItem: new Map(), any: {}, count: 0 };
  }
}

async function taxContext(tenant, ctx, refs) {
  return { pr: await prTaxFields(tenant, ctx, refs), po: await lastPoReformFields(tenant, ctx) };
}

/** Linha sem base: solicitação < último pedido do item < padrões da empresa; campos da linha sempre valem. */
function withTax(tenant, tc, ref, line) {
  const defaults = ((tenant && tenant.defaults) || {}).lineDefaults || {};
  const fromPr = ref && ref.prEntry ? tc.pr.get(`${Number(ref.prEntry)}:${Number(ref.prLine)}`) || {} : {};
  const fromPo = tc.po.byItem.get(line.ItemCode) || tc.po.any;
  const clean = Object.fromEntries(Object.entries(line).filter(([, v]) => v !== undefined));
  const out = { ...fromPr, ...fromPo, ...defaults, ...clean };
  const src = Object.keys(defaults).some((k) => REFORM_FIELD.test(k)) ? 'padrão da empresa'
    : Object.keys(fromPo).length ? (tc.po.byItem.has(line.ItemCode) ? 'último pedido do item' : 'pedido mais recente') : 'nenhuma (padrão do SAP)';
  Object.defineProperty(out, '_taxSource', { value: src, enumerable: false });
  Object.defineProperty(out, '_poCount', { value: tc.po.count, enumerable: false });
  return out;
}

/** Texto curto dos campos fiscais enviados, para a mensagem de erro (o usuário não precisa abrir o log). */
function taxSummary(lines) {
  const l = lines[0] || {};
  const f = pick(l, REFORM_FIELD);
  const vals = Object.keys(f).length ? Object.entries(f).map(([k, v]) => `${k}=${v}`).join(', ') : 'nenhum campo da reforma enviado';
  return `campos fiscais enviados: ${vals}; origem: ${l._taxSource || '-'}; pedidos lidos com CST: ${l._poCount ?? '-'}`;
}
/**
 * Cria o documento; se o SAP recusar um campo da reforma com "Linked value XX does not exist" (o SAP preenche um
 * padrão que não existe na tabela, ex.: CST de CBS "00"), tenta de novo mandando esse campo vazio e depois nulo.
 * Sem sucesso, o erro diz o que foi enviado (o usuário não precisa abrir o log).
 */
async function createWithTaxInfo(tenant, ctx, kind, body, match) {
  const attempts = [undefined, '', null];
  let lastErr = null;
  let cur = body;
  for (const blank of attempts) {
    try {
      const r = await base.createDocument(tenant, ctx, kind, cur, match);
      if (blank !== undefined) console.warn(`[compras] ${kind}: SAP aceitou campos da reforma ${blank === '' ? 'vazios' : 'nulos'} (${lastErr && lastErr.message})`);
      return r;
    } catch (e) {
      lastErr = e;
      const m = /\[DocumentLines\.(\w+)\].*Linked value/i.exec(e.message || '');
      if (!m || !REFORM_FIELD.test(m[1])) break;
      // todos os campos da reforma do mesmo tipo (CBS e IBS) vão juntos, vazios ou nulos
      const fields = new Set([m[1], ...Object.keys(pick(cur.DocumentLines[0], REFORM_FIELD))]);
      if (/CBS/i.test(m[1])) fields.add(m[1].replace(/CBS/i, 'IBS'));
      const next = attempts[attempts.indexOf(blank) + 1];
      if (next === undefined) break;
      cur = { ...cur, DocumentLines: cur.DocumentLines.map((l) => {
        const c = Object.assign(Object.create(Object.getPrototypeOf(l)), l);
        Object.defineProperty(c, '_taxSource', { value: l._taxSource, enumerable: false });
        Object.defineProperty(c, '_poCount', { value: l._poCount, enumerable: false });
        fields.forEach((f) => { c[f] = next; });
        return c;
      }) };
    }
  }
  if (/CST|CBS|IBS|Linked value/i.test(lastErr.message)) {
    lastErr.message = `${lastErr.message} (${taxSummary(body.DocumentLines)}; tentado também vazio e nulo). ` +
      'O CST de CBS/IBS da reforma tributária não está parametrizado no SAP desta empresa: peça ao consultor fiscal para cadastrar os CST de CBS/IBS ou informe o padrão em tenants.json (defaults.lineDefaults).';
  }
  throw lastErr;
}

// ---------- Oferta de compra (cotação) ----------
/**
 * Cria a Oferta de compra de um fornecedor. Linhas vindas de solicitação usam BaseType/BaseEntry/BaseLine
 * (vínculo nativo OPRQ -> OPQT). Preço 0 até o fornecedor responder.
 */
async function createQuotation(tenant, ctx, p) {
  const series = p.branch ? await base.seriesForBranch(tenant, ctx, Number(p.branch), 'pq') : undefined;
  const plain = (l) => ({
    ItemCode: l.itemCode, Quantity: Number(l.quantity), UnitPrice: 0, RequiredDate: l.requiredDate || p.requiredDate,
    WarehouseCode: l.warehouse || undefined, CostingCode: l.costCenter || undefined,
    FreeText: (l.prEntry ? [`Solic. ${l.prDocNum || l.prEntry}`, l.freeText].filter(Boolean).join(' - ') : l.freeText || '').slice(0, 100) || undefined
  });
  const taxMap = p.unlinked ? await taxContext(tenant, ctx, p.lines) : null;
  const body = {
    CardCode: p.cardCode,
    DocDate: today(),
    RequriedDate: p.requiredDate,
    DocDueDate: p.validUntil, // na oferta de compra, "Válido até"
    BPL_IDAssignedToInvoice: p.branch ? Number(p.branch) : undefined,
    Series: series,
    Comments: String(p.comments || '').slice(0, 254) || undefined,
    DocumentLines: p.lines.map((l) => (p.unlinked ? withTax(tenant, taxMap, l, plain(l)) : l.prEntry ? {
      BaseType: Number(KINDS.pr.obj), BaseEntry: Number(l.prEntry), BaseLine: Number(l.prLine),
      Quantity: Number(l.quantity), UnitPrice: 0, RequiredDate: l.requiredDate || undefined
    } : {
      ItemCode: l.itemCode, Quantity: Number(l.quantity), UnitPrice: 0, RequiredDate: l.requiredDate || p.requiredDate,
      WarehouseCode: l.warehouse || undefined, CostingCode: l.costCenter || undefined, FreeText: l.freeText || undefined
    }))
  };
  await ensureUoM(tenant, ctx, body.DocumentLines);
  // p.unlinked: sem vínculo com a solicitação (pasta de anexos do SAP inacessível, 131-102); origem no texto da linha
  if (p.unlinked) console.warn('[compras] oferta sem vínculo, campos fiscais por linha:', JSON.stringify(body.DocumentLines.map((l) => pick(l, TAX_FIELD))));
  return (p.unlinked ? createWithTaxInfo : base.createDocument)(tenant, ctx, 'pq', body, (d) => d.CardCode === p.cardCode);
}

/** Grava a resposta do fornecedor na Oferta de compra (preço, entrega, validade, condições). */
async function writeQuotationAnswer(tenant, ctx, pqEntry, a) {
  const terms = [
    a.paymentTerms && `Cond. pagto: ${a.paymentTerms}`,
    a.freight && `Frete: ${a.freight}`,
    a.notes && `Obs.: ${a.notes}`
  ].filter(Boolean).join(' | ');
  await sl.request(tenant, ctx.cookie, 'PATCH', `/PurchaseQuotations(${Number(pqEntry)})`, {
    DocDueDate: a.validUntil || undefined,
    NumAtCard: a.proposalRef ? String(a.proposalRef).slice(0, 100) : undefined,
    Comments: [a.comments, terms].filter(Boolean).join(' — ').slice(0, 254) || undefined,
    DocumentLines: a.lines.map((l) => ({
      LineNum: Number(l.lineNum),
      UnitPrice: l.quoted ? Number(l.unitPrice) : 0,
      ShipDate: l.quoted && l.deliveryDate ? l.deliveryDate : undefined,
      FreeText: (l.quoted ? (l.notes || '') : `NÃO COTADO${l.notes ? ` - ${l.notes}` : ''}`).slice(0, 100) || undefined
    }))
  });
}

async function closeDoc(tenant, ctx, kind, entry) {
  await sl.request(tenant, ctx.cookie, 'POST', `/${KINDS[kind].coll}(${Number(entry)})/Close`);
}
async function cancelDoc(tenant, ctx, kind, entry) {
  await sl.request(tenant, ctx.cookie, 'POST', `/${KINDS[kind].coll}(${Number(entry)})/Cancel`);
}

/**
 * Baixa linhas de uma solicitação atendidas por um pedido consolidado em "linha única por item"
 * (sem vínculo de base, o B1 não baixa sozinho). Todas as linhas abertas da solicitação: ação nativa Close.
 * Só algumas: PATCH com LineStatus = bost_Close nas linhas.
 */
async function closeRequestLines(tenant, ctx, prEntry, lineNums, { all = false } = {}) {
  if (all) return sl.request(tenant, ctx.cookie, 'POST', `/PurchaseRequests(${Number(prEntry)})/Close`);
  return sl.request(tenant, ctx.cookie, 'PATCH', `/PurchaseRequests(${Number(prEntry)})`, {
    DocumentLines: lineNums.map((n) => ({ LineNum: Number(n), LineStatus: 'bost_Close' }))
  });
}

// ---------- Pedido de compra ----------
/**
 * Pedido de compra. Linha com baseEntry = cópia nativa da oferta vencedora (preço/condições vêm da oferta).
 * Linha com agreementNo = consumo do contrato guarda-chuva.
 */
async function createPurchaseOrder(tenant, ctx, user, p) {
  const series = p.branch ? await base.seriesForBranch(tenant, ctx, Number(p.branch), 'po') : undefined;
  const plainLines = p.lines.filter((l) => !l.baseEntry);
  const taxMap = plainLines.length ? await taxContext(tenant, ctx, plainLines.map((l) => l.taxFrom)) : null;
  const body = {
    CardCode: p.cardCode,
    DocDate: today(),
    DocDueDate: p.dueDate,
    BPL_IDAssignedToInvoice: p.branch ? Number(p.branch) : undefined,
    Series: series,
    NumAtCard: p.numAtCard || undefined,
    Comments: String(p.comments || '').slice(0, 254) || undefined,
    AttachmentEntry: p.attachmentEntry || undefined,
    DocumentLines: p.lines.map((l) => (l.baseEntry ? {
      BaseType: Number(KINDS[l.baseKind || 'pq'].obj), BaseEntry: Number(l.baseEntry), BaseLine: Number(l.baseLine),
      Quantity: l.quantity ? Number(l.quantity) : undefined, ShipDate: l.shipDate || undefined,
      // Da solicitação (mesa de consolidação) o preço vem do comprador; da oferta, vale o preço da oferta
      ...(l.baseKind === 'pr' && l.unitPrice !== undefined && l.unitPrice !== null && l.unitPrice !== '' ? { UnitPrice: Number(l.unitPrice) } : {}),
      // Pedido consolidado consumindo contrato guarda-chuva: vínculo com a solicitação + com o contrato
      ...(l.agreementNo ? { AgreementNo: Number(l.agreementNo), AgreementRowNumber: l.agreementLine !== undefined && l.agreementLine !== null ? Number(l.agreementLine) : undefined } : {})
    } : withTax(tenant, taxMap, l.taxFrom, {
      ItemCode: l.itemCode,
      Quantity: Number(l.quantity),
      UnitPrice: l.unitPrice !== undefined && l.unitPrice !== null && l.unitPrice !== '' ? Number(l.unitPrice) : undefined,
      ShipDate: l.shipDate || p.dueDate,
      WarehouseCode: l.warehouse || undefined,
      CostingCode: l.costCenter || undefined,
      FreeText: l.freeText || undefined,
      AgreementNo: l.agreementNo ? Number(l.agreementNo) : undefined,
      AgreementRowNumber: l.agreementNo && l.agreementLine !== undefined && l.agreementLine !== null ? Number(l.agreementLine) : undefined
    })))
  };
  await ensureUoM(tenant, ctx, body.DocumentLines);
  return (taxMap ? createWithTaxInfo : base.createDocument)(tenant, ctx, 'po', body, (d) => d.CardCode === p.cardCode);
}

// ---------- Recebimento de mercadorias (OPDN) ----------
/** Pedido com as linhas ainda a receber + controle de lote/série de cada item. */
async function poForReceipt(tenant, ctx, entry) {
  const d = await sl.request(tenant, ctx.cookie, 'GET', `/PurchaseOrders(${Number(entry)})`);
  const lines = (d.DocumentLines || []).filter((l) => (l.LineStatus || 'bost_Open') === 'bost_Open')
    .map((l) => ({
      lineNum: l.LineNum, itemCode: l.ItemCode, itemName: l.ItemDescription, uom: l.UoMCode || l.MeasureUnit || '',
      ordered: Number(l.Quantity) || 0, open: Number(l.RemainingOpenQuantity ?? l.Quantity) || 0,
      unitPrice: l.UnitPrice ?? l.Price, warehouse: l.WarehouseCode || '', shipDate: d10(l.ShipDate), cfop: l.CFOPCode || '', usage: l.Usage ?? null
    })).filter((l) => l.open > 0);
  const codes = [...new Set(lines.map((l) => l.itemCode).filter(Boolean))];
  const flags = new Map();
  for (let i = 0; i < codes.length; i += 20) {
    const f = codes.slice(i, i + 20).map((c) => `ItemCode eq '${enc(q(c))}'`).join(' or ');
    try {
      const r = await sl.request(tenant, ctx.cookie, 'GET', `/Items?$select=ItemCode,ManageBatchNumbers,ManageSerialNumbers&$filter=${f}`);
      (r.value || []).forEach((it) => flags.set(it.ItemCode, { batch: it.ManageBatchNumbers === 'tYES', serial: it.ManageSerialNumbers === 'tYES' }));
    } catch (_) { /* sem leitura de itens: segue sem controle de lote */ }
  }
  lines.forEach((l) => Object.assign(l, flags.get(l.itemCode) || { batch: false, serial: false })); const uf = await receiptUf(tenant, ctx, d);
  return {
    entry: d.DocEntry, docNum: d.DocNum, cardCode: d.CardCode, cardName: d.CardName, docDate: d10(d.DocDate), dueDate: d10(d.DocDueDate),
    branch: d.BPL_IDAssignedToInvoice ?? null, status: base.mapDocStatus(d), numAtCard: d.NumAtCard || '', lines, ufVendor: uf.vendor, ufBranch: uf.own
  };
}

/** UF do fornecedor e da filial que recebe: define CFOP de entrada dentro/fora do estado. */
async function receiptUf(tenant, ctx, d) {
  const ax = d.AddressExtension || {};
  let vendor = ax.BillToState || '';
  let own = ax.ShipToState || '';
  if (d.BPL_IDAssignedToInvoice != null) {
    try { const b = await sl.request(tenant, ctx.cookie, 'GET', `/BusinessPlaces(${Number(d.BPL_IDAssignedToInvoice)})`); if (b && b.State) own = b.State; } catch (_) { /* usa endereco do pedido */ }
  }
  if (!vendor) {
    try {
      const bp = await sl.request(tenant, ctx.cookie, 'GET', `/BusinessPartners('${enc(q(d.CardCode))}')?$select=BPAddresses`);
      const a = bp.BPAddresses || []; const x = a.find((z) => z.AddressType === 'bo_BillTo') || a[0];
      if (x && x.State) vendor = x.State;
    } catch (_) { /* sem leitura do PN */ }
  }
  return { vendor: String(vendor).trim().toUpperCase(), own: String(own).trim().toUpperCase() };
}

/** Recebimento copiado do pedido (BaseType 22): quantidades, depósito e lotes. Aprovação nativa se houver. */
async function createGoodsReceipt(tenant, ctx, user, p) {
  const series = p.branch ? await base.seriesForBranch(tenant, ctx, Number(p.branch), 'gr') : undefined;
  const body = {
    CardCode: p.cardCode,
    DocDate: p.date,
    DocDueDate: p.date,
    TaxDate: p.date,
    BPL_IDAssignedToInvoice: p.branch ? Number(p.branch) : undefined,
    Series: series,
    NumAtCard: p.numAtCard || undefined,
    Comments: String(p.comments || '').slice(0, 254) || undefined,
    AttachmentEntry: p.attachmentEntry || undefined,
    // Sequência de NF (localização Brasil): -2 = Externo, com nº/série/modelo da NF do fornecedor
    ...(p.nf ? {
      SequenceCode: p.nf.sequenceCode, SequenceSerial: p.nf.serial,
      ...(p.nf.series ? { SeriesString: String(p.nf.series) } : {}),
      ...(p.nf.model ? { SequenceModel: String(p.nf.model) } : {})
    } : {}),
    DocumentLines: p.lines.map((l) => ({
      BaseType: 22, BaseEntry: Number(p.poEntry), BaseLine: Number(l.lineNum),
      Quantity: Number(l.quantity),
      WarehouseCode: l.warehouse || undefined,
      ...(l.cfop ? { CFOPCode: l.cfop } : {}), ...(l.usage != null ? { Usage: l.usage } : {}), BatchNumbers: l.batch ? [{ BatchNumber: String(l.batch).slice(0, 36), Quantity: Number(l.quantity), ExpiryDate: l.expiry || undefined }] : undefined
    }))
  };
  return base.createDocument(tenant, ctx, 'gr', body, (d) => d.CardCode === p.cardCode);
}

// ---------- Contrato guarda-chuva (BlanketAgreements / OOAT) ----------
const AG_STATUS = { asApproved: 'ACTIVE', asOnHold: 'ONHOLD', asDraft: 'DRAFT', asTerminated: 'TERMINATED', asCancelled: 'CANCELLED' };
const AG_STATUS_B1 = Object.fromEntries(Object.entries(AG_STATUS).map(([k, v]) => [v, k]));

function mapAgreement(a, withLines) {
  const lines = (a.BlanketAgreements_ItemsLines || []).map((l) => {
    const planned = Number(l.PlannedQuantity) || 0;
    const used = Number(l.CumulativeQuantity) || 0;
    const plannedAmount = Number(l.PlannedAmountLC) || (planned * (Number(l.UnitPrice) || 0));
    const usedAmount = Number(l.CumulativeAmountLC) || 0;
    return {
      lineNum: l.AgreementRowNumber ?? l.LineNum ?? null,
      itemCode: l.ItemNo || '', itemName: l.ItemDescription || '', uom: l.UoMCode || l.InventoryUoM || '',
      plannedQty: planned, usedQty: used, openQty: Math.max(planned - used, 0),
      unitPrice: l.UnitPrice ?? null, plannedAmount, usedAmount
    };
  });
  const plannedAmount = lines.reduce((s, l) => s + l.plannedAmount, 0);
  const usedAmount = lines.reduce((s, l) => s + l.usedAmount, 0);
  return {
    agreementNo: a.AgreementNo,
    cardCode: a.BPCode, cardName: a.BPName,
    startDate: d10(a.StartDate), endDate: d10(a.EndDate), signingDate: d10(a.SigningDate),
    description: a.Description || '', remarks: a.Remarks || '',
    method: a.AgreementMethod === 'amMonetary' ? 'monetary' : 'item',
    type: a.AgreementType === 'atSpecific' ? 'specific' : 'general',
    status: AG_STATUS[a.Status] || a.Status,
    plannedAmount, usedAmount,
    consumption: plannedAmount ? Math.round((usedAmount / plannedAmount) * 1000) / 10 : null,
    lines: withLines ? lines : undefined
  };
}

async function listAgreements(tenant, ctx, { cardCode, activeOnly } = {}) {
  const f = [];
  if (cardCode) f.push(`BPCode eq '${enc(q(cardCode))}'`);
  if (activeOnly) f.push(`Status eq 'asApproved' and EndDate ge '${today()}'`);
  const filter = f.length ? `&$filter=${f.join(' and ')}` : '';
  const rows = await sl.getAll(tenant, ctx.cookie, `/BlanketAgreements?$orderby=AgreementNo desc${filter}`, 300);
  return rows.map((a) => mapAgreement(a, !!activeOnly));
}

async function getAgreement(tenant, ctx, no) {
  return mapAgreement(await sl.request(tenant, ctx.cookie, 'GET', `/BlanketAgreements(${Number(no)})`), true);
}

async function createAgreement(tenant, ctx, p) {
  const monetary = p.method === 'monetary';
  const r = await sl.request(tenant, ctx.cookie, 'POST', '/BlanketAgreements', {
    BPCode: p.cardCode,
    StartDate: p.startDate,
    EndDate: p.endDate,
    SigningDate: p.signingDate || undefined,
    Description: String(p.description || '').slice(0, 254),
    Remarks: p.remarks || undefined,
    AgreementMethod: monetary ? 'amMonetary' : 'amItem',
    AgreementType: 'atGeneral',
    Status: p.status === 'DRAFT' ? 'asDraft' : 'asApproved',
    BlanketAgreements_ItemsLines: p.lines.map((l) => (monetary ? {
      ItemNo: l.itemCode || undefined, PlannedAmountLC: Number(l.plannedAmount)
    } : {
      ItemNo: l.itemCode, PlannedQuantity: Number(l.plannedQty), UnitPrice: Number(l.unitPrice)
    }))
  });
  return { agreementNo: r.AgreementNo };
}

async function setAgreementStatus(tenant, ctx, no, status) {
  await sl.request(tenant, ctx.cookie, 'PATCH', `/BlanketAgreements(${Number(no)})`, { Status: AG_STATUS_B1[status] });
}

module.exports = {
  vendorContact, listDocs, countOpen, ordersForYear, openRequestLines, itemPriceHistory, closeRequestLines,
  createQuotation, writeQuotationAnswer, closeDoc, cancelDoc,
  createPurchaseOrder, poForReceipt, createGoodsReceipt,
  listAgreements, getAgreement, createAgreement, setAgreementStatus
};
