'use strict';
/**
 * Banco Central do Brasil — PTAX (API pública Olinda, sem cadastro).
 * Boletim de fechamento: publicado em dias úteis por volta das 13h (horário de Brasília).
 * https://olinda.bcb.gov.br/olinda/servico/PTAX/versao/v1/aplicacao
 */
const BASE = process.env.BCB_PTAX_URL || 'https://olinda.bcb.gov.br/olinda/servico/PTAX/versao/v1/odata/';
const SUPPORTED = ['USD', 'EUR', 'GBP', 'JPY', 'CHF', 'CAD', 'AUD', 'DKK', 'NOK', 'SEK'];

const mdY = (iso) => { const [y, m, d] = iso.split('-'); return `${m}-${d}-${y}`; };

/** Fechamentos PTAX entre duas datas (AAAA-MM-DD): Map data -> { compra, venda, at }. */
async function closings(moeda, from, to, { fetchImpl = globalThis.fetch } = {}) {
  if (!SUPPORTED.includes(moeda)) throw new Error(`Moeda não publicada pela PTAX: ${moeda}`);
  const url = `${BASE}CotacaoMoedaPeriodo(moeda=@moeda,dataInicial=@dataInicial,dataFinalCotacao=@dataFinalCotacao)` +
    `?%40moeda='${moeda}'&%40dataInicial='${mdY(from)}'&%40dataFinalCotacao='${mdY(to)}'` +
    '&%24format=json&%24select=cotacaoCompra,cotacaoVenda,dataHoraCotacao,tipoBoletim';
  let res;
  try {
    res = await fetchImpl(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(Number(process.env.BCB_TIMEOUT_MS || 20000)) });
  } catch (e) {
    throw new Error(`Banco Central fora do ar ou sem acesso à internet (${e.name === 'TimeoutError' ? 'tempo esgotado' : e.message})`);
  }
  if (!res.ok) throw new Error(`Banco Central respondeu HTTP ${res.status}`);
  const body = await res.json();
  const out = new Map();
  (body.value || []).forEach((r) => {
    if (!/^Fechamento/i.test(String(r.tipoBoletim || ''))) return; // 5 boletins por dia: abertura, 3 intermediários e fechamento (PTAX)
    const day = String(r.dataHoraCotacao || '').slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(day)) out.set(day, { compra: Number(r.cotacaoCompra), venda: Number(r.cotacaoVenda), at: r.dataHoraCotacao });
  });
  return out;
}

/** Demonstração (MOCK=1): cotações estáveis em dias úteis, publicadas às 13:10. */
function mockClosings(moeda, from, to, now = new Date()) {
  const base = { USD: 5.42, EUR: 5.88, GBP: 6.91, JPY: 0.0355, CHF: 6.12, CAD: 3.95, AUD: 3.57, DKK: 0.788, NOK: 0.495, SEK: 0.512 }[moeda] || 1;
  const out = new Map();
  for (let d = new Date(`${from}T12:00:00`); d <= new Date(`${to}T12:00:00`); d.setDate(d.getDate() + 1)) {
    const iso = isoDate(d);
    if (d.getDay() === 0 || d.getDay() === 6) continue;
    if (iso === isoDate(now) && (now.getHours() * 60 + now.getMinutes()) < 13 * 60 + 10) continue;
    const k = Math.sin(d.getTime() / 864e5) * 0.04;
    const venda = Number((base * (1 + k)).toFixed(4));
    out.set(iso, { compra: Number((venda - base * 0.0002).toFixed(4)), venda, at: `${iso} 13:10:00.000` });
  }
  return out;
}

function isoDate(d) {
  const z = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`;
}

module.exports = { closings, mockClosings, isoDate, SUPPORTED };
