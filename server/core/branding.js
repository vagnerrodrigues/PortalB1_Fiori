'use strict';
/**
 * Identidade visual (white-label): padrão do produto -> config/branding.json -> "branding" da empresa (tenants.json).
 * Logo customizada: coloque o arquivo em config/brand/ e aponte "logo": "brand/<arquivo>".
 */
const fs = require('fs');
const path = require('path');

const DEFAULT = {
  productName: 'Portal B1',
  company: 'IB Technology',
  logo: 'brand/ib-technology.png',           // logo para fundo claro (login)
  logoOnDark: 'brand/ib-technology.png'  , // logo para a barra superior escura
  partnerLogo: 'brand/sap.png',                       // logo de parceiro (ex.: SAP) no login e no menu lateral; vazio = oculto
  tagline: 'Gestão ágil e inteligente para sua empresa', // subtítulo do cabeçalho
  heroImage: 'brand/hero-default.svg',     // imagem da faixa de boas-vindas (troque por uma da empresa)
  supportUrl: '',                          // link do "Abrir chamado" no menu (vazio = card oculto)
  colors: {
    primary: '#1769AA',      // azul institucional: botões principais, links, seleção, gráficos
    primaryHover: '#125A93',
    header: '#102D4B',       // azul-marinho profundo: menu lateral
    headerText: '#FFFFFF',
    accent: '#1769AA',       // destaques e séries de gráfico
    loginFrom: '#102D4B',    // gradiente da tela de login
    loginTo: '#1769AA'
  }
};

const HEX = /^#[0-9a-fA-F]{6}$/;

// Sempre devolve um objeto NOVO (nunca o DEFAULT): evita que o nome de uma empresa vaze para as outras
function merge(base, over) {
  if (!over) return { ...base, colors: { ...base.colors } };
  const out = { ...base, ...over, colors: { ...base.colors } };
  Object.entries(over.colors || {}).forEach(([k, v]) => { if (HEX.test(v)) out.colors[k] = v; });
  return out;
}

function loadGlobal() {
  const file = process.env.BRANDING_FILE || path.join(__dirname, '..', '..', 'config', 'branding.json');
  try { return merge(DEFAULT, fs.existsSync(file) ? require('./readJson')(file) : null); }
  catch (e) { console.warn('[branding] arquivo inválido, usando padrão:', e.message); return DEFAULT; }
}

// ---------- logo enviada pela tela Configurações (por empresa) ----------
// Fica em <settings>/logos/<empresa>-<light|dark>.png. "light" = fundos claros (login, menu em caixa branca);
// "dark" = versão opcional para fundo escuro. Servida em /api/branding/logo/<empresa>/<tipo> (pública: o login precisa).
const LOGO_KINDS = ['light', 'dark'];
const MAX_LOGO = 2 * 1024 * 1024;
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const safeId = (id) => String(id).replace(/[^A-Za-z0-9_-]/g, '_');
const logoDir = () => path.join(require('./settings').dir(), 'logos');
function logoPath(tenantId, kind) {
  if (!LOGO_KINDS.includes(kind)) throw Object.assign(new Error('Tipo de logo inválido'), { status: 400 });
  return path.join(logoDir(), `${safeId(tenantId)}-${kind}.png`);
}
function logoInfo(tenantId, kind) {
  try { const st = fs.statSync(logoPath(tenantId, kind)); return { url: `api/branding/logo/${encodeURIComponent(tenantId)}/${kind}?v=${Math.round(st.mtimeMs)}` }; }
  catch (e) { return null; }
}
/** Grava a logo (data URL PNG gerada pela tela). Só PNG: SVG poderia carregar script. */
function saveLogo(tenantId, kind, dataUrl) {
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) throw Object.assign(new Error('Envie a logo em PNG'), { status: 400 });
  const buf = Buffer.from(m[1], 'base64');
  if (buf.length < PNG_SIG.length || !buf.subarray(0, 8).equals(PNG_SIG)) throw Object.assign(new Error('Arquivo não é um PNG válido'), { status: 400 });
  if (buf.length > MAX_LOGO) throw Object.assign(new Error('Logo maior que 2 MB'), { status: 400 });
  const file = logoPath(tenantId, kind);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file + '.tmp', buf);
  fs.renameSync(file + '.tmp', file);
}
function removeLogo(tenantId, kind) {
  try { fs.unlinkSync(logoPath(tenantId, kind)); } catch (e) { if (e.code !== 'ENOENT') throw e; }
}

/** Marca da empresa: global -> tenants.json -> nome e logo definidos na tela Configurações. */
function forTenant(tenant) {
  const b = merge(loadGlobal(), tenant && tenant.branding);
  if (tenant) {
    const g = require('./settings').load(tenant.id).general;
    if (g.productName) b.productName = g.productName;
    if (g.companyName) b.company = g.companyName;
    const light = logoInfo(tenant.id, 'light');
    const dark = logoInfo(tenant.id, 'dark');
    b.defaultLogo = b.logo;
    if (light) { b.logo = light.url; b.logoOnDark = light.url; }
    if (dark) b.logoOnDark = dark.url;
    b.customLogo = { light: !!light, dark: !!dark };
  }
  return b;
}

module.exports = { loadGlobal, forTenant, saveLogo, removeLogo, logoPath, LOGO_KINDS };
