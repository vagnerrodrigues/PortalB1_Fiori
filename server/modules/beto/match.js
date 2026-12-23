'use strict';
/** BETO — busca por nome tolerante: ignora acento, maiúsculas e erro pequeno de digitação. Sem rede e sem banco. */
const plain = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
const GENERIC = new Set(['ltda', 'eireli', 'epp', 'comercio', 'industria', 'servicos', 'distribuidora', 'brasil', 'com', 'ind', 'de', 'do', 'da', 'dos', 'das', 'para', 'e']);

/** distância de edição limitada (devolve max + 1 quando passa do limite) */
function lev(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (Math.min(...cur) > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

/** Contém todas as palavras do termo (código ou nome). Código igual ganha de tudo. */
function contains(list, term, codeOf, nameOf) {
  const t = plain(term);
  if (!t) return [];
  const exact = list.filter((x) => plain(codeOf(x)) === t);
  if (exact.length) return exact;
  const words = t.split(' ');
  return list.filter((x) => { const s = plain(`${codeOf(x)} ${nameOf(x)}`); return words.every((w) => s.includes(w)); });
}

/** Nomes parecidos, do mais próximo para o menos: erro de digitação ou mesmo começo de palavra. */
function near(list, term, nameOf, limit = 3) {
  const words = plain(term).split(' ').filter((w) => w.length >= 4 && !GENERIC.has(w));
  if (!words.length) return [];
  return list.map((x) => {
    const toks = plain(nameOf(x)).split(' ').filter((w) => w.length >= 3 && !GENERIC.has(w));
    let best = 99;
    words.forEach((w) => toks.forEach((k) => {
      const max = w.length >= 8 ? 3 : w.length >= 5 ? 2 : 1;
      const d = lev(w, k, max);
      if (d <= max) best = Math.min(best, d);
      else if (w.slice(0, 4) === k.slice(0, 4)) best = Math.min(best, max + 0.5);
    }));
    return { x, best };
  }).filter((r) => r.best < 99).sort((a, b) => a.best - b.best).slice(0, limit).map((r) => r.x);
}

module.exports = { plain, lev, contains, near };
