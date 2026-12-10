'use strict';
/**
 * Idiomas do portal: pt (padrão), en, es.
 *
 * O idioma de cada pessoa vem do cadastro de usuários do SAP B1 (OUSR, campo Idioma),
 * lido no login. Antes do login (tela de login, página pública de cotação) vale o
 * header X-Portal-Lang enviado pela interface ou o Accept-Language do navegador.
 *
 * As mensagens do servidor continuam escritas em português no código. A tradução
 * acontece na saída (res.json), por dicionário: server/i18n/messages.js. Texto sem
 * tradução sai em português, nunca quebra.
 */
const DICT = require('../i18n/messages');

const LANGS = ['pt', 'en', 'es'];
const DEFAULT_LANG = 'pt';

/**
 * Idioma do SAP B1 (enum BoSuppLangs do Service Layer, ex. "ln_Portuguese_Br",
 * ou o código numérico de OUSR.Language) → pt | en | es.
 */
const SAP_NUMERIC = {
  3: 'en', 6: 'en', 8: 'en', 21: 'en', // English, Singapore, UK, Cyprus
  19: 'pt', 29: 'pt', // Portuguese, Portuguese (Brazil)
  2: 'es', 7: 'es', 23: 'es', 25: 'es' // Spanish (AR, PA, ES, LA)
};
function fromSap(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number' || /^\d+$/.test(String(v))) return SAP_NUMERIC[Number(v)] || null;
  const s = String(v).toLowerCase();
  if (s.includes('portug')) return 'pt';
  if (s.includes('spanish') || s.includes('espa')) return 'es';
  if (s.includes('english')) return 'en';
  return null;
}

/** "en-US,en;q=0.9" / "es" / "pt_BR" → pt | en | es (ou null). */
function normalize(v) {
  const s = String(v || '').toLowerCase().trim();
  if (!s) return null;
  for (const part of s.split(',')) {
    const code = part.split(';')[0].trim().slice(0, 2);
    if (LANGS.includes(code)) return code;
  }
  return null;
}

/** Idioma da requisição: usuário logado > interface > navegador > pt. */
function langOf(req) {
  const u = req.session && req.session.user;
  if (u && LANGS.includes(u.language)) return u.language;
  return normalize(req.headers['x-portal-lang']) || normalize(req.headers['accept-language']) || DEFAULT_LANG;
}

// ---------- Dicionário ----------
// Chave = texto em português; "{0}", "{1}"... marcam partes variáveis.
const exact = new Map();
const patterns = [];
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
for (const [pt, tr] of Object.entries(DICT)) {
  if (!/\{\d\}/.test(pt)) { exact.set(pt, tr); continue; }
  const order = [];
  const re = new RegExp('^' + pt.split(/(\{\d\})/).map((p) => {
    const m = /^\{(\d)\}$/.exec(p);
    if (m) { order.push(Number(m[1])); return '([\\s\\S]+?)'; }
    return esc(p);
  }).join('') + '$');
  // literal mais longo do modelo: filtro barato antes do regex
  const anchor = pt.split(/\{\d\}/).sort((a, b) => b.length - a.length)[0];
  patterns.push({ re, order, tr, anchor, weight: pt.replace(/\{\d\}/g, '').length });
}
patterns.sort((a, b) => b.weight - a.weight); // modelo mais específico primeiro

const fill = (tpl, args) => tpl.replace(/\{(\d)\}/g, (_, i) => (args[i] !== undefined ? args[i] : ''));

/** Traduz um texto inteiro (ou devolve o original). */
function t(text, lang) {
  if (lang === DEFAULT_LANG || typeof text !== 'string' || !text) return text;
  const hit = exact.get(text);
  if (hit) return hit[lang] || text;
  if (text.length > 600) return text;
  for (const p of patterns) {
    if (p.anchor && !text.includes(p.anchor)) continue;
    const m = p.re.exec(text);
    if (!m) continue;
    const tpl = p.tr[lang];
    if (!tpl) return text;
    const args = [];
    p.order.forEach((idx, k) => { args[idx] = t(m[k + 1], lang); }); // partes variáveis também podem ter tradução
    return fill(tpl, args);
  }
  // lista de erros de validação juntada com "; "
  if (text.includes('; ')) {
    const parts = text.split('; ');
    const out = parts.map((p) => t(p, lang));
    if (out.some((x, i) => x !== parts[i])) return out.join('; ');
  }
  return text;
}

/** Traduz todas as strings de um JSON de resposta (sem tocar em chaves de código). */
const SKIP_KEYS = new Set(['id', 'cardCode', 'itemCode', 'userCode', 'code', 'route', 'icon', 'key', 'status', 'type', 'token',
  'email', 'url', 'href', 'cardName', 'itemName', 'userName', 'taxId', 'tenantId', 'docType', 'source', 'kind']);
function deep(v, lang, depth = 0) {
  if (depth > 12) return v;
  if (typeof v === 'string') return t(v, lang);
  if (Array.isArray(v)) return v.map((x) => deep(x, lang, depth + 1));
  if (v && typeof v === 'object' && v.constructor === Object) {
    const out = {};
    for (const k of Object.keys(v)) out[k] = SKIP_KEYS.has(k) ? v[k] : deep(v[k], lang, depth + 1);
    return out;
  }
  return v;
}

/** Middleware: traduz o JSON de saída para o idioma da pessoa. Em português não faz nada. */
function middleware(req, res, next) {
  const json = res.json.bind(res);
  res.json = (body) => {
    const lang = langOf(req);
    res.setHeader('Content-Language', lang);
    // A interface lê o cookie pb_lang ao abrir (index.html) para carregar o SAPUI5 já no idioma do usuário
    const u = req.session && req.session.user;
    if (u && LANGS.includes(u.language) && !new RegExp(`(?:^|;\\s*)pb_lang=${u.language}(?:;|$)`).test(req.headers.cookie || '')) {
      res.append('Set-Cookie', `pb_lang=${u.language}; Path=/; Max-Age=31536000; SameSite=Lax`);
    }
    return json(lang === DEFAULT_LANG ? body : deep(body, lang));
  };
  next();
}

module.exports = { LANGS, DEFAULT_LANG, fromSap, normalize, langOf, t, deep, middleware };
