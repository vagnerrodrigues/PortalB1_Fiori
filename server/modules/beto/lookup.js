'use strict';
/**
 * BETO — busca de fornecedor e item para o assistente de pedido.
 * Procura primeiro no espelho local (ignora acento e maiúsculas, responde na hora). Só vai ao SAP quando o espelho não tem:
 * no HANA o "contains" do Service Layer diferencia maiúsculas, então "embraer" não acha "EMBRAER" sem tentar as variações.
 */
const match = require('./match');
const ins = require('./insights');
const learning = require('./learning');

function variants(term) {
  const t = String(term || '').trim().slice(0, 50);
  return [...new Set([t.toUpperCase(), t.toLowerCase().replace(/(^|\s)\S/g, (c) => c.toUpperCase()), t])].filter(Boolean);
}
async function live(fn, term) {
  for (const v of variants(term)) { const r = await fn(v); if (r.length) return r; }
  return [];
}

/** b1Vendors/b1Items: consultas do módulo Compras já ligadas à sessão do usuário (somente leitura). */
function create({ repo, b1Vendors, b1Items, today = new Date() }) {
  let vend, itm;
  const vendors = () => vend || (vend = repo.wh('SELECT card_code, card_name FROM wh_vendor WHERE tenant_id = ? AND active = 1').map((v) => ({ cardCode: v.card_code, cardName: v.card_name || v.card_code })));
  const items = () => itm || (itm = repo.wh('SELECT item_code, item_name FROM wh_item WHERE tenant_id = ? AND purchase = 1 AND active = 1').map((i) => ({ itemCode: i.item_code, itemName: i.item_name || i.item_code })));
  return {
    async vendors(term) {
      const al = learning.alias(repo, 'vendor_alias', term); // vocabulário aprovado vem antes da busca
      if (al) return [{ cardCode: al.code, cardName: al.name, learned: al.term }];
      const hit = match.contains(vendors(), term, (v) => v.cardCode, (v) => v.cardName);
      return hit.length ? hit : live(b1Vendors, term);
    },
    nearVendors: (term) => match.near(vendors(), term, (v) => v.cardName),
    async items(term) {
      const hit = match.contains(items(), term, (i) => i.itemCode, (i) => i.itemName);
      return hit.length ? hit : live(b1Items, term);
    },
    aliasItem(desc) { const al = learning.alias(repo, 'item_alias', desc); return al ? { itemCode: al.code, itemName: al.name } : null; },
    rulesFor: (itemCode) => learning.rulesFor(repo, itemCode),
    violations: (cardCode, codes) => learning.violations(repo, cardCode, codes),
    /** unidade de compra vem do cadastro do SAP; se falhar, a tela de pedido resolve */
    async uom(itemCode) {
      try { const i = (await b1Items(itemCode)).find((x) => x.itemCode === itemCode); return (i && i.uom) || null; } catch (e) { if (e.status === 401) throw e; return null; }
    },
    lastPrice: (itemCode, cardCode) => ins.lastPrice(repo, itemCode, cardCode),
    vendorsForItems: (codes) => ins.vendorsForItems(repo, codes, today),
    recentVendors: () => ins.recentVendors(repo, today),
    opening: () => ({ requests: ins.openRequests(repo, today).length, consolidable: ins.consolidable(repo).length })
  };
}

module.exports = { create, variants };
