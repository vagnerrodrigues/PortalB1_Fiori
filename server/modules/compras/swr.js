'use strict';
/**
 * Cache "último valor na hora": dentro de `fresh` devolve o que tem; até `stale` devolve o que tem e relê o SAP
 * por trás; depois disso (ou com force) espera a leitura. Leituras iguais ao mesmo tempo viram uma só.
 * Só para CONSULTA de tela: quem grava deve ler o SAP direto.
 */
function createSwr(max = 300) {
  const entries = new Map();
  const inflight = new Map();
  function load(key, fn) {
    if (inflight.has(key)) return inflight.get(key);
    const p = Promise.resolve().then(fn).then((value) => {
      if (entries.size >= max) entries.clear();
      entries.set(key, { at: Date.now(), value });
      return value;
    }).finally(() => inflight.delete(key));
    inflight.set(key, p);
    return p;
  }
  function get(key, { fresh, stale, force = false }, fn) {
    const hit = entries.get(key);
    const age = hit ? Date.now() - hit.at : Infinity;
    if (!force && age < fresh) return Promise.resolve(hit.value);
    const p = load(key, fn);
    if (force || age >= stale) return p;
    p.catch((e) => console.error(`[compras] atualização em segundo plano (${key}): ${e.message}`));
    return Promise.resolve(hit.value);
  }
  return { get, updating: (key) => inflight.has(key) };
}
module.exports = { createSwr };
