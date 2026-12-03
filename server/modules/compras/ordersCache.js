'use strict';
/**
 * Cache compartilhado dos pedidos de compra por ano (cabeçalho): alimenta o painel inicial e os Indicadores.
 * - Uma única leitura ao SAP serve a todos os usuários da empresa (antes, cada tela e cada usuário relia o ano inteiro).
 * - Leituras simultâneas do mesmo ano viram uma só (não enfileira no Service Layer).
 * - "Stale-while-revalidate": passado o prazo, devolve na hora o dado anterior e atualiza em segundo plano.
 * - Ano anterior muda pouco: prazo bem maior.
 */
const FRESH_CURRENT = 10 * 60e3;
const FRESH_PAST = 6 * 3600e3;
const MAX_STALE = 24 * 3600e3;
const store = new Map();
const inflight = new Map();

function load(key, fetcher) {
  if (inflight.has(key)) return inflight.get(key);
  const p = Promise.resolve().then(fetcher).then((value) => { store.set(key, { at: Date.now(), value }); return value; })
    .finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

/** @param {{tenant, ctx, b1, year:number, force?:boolean}} o */
async function get({ tenant, ctx, b1, year, force = false }) {
  const key = `${tenant.id}:${year}`;
  const fresh = year < new Date().getFullYear() ? FRESH_PAST : FRESH_CURRENT;
  const hit = store.get(key);
  const fetcher = () => b1.ordersForYear(tenant, ctx, year);
  if (hit && !force) {
    const age = Date.now() - hit.at;
    if (age < fresh) return hit.value;
    if (age < MAX_STALE) { load(key, fetcher).catch((e) => console.error('[pedidos] atualização em segundo plano falhou:', e.message)); return hit.value; }
  }
  return load(key, fetcher);
}

const clear = (tenantId) => { for (const k of store.keys()) if (k.startsWith(`${tenantId}:`)) store.delete(k); };

module.exports = { get, clear };
