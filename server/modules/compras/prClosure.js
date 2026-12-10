'use strict';
/**
 * Baixa de solicitações de compra atendidas por documentos SEM vínculo de base (o B1 não baixa sozinho):
 *  - pedido consolidado em "linha única por item";
 *  - oferta/pedido gerados sem copiar da solicitação porque a pasta de anexos do SAP não está acessível (131-102).
 * Documento retido para aprovação: as linhas ficam reservadas (data/consolidation/<empresa>/<rascunho>.json)
 * e só são encerradas quando o rascunho vira documento; reprovado/cancelado libera.
 */
const store = require('../../core/store');

const COLL = 'consolidation';

/** Erro do SAP quando a pasta de anexos não está definida/acessível e o documento base tem anexo. */
const isAttachmentFolderError = (e) => /131-102|attachments folder|pasta de anexos/i.test(String((e && e.message) || ''));

function createClosure(b1) {
  async function closeSources(tenant, ctx, sources) {
    const open = await b1.openRequestLines(tenant, ctx, {});
    const errors = [];
    const byPr = new Map();
    sources.forEach((x) => { if (!byPr.has(x.prEntry)) byPr.set(x.prEntry, []); byPr.get(x.prEntry).push(Number(x.prLine)); });
    for (const [prEntry, lineNums] of byPr) {
      const stillOpen = open.filter((l) => Number(l.prEntry) === Number(prEntry)).map((l) => Number(l.prLine));
      const toClose = lineNums.filter((n) => stillOpen.includes(n));
      if (!toClose.length) continue;
      const all = stillOpen.every((n) => toClose.includes(n));
      try {
        await b1.closeRequestLines(tenant, ctx, prEntry, toClose, { all });
      } catch (e) {
        const num = (sources.find((x) => Number(x.prEntry) === Number(prEntry)) || {}).prDocNum || prEntry;
        errors.push(`Solicitação ${num}: não foi possível baixar no SAP (${e.message}). Encerre a linha manualmente.`);
      }
    }
    return errors;
  }

  function reserve(tenant, draftEntry, sources, extra = {}) {
    store.put(COLL, tenant.id, draftEntry, { draftEntry, status: 'PENDING', sources, createdAt: new Date().toISOString(), ...extra });
  }

  /** Documento gerado: baixa já. Rascunho em aprovação: reserva. Devolve os erros de baixa (se houver). */
  async function settle(tenant, ctx, result, sources, extra = {}) {
    if (result.source === 'draft') { reserve(tenant, result.entry, sources, extra); return []; }
    return closeSources(tenant, ctx, sources);
  }

  /** Confere os rascunhos reservados; devolve Map "prEntry:prLine" -> rascunho ainda pendente. */
  async function reconcile(tenant, ctx, onEvent) {
    for (const rec of store.list(COLL, tenant.id).filter((x) => x.status === 'PENDING')) {
      let st = null;
      try { st = (await b1.getRequest(tenant, ctx, 'draft', rec.draftEntry, 'po')).status; } catch (e) { if (e.status === 404) st = 'CANCELLED'; }
      if (st === 'GENERATED') {
        rec.closeErrors = await closeSources(tenant, ctx, rec.sources);
        rec.status = 'DONE';
      } else if (['REJECTED', 'CANCELLED'].includes(st)) {
        rec.status = 'DROPPED';
      } else continue;
      rec.updatedAt = new Date().toISOString();
      store.put(COLL, tenant.id, rec.draftEntry, rec);
      if (onEvent) onEvent(rec);
    }
    return reserved(tenant);
  }

  return { closeSources, reserve, settle, reconcile };
}

function reserved(tenant) {
  const out = new Map();
  store.list(COLL, tenant.id).filter((x) => x.status === 'PENDING')
    .forEach((x) => x.sources.forEach((l) => out.set(`${l.prEntry}:${l.prLine}`, x.draftEntry)));
  return out;
}

module.exports = { createClosure, reserved, isAttachmentFolderError, COLL };
