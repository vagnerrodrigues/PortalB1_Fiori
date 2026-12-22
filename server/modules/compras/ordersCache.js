'use strict';
/**
 * Cache compartilhado dos pedidos de compra por ano (cabeçalho): alimenta o painel inicial e os Indicadores.
 * - Uma única leitura ao SAP serve a todos os usuários da empresa (antes, cada tela e cada usuário relia o ano inteiro).
 * - Leituras simultâneas do mesmo ano viram uma só (não enfileira no Service Layer).
 * - "Stale-while-revalidate": passado o prazo, devolve na hora o dado anterior e atualiza em segundo plano.
 * - O último valor fica em data/orders-cache/<empresa>/<ano>.json: a primeira abertura depois de reiniciar também é imediata.
 * - Gravação pelo portal marca como vencido (não apaga): a tela abre com o dado anterior e relê por trás.
 * - Ano anterior muda pouco: prazo bem maior.
 */
const FRESH_CURRENT = 10 * 60e3;
const FRESH_PAST = 6 * 3600e3;
const MAX_STALE = 24 * 3600e3;
const disk = require('../../core/store');
const COLL = 'orders-cache';
const store = new Map();
const gens = new Map(); // empresa -> nº da última gravação; leitura iniciada antes dela já nasce vencida
const genOf = (tenantId) => gens.get(tenantId) || 0;
const inflight = new Map();

function peek(key, tenant, year) {
  if (!store.has(key)) {
    try {
      const saved = disk.get(COLL, tenant.id, year);
      // confere o banco: a mesma empresa pode ter sido apontada para outra base (homologação x produção)
      if (saved && saved.db === tenant.companyDB && saved.url === tenant.serviceLayerUrl && Array.isArray(saved.value)) store.set(key, { at: saved.at, value: saved.value, gen: genOf(tenant.id) ? -2 : -1 });
    } catch (e) { console.warn(`[pedidos] cópia salva ilegível: ${e.message}`); }
  }
  return store.get(key);
}

function load(key, fetcher, tenant, year) {
  if (inflight.has(key)) return inflight.get(key);
  const gen = genOf(tenant.id);
  const p = Promise.resolve().then(fetcher).then((value) => {
    const at = Date.now();
    store.set(key, { at, value, gen });
    try { disk.put(COLL, tenant.id, year, { at, db: tenant.companyDB, url: tenant.serviceLayerUrl, value }); } catch (e) { console.warn(`[pedidos] cópia não salva: ${e.message}`); }
    return value;
  })
    .finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

/** @param {{tenant, ctx, b1, year:number, force?:boolean}} o */
async function get({ tenant, ctx, b1, year, force = false }) {
  const key = `${tenant.id}:${year}`;
  const fresh = year < new Date().getFullYear() ? FRESH_PAST : FRESH_CURRENT;
  const hit = peek(key, tenant, year);
  const fetcher = () => b1.ordersForYear(tenant, ctx, year);
  if (hit && !force) {
    const age = Date.now() - hit.at;
    if (age < fresh && (hit.gen === genOf(tenant.id) || hit.gen === -1)) return hit.value;
    if (age < MAX_STALE) { load(key, fetcher, tenant, year).catch((e) => console.error('[pedidos] atualização em segundo plano falhou:', e.message)); return hit.value; }
  }
  return load(key, fetcher, tenant, year);
}

/** Gravou algo: o que está guardado continua servindo de imediato, mas a próxima leitura atualiza por trás. */
const clear = (tenantId) => {
  gens.set(tenantId, genOf(tenantId) + 1);
  for (const [k, v] of store) if (k.startsWith(`${tenantId}:`)) v.gen = -2;
};
/** Há atualização em andamento: quem calcula em cima dos pedidos não deve guardar o resultado. */
const updating = (tenantId) => [...inflight.keys()].some((k) => k.startsWith(`${tenantId}:`));

module.exports = { get, clear, updating };
