'use strict';
/**
 * Moedas: busca a PTAX do Banco Central e grava a taxa de câmbio no SAP B1 (SBOBobService_SetCurrencyRate).
 * Configuração e histórico por empresa em data/moedas/<empresa>/ (store do portal). Senha cifrada como as demais.
 *
 * Regras:
 *  - mode "same": a taxa do dia D é a PTAX de D (disponível a partir de ~13h de D).
 *  - mode "next": a taxa do dia D é a PTAX do dia útil anterior a D (já disponível no início do dia).
 *  - Dia sem PTAX (fim de semana/feriado): com fillGaps, repete a última PTAX publicada.
 *  - Taxa já lançada no SAP com outro valor: mantida (lançamento manual), a menos que overwrite = true.
 *  - Janela: últimos 7 dias, para recuperar dias em que o portal ficou fora do ar.
 */
const sl = require('../../core/slClient');
const store = require('../../core/store');
const settings = require('../../core/settings');
const bcb = require('./bcb');

const COLL = 'moedas';
const DEFAULTS = {
  enabled: false, time: '13:30', until: '18:00', mode: 'same', rateType: 'venda',
  fillGaps: true, overwrite: false, currencies: [{ bcb: 'USD', sap: 'USD' }], userName: '', passwordEnc: null
};
const WINDOW_DAYS = 7;
const iso = bcb.isoDate;
const addDays = (s, n) => { const d = new Date(`${s}T12:00:00`); d.setDate(d.getDate() + n); return iso(d); };
const weekend = (s) => { const g = new Date(`${s}T12:00:00`).getDay(); return g === 0 || g === 6; };
const hhmm = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

function config(tenantId) { return { ...DEFAULTS, ...(store.get(COLL, tenantId, 'config') || {}) }; }
function publicConfig(tenantId) {
  const { passwordEnc, ...c } = config(tenantId);
  return { ...c, credential: !!passwordEnc };
}

