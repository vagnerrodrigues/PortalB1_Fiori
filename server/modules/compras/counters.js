'use strict';
/**
 * Contadores da tela inicial sem espera: devolve o último valor conhecido na hora e relê o SAP por trás.
 * O último valor fica em data/counters/<empresa>/<usuário>.json, então a primeira abertura do dia (ou depois
 * de reiniciar o portal) também é imediata.
 *
 * Enquanto a leitura não termina a resposta leva "_pending" com o que falta; a tela já sabe perguntar de novo.
 * Perguntar de novo NÃO inicia outra leitura: há no máximo uma por usuário.
 */
const store = require('../../core/store');

const COLL = 'counters';
const FRESH_MS = Number(process.env.COUNTER_FRESH_MS || 60000);
const RETRY_MS = 15000; // depois de uma falha, tenta de novo mais cedo
const MAX_AGE_MS = 7 * 24 * 3600000; // valor salvo mais antigo que isso não é mostrado
const waitMs = () => Number(process.env.COUNTER_WAIT_MS || 2500);

function createCounters() {
  const entries = new Map();
  const gens = new Map(); // empresa -> nº da última gravação; leitura iniciada antes dela já nasce vencida
  const generation = (tenantId) => gens.get(tenantId) || 0;

  function entryOf(tenantId, userCode) {
    const key = `${tenantId}:${userCode}`;
    let e = entries.get(key);
    if (!e) {
      e = { value: {}, until: 0, gen: -1, p: null, todo: new Set() };
      try {
        const saved = store.get(COLL, tenantId, userCode);
        // confere o usuário: nomes diferentes podem virar o mesmo nome de arquivo
        if (saved && saved.userCode === userCode && Date.now() - saved.at < MAX_AGE_MS) e.value = saved.value || {};
      } catch (err) { console.warn(`[compras] contadores salvos ilegiveis: ${err.message}`); }
      entries.set(key, e);
    }
    return e;
  }

  async function refresh(e, tenantId, userCode, readers) {
    const gen = generation(tenantId);
    let failed = false;
    for (const k of Object.keys(readers)) {
      try {
        const v = await readers[k]();
        if (v !== undefined) e.value[k] = v;
      } catch (err) {
        failed = true; // mantém o último valor conhecido
        console.error(`[compras] contador ${k} falhou:`, err && err.message);
      }
      e.todo.delete(k);
    }
    e.gen = gen;
    e.until = Date.now() + (failed ? RETRY_MS : FRESH_MS);
    try { store.put(COLL, tenantId, userCode, { userCode, at: Date.now(), value: e.value }); } catch (err) { console.warn(`[compras] contadores nao salvos: ${err.message}`); }
  }

  /** readers: { nome: () => valor|Promise }, só os que o usuário pode ver. */
  async function read(tenantId, userCode, readers) {
    const e = entryOf(tenantId, userCode);
    const names = Object.keys(readers);
    const fresh = e.gen === generation(tenantId) && Date.now() < e.until;
    if (!fresh && !e.p) {
      e.todo = new Set(names);
      e.p = refresh(e, tenantId, userCode, readers).finally(() => { e.p = null; });
    }
    // Sem nenhum valor do SAP para mostrar: espera um pouco antes de responder incompleto
    if (e.p && names.some((k) => e.value[k] === undefined)) {
      let t;
      await Promise.race([e.p, new Promise((ok) => { t = setTimeout(ok, waitMs()); })]);
      clearTimeout(t);
    }
    const out = {};
    names.forEach((k) => { if (e.value[k] !== undefined) out[k] = e.value[k]; }); // só o que o perfil atual permite
    const todo = e.p ? names.filter((k) => e.todo.has(k)) : [];
    if (todo.length) out._pending = todo;
    return out;
  }

  return { read, generation, expire: (tenantId) => { gens.set(tenantId, generation(tenantId) + 1); } };
}

module.exports = { createCounters };
