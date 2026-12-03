'use strict';
/**
 * BETO — conversa (etapa 3a, SEM modelo de linguagem).
 * Entende a pergunta por regras (palavras-chave) e responde a partir de um CATÁLOGO FECHADO de consultas
 * somente leitura sobre o espelho local do SAP e as recomendações. Nada é escrito no SAP e nenhum dado sai do servidor.
 * Toda resposta traz a fonte (espelho + data da última sincronização). Quando a camada de linguagem entrar (D4),
 * ela só substitui o "entendimento" da pergunta (understand): as consultas e as permissões continuam as mesmas.
 */
const { canSee } = require('./roles');

const money = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const round2 = (n) => Math.round(Number(n || 0) * 100) / 100;
const pct = (x) => `${Math.round(x * 100)}%`;
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; // data local (não UTC)
const DAY = 864e5;
const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];

/** minúsculas, sem acento nem pontuação */
function norm(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

const STOP = new Set(['ltda', 'eireli', 'comercio', 'industria', 'servicos', 'distribuidora', 'brasil', 'materiais', 'equipamentos', 'produtos', 'sistemas',
  'compras', 'pedidos', 'pedido', 'fornecedor', 'fornecedores', 'quanto', 'comprei', 'gastei', 'principal', 'atrasados', 'abertos', 'como', 'esta', 'quem', 'qual']);

const SUGGEST_BUYER = ['Quem é meu principal fornecedor?', 'Pedidos atrasados', 'Quanto gastei neste mês?', 'O que precisa da minha atenção?'];
const SUGGEST_BASIC = ['O que você sabe fazer?', 'O que precisa da minha atenção?'];

/** Período da pergunta: ano corrente (padrão), mês, últimos N meses, ano passado, semana. */
function periodOf(n, today) {
  const y = today.getFullYear(), m = today.getMonth();
  if (/ano passado|ano anterior/.test(n)) return { from: `${y - 1}-01-01`, to: `${y - 1}-12-31`, label: `em ${y - 1}` };
  if (/mes passado|mes anterior/.test(n)) {
    const d = new Date(y, m - 1, 1);
    return { from: ymd(d), to: ymd(new Date(y, m, 0)), label: 'no mês passado' };
  }
  if (/\b(este|esse|neste|nesse|no|do|desse|deste)\s+mes\b|\bmensal\b|\bmes atual\b/.test(n)) {
    return { from: ymd(new Date(y, m, 1)), to: ymd(new Date(y, m + 1, 0)), label: 'neste mês' };
  }
  const k = n.match(/ultimos?\s+(\d{1,2})\s+mes/);
  if (k || /semestre/.test(n)) {
    const months = k ? Math.min(Math.max(Number(k[1]), 1), 24) : 6;
    return { from: ymd(new Date(y, m - months + 1, 1)), to: '9999-12-31', label: `nos últimos ${months} meses` };
  }
  if (/semana/.test(n)) return { from: ymd(new Date(today.getTime() - 6 * DAY)), to: '9999-12-31', label: 'nos últimos 7 dias' };
  return { from: `${y}-01-01`, to: `${y}-12-31`, label: `em ${y}` };
}

function hasData(repo) { return repo.wh('SELECT COUNT(*) n FROM wh_po WHERE tenant_id = ?')[0].n > 0; }

function sourceOf(repo) {
  const s = repo.listSync().filter((x) => x.entity === 'po')[0] || repo.listSync()[0];
  const asOf = s && s.lastRun ? s.lastRun : null;
  return { label: 'Espelho do SAP (somente leitura)', asOf, stale: !!asOf && Date.now() - Date.parse(asOf) > 36 * 3600e3 };
}

const reply = (intent, text, extra = {}) => ({ intent, text, rows: [], actions: [], suggestions: [], ...extra });

// ---------------------------------------------------------------------------
// Consultas (catálogo fechado). Todas recebem { repo, roles, today, period, ... }.
// ---------------------------------------------------------------------------
function topVendors({ repo, today, q }) {
  const p = periodOf(q, today);
  const rows = repo.wh(`SELECT p.card_code, MAX(p.card_name) AS card_name, SUM(l.line_total) AS total, COUNT(DISTINCT p.doc_entry) AS pos
    FROM wh_po p JOIN wh_po_line l ON l.tenant_id = p.tenant_id AND l.doc_entry = p.doc_entry
    WHERE p.tenant_id = ? AND p.canceled = 0 AND p.doc_date >= ? AND p.doc_date <= ?
    GROUP BY p.card_code ORDER BY total DESC`, p.from, p.to);
  const all = rows.reduce((s, r) => s + Number(r.total || 0), 0);
  if (!rows.length || all <= 0) return reply('top-vendors', `Não encontrei compras ${p.label} no espelho do SAP.`, { suggestions: SUGGEST_BUYER });
  const top = rows.slice(0, 5).map((r) => ({ label: r.card_name || r.card_code, sub: `${plural(r.pos, 'pedido', 'pedidos')} · ${r.card_code}`,
    value: money(r.total), share: Number(r.total) / all, shareText: pct(Number(r.total) / all) }));
  const first = rows[0], c3 = rows.slice(0, 3).reduce((s, r) => s + Number(r.total || 0), 0) / all;
  const share1 = Number(first.total) / all;
  let text = `Seu principal fornecedor ${p.label} é **${first.card_name || first.card_code}**: ${money(first.total)}, ${pct(share1)} do total comprado (${money(all)}).`;
  if (rows.length >= 3) text += ` Os 3 maiores concentram ${pct(c3)}.`;
  if (share1 >= 0.4) text += ' Atenção: dependência alta de um único fornecedor.';
  return reply('top-vendors', text, { rows: top, suggestions: ['Pedidos atrasados', 'Quanto gastei neste mês?', 'Top fornecedores no mês passado'] });
}

function lateOrders({ repo, today, limit = 5, vendor }) {
  const t0 = ymd(today);
  const rows = repo.wh(`SELECT p.doc_entry, p.doc_num, p.card_code, p.card_name, p.due_date,
      SUM(COALESCE(l.open_qty, 0) * COALESCE(l.price, 0)) AS open_value
    FROM wh_po p JOIN wh_po_line l ON l.tenant_id = p.tenant_id AND l.doc_entry = p.doc_entry
    WHERE p.tenant_id = ? AND p.status = 'O' AND p.canceled = 0 AND l.line_status = 'O' AND COALESCE(l.open_qty, 0) > 0
      AND p.due_date IS NOT NULL AND p.due_date < ? ${vendor ? 'AND p.card_code = ?' : ''}
    GROUP BY p.doc_entry, p.doc_num, p.card_code, p.card_name, p.due_date`, ...(vendor ? [t0, vendor] : [t0]))
    .map((r) => ({ ...r, days: Math.floor((Date.parse(t0) - Date.parse(r.due_date)) / DAY) })).sort((a, b) => b.days - a.days);
  const total = round2(rows.reduce((s, r) => s + Number(r.open_value || 0), 0));
  return { rows, total, list: rows.slice(0, limit).map((r) => ({ label: `Pedido ${r.doc_num} · ${r.card_name || r.card_code}`,
    sub: `${plural(r.days, 'dia', 'dias')} de atraso (entrega ${r.due_date.split('-').reverse().join('/')})`, value: money(r.open_value) })) };
}

function lateReply(ctx) {
  const late = lateOrders(ctx);
  if (!late.rows.length) return reply('late-orders', 'Nenhum pedido em aberto está com a entrega vencida. 👏', { suggestions: SUGGEST_BUYER });
  const worst = late.rows[0];
  return reply('late-orders', `Há **${plural(late.rows.length, 'pedido atrasado', 'pedidos atrasados')}**, com ${money(late.total)} ainda em aberto. ` +
    `O mais antigo é o ${worst.doc_num} (${worst.card_name || worst.card_code}), ${plural(worst.days, 'dia', 'dias')} depois do prazo.`,
  { rows: late.list, actions: [{ label: 'Abrir pedidos de compra', route: 'compras.orders' }], suggestions: ['Quem é meu principal fornecedor?', 'O que precisa da minha atenção?'] });
}

function openStats(repo) {
  const rows = repo.wh(`SELECT p.card_code, MAX(p.card_name) AS card_name, COUNT(DISTINCT p.doc_entry) AS pos,
      SUM(COALESCE(l.open_qty, 0) * COALESCE(l.price, 0)) AS open_value
    FROM wh_po p JOIN wh_po_line l ON l.tenant_id = p.tenant_id AND l.doc_entry = p.doc_entry
    WHERE p.tenant_id = ? AND p.status = 'O' AND p.canceled = 0 AND l.line_status = 'O' AND COALESCE(l.open_qty, 0) > 0
    GROUP BY p.card_code ORDER BY open_value DESC`);
  return { rows, total: round2(rows.reduce((s, r) => s + Number(r.open_value || 0), 0)), count: rows.reduce((s, r) => s + r.pos, 0) };
}

function openOrders({ repo }) {
  const { rows, total, count } = openStats(repo);
  if (!count) return reply('open-orders', 'Não há pedidos de compra com saldo em aberto.', { suggestions: SUGGEST_BUYER });
  return reply('open-orders', `Há **${plural(count, 'pedido', 'pedidos')} com saldo em aberto**, somando ${money(total)} a receber, em ${plural(rows.length, 'fornecedor', 'fornecedores')}.`,
    { rows: rows.slice(0, 5).map((r) => ({ label: r.card_name || r.card_code, sub: plural(r.pos, 'pedido', 'pedidos'), value: money(r.open_value) })),
      actions: [{ label: 'Abrir pedidos de compra', route: 'compras.orders' }], suggestions: ['Pedidos atrasados', 'Quem é meu principal fornecedor?'] });
}

function spend({ repo, today, q }) {
  const p = periodOf(q, today);
  const tot = repo.wh(`SELECT SUM(l.line_total) AS total, COUNT(DISTINCT p.doc_entry) AS pos
    FROM wh_po p JOIN wh_po_line l ON l.tenant_id = p.tenant_id AND l.doc_entry = p.doc_entry
    WHERE p.tenant_id = ? AND p.canceled = 0 AND p.doc_date >= ? AND p.doc_date <= ?`, p.from, p.to)[0];
  if (!tot.pos) return reply('spend', `Não encontrei pedidos ${p.label} no espelho do SAP.`, { suggestions: SUGGEST_BUYER });
  const by = repo.wh(`SELECT substr(p.doc_date, 1, 7) AS ym, SUM(l.line_total) AS total FROM wh_po p
    JOIN wh_po_line l ON l.tenant_id = p.tenant_id AND l.doc_entry = p.doc_entry
    WHERE p.tenant_id = ? AND p.canceled = 0 AND p.doc_date >= ? AND p.doc_date <= ? GROUP BY ym ORDER BY ym DESC LIMIT 6`, p.from, p.to).reverse();
  const max = Math.max(...by.map((x) => Number(x.total || 0)), 1);
  const ticket = Number(tot.total || 0) / tot.pos;
  return reply('spend', `Você comprou **${money(tot.total)}** ${p.label}, em ${plural(tot.pos, 'pedido', 'pedidos')} (ticket médio ${money(ticket)}).`,
    { rows: by.length > 1 ? by.map((x) => ({ label: `${MONTHS[Number(x.ym.slice(5, 7)) - 1]}/${x.ym.slice(2, 4)}`, value: money(x.total), share: Number(x.total) / max })) : [],
      suggestions: ['Quem é meu principal fornecedor?', 'Pedidos em aberto', 'Quanto gastei no mês passado?'] });
}

function recommendations({ repo, roles }) {
  repo.housekeeping();
  const list = repo.listRecommendations({ status: 'PENDENTE', limit: 200 }).filter((x) => canSee(roles, x.audience));
  if (!list.length) return reply('recommendations', 'Nenhuma recomendação pendente para você agora. Tudo em dia. ✅', { suggestions: SUGGEST_BUYER });
  const high = list.filter((x) => x.severity === 'alta').length;
  return reply('recommendations', `Você tem **${plural(list.length, 'recomendação pendente', 'recomendações pendentes')}**${high ? `, ${high} de prioridade alta` : ''}. As principais:`,
    { rows: list.slice(0, 4).map((x) => ({ label: x.title, sub: x.severity === 'alta' ? 'Prioridade alta' : x.severity === 'media' ? 'Prioridade média' : 'Prioridade baixa',
      value: x.impactBRL > 0 ? money(x.impactBRL) : '' })),
    actions: [{ label: 'Abrir recomendações', route: 'beto.inbox' }], suggestions: ['Pedidos atrasados', 'Quem é meu principal fornecedor?'] });
}

function dataQuality({ repo, roles }) {
  const list = repo.listRecommendations({ status: 'PENDENTE', skill: 'fiscal-data-quality', limit: 50 }).filter((x) => canSee(roles, x.audience));
  if (!list.length) return reply('data-quality', 'Não há pendências de cadastro (CFOP, UF do fornecedor ou depósito do item) no momento.', { suggestions: SUGGEST_BUYER });
  return reply('data-quality', `Encontrei **${plural(list.length, 'tipo de pendência de cadastro', 'tipos de pendência de cadastro')}** que podem travar o recebimento:`,
    { rows: list.map((x) => ({ label: x.title, sub: x.severity === 'alta' ? 'Prioridade alta' : 'Corrigir no SAP', value: '' })),
      actions: [{ label: 'Abrir recomendações', route: 'beto.inbox' }], suggestions: ['O que precisa da minha atenção?', 'Pedidos atrasados'] });
}

// ---------------------------------------------------------------------------
// Fornecedor citado pelo nome ou código
// ---------------------------------------------------------------------------
function findVendor(repo, n, raw) {
  const code = String(raw || '').match(/\bF\d{3,6}\b/i);
  const vendors = repo.wh('SELECT card_code, card_name FROM wh_vendor WHERE tenant_id = ?');
  if (code) { const v = vendors.find((x) => x.card_code.toUpperCase() === code[0].toUpperCase()); if (v) return { found: v }; }
  const words = new Set(n.split(' '));
  const scored = vendors.map((v) => {
    const toks = norm(v.card_name).split(' ').filter((t) => t.length >= 4 && !STOP.has(t));
    return { v, hit: toks.filter((t) => words.has(t)).length };
  }).filter((x) => x.hit > 0).sort((a, b) => b.hit - a.hit);
  if (!scored.length) return null;
  const ties = scored.filter((x) => x.hit === scored[0].hit);
  return ties.length === 1 ? { found: ties[0].v } : { ambiguous: ties.slice(0, 4).map((x) => x.v) };
}

function vendorDetail({ repo, today }, v) {
  const y = today.getFullYear();
  const yr = repo.wh(`SELECT SUM(l.line_total) AS total, COUNT(DISTINCT p.doc_entry) AS pos, MAX(p.doc_date) AS last FROM wh_po p
    JOIN wh_po_line l ON l.tenant_id = p.tenant_id AND l.doc_entry = p.doc_entry
    WHERE p.tenant_id = ? AND p.canceled = 0 AND p.card_code = ? AND p.doc_date >= ?`, v.card_code, `${y}-01-01`)[0];
  const open = repo.wh(`SELECT COUNT(DISTINCT p.doc_entry) AS pos, SUM(COALESCE(l.open_qty, 0) * COALESCE(l.price, 0)) AS open_value FROM wh_po p
    JOIN wh_po_line l ON l.tenant_id = p.tenant_id AND l.doc_entry = p.doc_entry
    WHERE p.tenant_id = ? AND p.status = 'O' AND p.canceled = 0 AND l.line_status = 'O' AND COALESCE(l.open_qty, 0) > 0 AND p.card_code = ?`, v.card_code)[0];
  const late = lateOrders({ repo, today, vendor: v.card_code });
  const rows = [
    { label: `Compras em ${y}`, sub: plural(yr.pos || 0, 'pedido', 'pedidos'), value: money(yr.total) },
    { label: 'Em aberto (a receber)', sub: plural(open.pos || 0, 'pedido', 'pedidos'), value: money(open.open_value) },
    { label: 'Atrasados', sub: late.rows.length ? `o mais antigo: ${plural(late.rows[0].days, 'dia', 'dias')}` : 'nenhum', value: late.rows.length ? money(late.total) : '—' }
  ];
  const text = `**${v.card_name}** (${v.card_code}): ${money(yr.total)} comprados em ${y}` +
    (late.rows.length ? `, e **${plural(late.rows.length, 'pedido atrasado', 'pedidos atrasados')}** (${money(late.total)} em aberto).` : '. Sem pedidos atrasados.') +
    (yr.last ? ` Último pedido em ${yr.last.split('-').reverse().join('/')}.` : '');
  return reply('vendor-detail', text, { rows, actions: [{ label: 'Abrir pedidos de compra', route: 'compras.orders' }],
    suggestions: ['Quem é meu principal fornecedor?', 'Pedidos atrasados'] });
}

// ---------------------------------------------------------------------------
// Briefing (bom dia)
// ---------------------------------------------------------------------------
function greetingWord(n, hour) {
  if (/\bbom dia\b/.test(n)) return 'Bom dia';
  if (/\bboa tarde\b/.test(n)) return 'Boa tarde';
  if (/\bboa noite\b/.test(n)) return 'Boa noite';
  const h = Number.isInteger(hour) && hour >= 0 && hour < 24 ? hour : new Date().getHours();
  return h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite';
}

function briefing(c) {
  const { repo, roles, ctx = {}, n = '' } = c;
  const name = String(ctx.firstName || '').replace(/[^\p{L}\p{N} .'-]/gu, '').trim().slice(0, 30);
  const hello = `**${greetingWord(n, ctx.hour)}${name ? `, ${name[0].toUpperCase()}${name.slice(1)}` : ''}!**`;
  const recs = repo.listRecommendations({ status: 'PENDENTE', limit: 200 }).filter((x) => canSee(roles, x.audience));
  const rows = [];
  const parts = [];
  let note = '';
  if (recs.length) {
    const high = recs.filter((x) => x.severity === 'alta').length;
    rows.push({ label: 'Recomendações pendentes', value: String(recs.length), sub: high ? `${high} de prioridade alta` : 'nenhuma de prioridade alta' });
  }
  const compras = roles.buyer || roles.decider || roles.admin;
  if (compras && hasData(repo)) {
    const late = lateOrders({ ...c, limit: 3 });
    const op = openStats(repo);
    if (late.rows.length) rows.push({ label: 'Pedidos atrasados', value: String(late.rows.length), sub: `${money(late.total)} em aberto` });
    if (op.count) rows.push({ label: 'Pedidos com saldo em aberto', value: String(op.count), sub: `${money(op.total)} a receber` });
    const top = recs.find((x) => x.severity === 'alta');
    if (top) note = `**Destaque:** ${top.title}.`;
  } else if (compras) {
    parts.push('Ainda não tenho os dados do SAP desta empresa para o resumo de compras.');
  }
  if (!rows.length && !parts.length) parts.push('Posso responder sobre fornecedores, pedidos e gastos quando houver dados sincronizados.');
  return reply('briefing', [hello, rows.length ? 'Resumo de hoje:' : '', ...parts].filter(Boolean).join(' '), {
    rows, note, actions: recs.length ? [{ label: 'Abrir recomendações', route: 'beto.inbox' }] : [], suggestions: compras ? SUGGEST_BUYER : SUGGEST_BASIC });
}

function help(roles) {
  const compras = roles.buyer || roles.decider || roles.admin;
  return reply('help', compras
    ? 'Eu leio os dados do SAP (somente leitura) e respondo perguntas de compras. Por exemplo: **principal fornecedor** (no ano, mês, mês passado), **quanto gastei**, **pedidos atrasados**, **pedidos em aberto**, **pendências de cadastro**, ou o nome de um fornecedor para ver o resumo dele.'
    : 'Posso mostrar as recomendações que dizem respeito a você. Perguntas sobre fornecedores e valores são liberadas ao time de compras.',
  { suggestions: compras ? SUGGEST_BUYER : SUGGEST_BASIC });
}

// ---------------------------------------------------------------------------
// Entendimento da pergunta (regras). É o único ponto que a camada de linguagem substituirá.
// ---------------------------------------------------------------------------
function understand(n) {
  if (/\b(ajuda|o que voce (sabe|faz|pode)|help|comandos|como funciona)\b/.test(n)) return 'help';
  if (/\b(obrigad[oa]|valeu|brigad[oa]|thanks)\b/.test(n)) return 'thanks';
  if (/\b(principal|principais|maior|maiores|top|ranking|melhor|melhores)\b.*\bfornecedor|\bfornecedor\w*\b.*\b(principal|principais|maior|maiores|top|ranking|mais compr)|\b(para|pra) quem\b.*\bcompr|\bonde\b.*\b(mais )?compr/.test(n)) return 'top-vendors';
  if (/\batrasad|\bvencid|\bem atraso|\bpassou do prazo|\bnao chegou/.test(n)) return 'late-orders';
  if (/\b(pedidos?|compras?)\b.*\b(abert[oa]s?|pendentes?|a receber)\b|\bsaldo em aberto|\bo que falta (chegar|receber)/.test(n)) return 'open-orders';
  if (/\b(quanto|total|valor|volume)\b.*\b(gast|compr|pedid)|\bgast(o|os|ei|amos|ou)\b|\bcomprei\b|\bcompramos\b/.test(n)) return 'spend';
  if (/\b(cfop|sem uf|deposito|cadastro|dados fiscais|fiscal)\b/.test(n)) return 'data-quality';
  if (/\b(recomenda|alerta|atencao|pendencia|prioridade|importante|urgente|resumo|novidade|o que (tem|ha)|hoje)\b/.test(n)) return 'recommendations';
  return null;
}
const GREET = /^(oi+|ola+|opa|e ai|ei|hey|hello|salve|fala|bom dia|boa tarde|boa noite|tudo bem|beto)\b/;

const DATA_INTENTS = new Set(['top-vendors', 'late-orders', 'open-orders', 'spend', 'vendor-detail']);

/**
 * Responde uma pergunta. `input` = { message?, intent?, ctx?: { firstName, hour } }.
 * Nunca lança por falta de dados: devolve sempre uma resposta útil.
 */
function answer({ repo, roles, today = new Date() }, input = {}) {
  const raw = String(input.message || '').slice(0, 500);
  const n = norm(raw);
  const ctx = input.ctx && typeof input.ctx === 'object' ? input.ctx : {};
  const base = { repo, roles, today, q: n, n, ctx };
  const src = sourceOf(repo);
  const done = (r) => ({ ...r, source: src });

  if (input.intent === 'briefing') return done(briefing(base));
  if (!n) return done(reply('empty', 'Pode perguntar. Por exemplo: "quem é meu principal fornecedor?".', { suggestions: roles.buyer || roles.decider || roles.admin ? SUGGEST_BUYER : SUGGEST_BASIC }));

  let intent = understand(n);
  let vendor = null;
  const compras = roles.buyer || roles.decider || roles.admin;
  if (!intent || intent === 'late-orders' || intent === 'spend') {
    // Perguntas sobre um fornecedor específico ("como está a Papelaria?", "quanto comprei da F0002?")
    if (compras && hasData(repo)) vendor = findVendor(repo, n, raw);
    if (vendor) intent = 'vendor-detail';
  }
  if (!intent) intent = GREET.test(n) && n.split(' ').length <= 6 ? 'greeting' : 'unknown';

  if (DATA_INTENTS.has(intent) && !compras) {
    return done(reply('restricted', 'Essa consulta é liberada ao time de compras. Posso te mostrar as recomendações que dizem respeito a você.', { suggestions: SUGGEST_BASIC }));
  }
  if (DATA_INTENTS.has(intent) && !hasData(repo)) {
    return done(reply('no-data', 'Ainda não tenho os dados do SAP desta empresa. ' + (roles.admin
      ? 'Abra **Beto › Dados do SAP**, salve a conexão e clique em **Sincronizar agora**.'
      : 'Peça a um administrador do Beto para sincronizar os dados.'), { actions: roles.admin ? [{ label: 'Abrir o Beto', route: 'beto.inbox' }] : [] }));
  }

  switch (intent) {
    case 'help': return done(help(roles));
    case 'thanks': return done(reply('thanks', 'Por nada! Se precisar de mais alguma coisa, é só perguntar.', { suggestions: compras ? SUGGEST_BUYER : SUGGEST_BASIC }));
    case 'greeting': return done(briefing(base));
    case 'top-vendors': return done(topVendors(base));
    case 'late-orders': return done(lateReply(base));
    case 'open-orders': return done(openOrders(base));
    case 'spend': return done(spend(base));
    case 'vendor-detail':
      if (vendor.ambiguous) {
        return done(reply('vendor-ambiguous', 'Encontrei mais de um fornecedor com esse nome. Qual deles?',
          { suggestions: vendor.ambiguous.map((v) => `Como está o fornecedor ${v.card_code} (${v.card_name})?`) }));
      }
      return done(vendorDetail(base, vendor.found));
    case 'recommendations': return done(recommendations(base));
    case 'data-quality': return done(dataQuality(base));
    default:
      return done(reply('unknown', 'Ainda não sei responder isso. Hoje eu respondo sobre fornecedores, pedidos, gastos e as recomendações do Beto.',
        { suggestions: compras ? SUGGEST_BUYER : SUGGEST_BASIC }));
  }
}

module.exports = { answer, norm, periodOf, understand };