function validate(input) {
  const errs = [];
  const time = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (input.time !== undefined && !time.test(input.time)) errs.push('Horário inválido (use HH:MM)');
  if (input.until !== undefined && !time.test(input.until)) errs.push('Horário limite inválido (use HH:MM)');
  if (input.mode !== undefined && !['same', 'next'].includes(input.mode)) errs.push('Regra de data inválida');
  if (input.rateType !== undefined && !['venda', 'compra'].includes(input.rateType)) errs.push('Tipo de taxa inválido');
  if (input.currencies !== undefined) {
    if (!Array.isArray(input.currencies) || !input.currencies.length || input.currencies.length > 10) errs.push('Informe de 1 a 10 moedas');
    else input.currencies.forEach((c) => {
      if (!bcb.SUPPORTED.includes(c.bcb)) errs.push(`Moeda não publicada pela PTAX: ${c.bcb}`);
      if (!c.sap || !/^[^'"\\\s]{1,3}$/.test(c.sap)) errs.push(`Código da moeda no SAP inválido: ${c.sap || '(vazio)'}`);
    });
  }
  return errs;
}

function save(tenantId, input, actor) {
  const errs = validate(input);
  if (errs.length) { const e = new Error(errs.join('; ')); e.status = 400; throw e; }
  const cur = config(tenantId);
  const next = { ...cur };
  ['enabled', 'fillGaps', 'overwrite'].forEach((k) => { if (input[k] !== undefined) next[k] = !!input[k]; });
  ['time', 'until', 'mode', 'rateType'].forEach((k) => { if (input[k] !== undefined) next[k] = input[k]; });
  if (input.currencies) next.currencies = input.currencies.map((c) => ({ bcb: c.bcb, sap: String(c.sap).trim() }));
  if (input.userName !== undefined) next.userName = String(input.userName).trim();
  if (input.password) next.passwordEnc = settings.encrypt(String(input.password));
  if (next.enabled && (!next.userName || !next.passwordEnc)) { const e = new Error('Para ligar a atualização automática, informe o usuário do SAP que grava as taxas'); e.status = 400; throw e; }
  next.updatedBy = actor; next.updatedAt = new Date().toISOString();
  store.put(COLL, tenantId, 'config', next);
  return publicConfig(tenantId);
}

function history(tenantId) { return (store.get(COLL, tenantId, 'history') || { items: [], lastRun: null }); }
function record(tenantId, run) {
  const h = history(tenantId);
  const items = run.items.filter((i) => ['written', 'kept', 'error'].includes(i.status))
    .map((i) => ({ ...i, runAt: run.at, trigger: run.trigger, by: run.by }))
    .sort((x, y) => y.date.localeCompare(x.date) || x.currency.localeCompare(y.currency)); // mais recente primeiro
  h.items = items.concat(h.items).slice(0, 500);
  h.lastRun = { at: run.at, trigger: run.trigger, by: run.by, ok: run.ok, summary: run.summary, error: run.error || null };
  if (run.ok && !run.pending) h.lastSuccessDay = run.day;
  h.lastAttempt = run.at;
  store.put(COLL, tenantId, 'history', h);
  return h;
}

/** Datas, taxas de referência e situação de cada dia da janela (não grava nada). */
function plan(cfg, closingsByCur, now = new Date()) {
  const today = iso(now);
  const afterUntil = hhmm(now) >= cfg.until;
  const last = cfg.mode === 'next' ? addDays(today, 1) : today;
  const out = [];
  cfg.currencies.forEach((c) => {
    const L = closingsByCur.get(c.bcb) || new Map();
    const days = [...L.keys()].sort();
    // situação de um dia: 'biz' (tem PTAX), 'gap' (não útil), 'unknown' (hoje, útil, ainda não publicada)
    const kind = (d) => {
      if (L.has(d)) return 'biz';
      if (d < today) return 'gap';
      if (weekend(d)) return 'gap';
      if (d === today) return afterUntil ? 'gap' : 'unknown';
      return 'future';
    };
    const latestUpTo = (d) => { let r = null; for (const x of days) { if (x <= d) r = x; else break; } return r; };
    for (let d = addDays(today, -(WINDOW_DAYS - 1)); d <= last; d = addDays(d, 1)) {
      const item = { date: d, currency: c.sap, bcb: c.bcb, ref: null, rate: null, status: 'ready' };
      const k = kind(d);
      if (cfg.mode === 'same') {
        if (k === 'unknown') { item.status = 'pending'; out.push(item); continue; }
        if (k === 'gap' && !cfg.fillGaps) { item.status = 'skip'; out.push(item); continue; }
        item.ref = k === 'biz' ? d : latestUpTo(d);
      } else {
        const prev = addDays(d, -1);
        if (kind(prev) === 'unknown') { item.status = 'pending'; out.push(item); continue; }
        if ((k === 'gap') && !cfg.fillGaps) { item.status = 'skip'; out.push(item); continue; }
        item.ref = latestUpTo(prev);
      }
      if (!item.ref) { item.status = 'nodata'; out.push(item); continue; }
      item.rate = L.get(item.ref)[cfg.rateType];
      item.filled = item.ref !== d && cfg.mode === 'same';
      out.push(item);
    }
  });
  return out;
}

const b1Date = (d) => d.replace(/-/g, '');
async function sapRate(tenant, cookie, currency, date) {
  try {
    const r = await sl.request(tenant, cookie, 'POST', '/SBOBobService_GetCurrencyRate', { Currency: currency, Date: b1Date(date) });
    const v = Number(r && typeof r === 'object' ? r.value : r);
    return Number.isFinite(v) && v > 0 ? v : null;
  } catch (e) {
    if (e.status === 401) throw e;
    return null; // sem taxa lançada para o dia
  }
}
async function setSapRate(tenant, cookie, currency, date, rate) {
  await sl.request(tenant, cookie, 'POST', '/SBOBobService_SetCurrencyRate', { Currency: currency, Rate: String(rate), RateDate: b1Date(date) });
}

// Demonstração: "SAP" em memória
const mockSap = new Map();
const sapOps = (mock) => (mock ? {
  login: async () => ({ cookie: 'mock' }), logout: async () => {},
  get: async (t, c, cur, d) => mockSap.get(`${t.id}|${cur}|${d}`) || null,
  set: async (t, c, cur, d, r) => { mockSap.set(`${t.id}|${cur}|${d}`, r); }
} : {
  login: (t, u, p) => sl.login(t, u, p), logout: (t, c) => sl.logout(t, c), get: sapRate, set: setSapRate
});

async function fetchClosings(cfg, now, mock) {
  const from = addDays(iso(now), -(WINDOW_DAYS + 10)); // folga para achar a última PTAX antes de feriados longos
  const to = iso(now);
  const map = new Map();
  for (const c of cfg.currencies) {
    if (!map.has(c.bcb)) map.set(c.bcb, mock ? bcb.mockClosings(c.bcb, from, to, now) : await bcb.closings(c.bcb, from, to));
  }
  return map;
}

async function preview(tenant, { mock, now = new Date() } = {}) {
  const cfg = config(tenant.id);
  const items = plan(cfg, await fetchClosings(cfg, now, mock), now);
  // marca o que o portal já gravou (não consulta o SAP)
  const done = new Map(history(tenant.id).items.filter((i) => i.status === 'written' || i.status === 'kept').map((i) => [`${i.currency}|${i.date}`, i]));
  items.forEach((i) => {
    const h = done.get(`${i.currency}|${i.date}`);
    if (i.status === 'ready' && h && (h.rate === i.rate || h.status === 'kept')) i.status = h.status === 'kept' ? 'kept' : 'done';
  });
  return items;
}

const running = new Set();
/** Executa: busca a PTAX, compara com o SAP e grava o que falta. Retorna o resultado e grava o histórico. */
async function run(tenant, { mock, trigger = 'manual', by = 'agenda', now = new Date() } = {}) {
  if (running.has(tenant.id)) { const e = new Error('Já existe uma atualização de moedas em andamento'); e.status = 409; throw e; }
  running.add(tenant.id);
  const cfg = config(tenant.id);
  const result = { at: new Date().toISOString(), day: iso(now), trigger, by, ok: false, items: [], summary: '' };
  const ops = sapOps(mock);
  let cookie = null;
  try {
    if (!mock && (!cfg.userName || !cfg.passwordEnc)) throw Object.assign(new Error('Usuário do SAP para gravar as taxas não configurado (Moedas › Configuração)'), { status: 412 });
    const items = plan(cfg, await fetchClosings(cfg, now, mock), now);
    const done = new Set(history(tenant.id).items.filter((i) => i.status === 'written' || (i.status === 'kept' && !cfg.overwrite))
      .map((i) => `${i.currency}|${i.date}|${i.rate}`));
    const todo = items.filter((i) => i.status === 'ready' && !done.has(`${i.currency}|${i.date}|${i.rate}`));
    if (todo.length) {
      try {
        ({ cookie } = await ops.login(tenant, cfg.userName, mock ? '' : settings.decrypt(cfg.passwordEnc)));
      } catch (e) {
        throw Object.assign(new Error(`Login no SAP recusado (${cfg.userName}): ${String(e.message).slice(0, 160)}`), { status: 401 });
      }
    }
    for (const i of items) {
      if (i.status !== 'ready') continue;
      if (!todo.includes(i)) { i.status = 'done'; continue; }
      try {
        const cur = await ops.get(tenant, cookie, i.currency, i.date);
        i.previous = cur;
        if (cur !== null && Math.abs(cur - i.rate) < 1e-9) { i.status = 'done'; continue; }
        if (cur !== null && !cfg.overwrite) { i.status = 'kept'; continue; }
        await ops.set(tenant, cookie, i.currency, i.date, i.rate);
        i.status = 'written';
      } catch (e) {
        i.status = 'error'; i.error = String(e.message).slice(0, 200);
      }
    }
    result.items = items;
    const n = (s) => items.filter((i) => i.status === s).length;
    result.pending = n('pending') > 0;
    result.ok = n('error') === 0;
    result.summary = `${n('written')} gravada(s), ${n('done')} já em dia, ${n('kept')} mantida(s), ${n('pending')} aguardando PTAX, ${n('error')} erro(s)`;
  } catch (e) {
    result.error = e.message;
    result.summary = e.message;
  } finally {
    if (cookie) await ops.logout(tenant, cookie).catch(() => {});
    running.delete(tenant.id);
  }
  record(tenant.id, result);
  console.log(`[moedas] ${tenant.id} (${trigger}): ${result.summary}`);
  return result;
}

/** Testa: PTAX acessível, login do usuário e moeda cadastrada no SAP. Não grava nada. */
async function test(tenant, { mock, userName, password } = {}) {
  const cfg = config(tenant.id);
  const out = { at: new Date().toISOString(), bcb: null, login: null, currencies: [] };
  try {
    const m = await fetchClosings(cfg, new Date(), mock);
    const last = [...(m.get(cfg.currencies[0].bcb) || new Map()).entries()].pop();
    out.bcb = { ok: true, last: last ? { date: last[0], ...last[1] } : null };
  } catch (e) { out.bcb = { ok: false, error: e.message }; }
  if (mock) { out.login = { ok: true }; out.currencies = cfg.currencies.map((c) => ({ sap: c.sap, ok: true })); return out; }
  const user = userName || cfg.userName;
  const pass = password || (cfg.passwordEnc ? settings.decrypt(cfg.passwordEnc) : '');
  if (!user || !pass) { out.login = { ok: false, error: 'Informe usuário e senha' }; return out; }
  let cookie;
  try { ({ cookie } = await sl.login(tenant, user, pass)); out.login = { ok: true, user }; } catch (e) { out.login = { ok: false, user, error: String(e.message).slice(0, 200) }; return out; }
  try {
    for (const c of cfg.currencies) {
      try { await sl.request(tenant, cookie, 'GET', `/Currencies('${encodeURIComponent(c.sap)}')?$select=Code`); out.currencies.push({ sap: c.sap, ok: true }); } catch (e) { out.currencies.push({ sap: c.sap, ok: false, error: String(e.message).slice(0, 160) }); }
    }
  } finally { await sl.logout(tenant, cookie).catch(() => {}); }
  return out;
}

module.exports = { config, publicConfig, save, validate, history, plan, preview, run, test, isRunning: (id) => running.has(id), DEFAULTS, _mockSap: mockSap };
