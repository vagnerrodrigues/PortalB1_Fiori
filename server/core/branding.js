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

/** Marca da empresa: global -> tenants.json -> nome definido na tela Configurações. */
function forTenant(tenant) {
  const b = merge(loadGlobal(), tenant && tenant.branding);
  if (tenant) {
    const name = require('./settings').load(tenant.id).general.productName;
    if (name) b.productName = name;
  }
  return b;
}

module.exports = { loadGlobal, forTenant };
