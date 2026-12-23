'use strict';
/**
 * BETO — conversa (etapa 3a, SEM modelo de linguagem).
 * Entende a pergunta por regras e responde a partir de um CATÁLOGO FECHADO de consultas somente leitura sobre o
 * espelho local do SAP e as recomendações. Nada é escrito no SAP e nenhum dado sai do servidor.
 *
 * Camadas (a de linguagem é a única que o modelo de linguagem, D4, vai substituir):
 *   1. normalização  : minúsculas, sem acento, abreviações ("oq", "hj", "vc") e letras repetidas ("oiii")
 *   2. correção      : erros de digitação perto de palavras conhecidas ("fornecedoer" -> "fornecedor")
 *   3. entendimento  : intenção por regras + contexto da conversa (perguntas de acompanhamento)
 *   4. consulta      : catálogo fechado, sempre com fonte e data da sincronização
 *   5. redação       : respostas naturais, com variação e o ponto que merece atenção
 */
const { canSee } = require('./roles');
const ins = require('./insights');
const agenda = require('./agenda');
const match = require('./match');
const learning = require('./learning');

const money = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const round2 = (n) => Math.round(Number(n || 0) * 100) / 100;
const pct = (x) => `${Math.round(x * 100)}%`;
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; // data local (não UTC)
const br = (iso) => String(iso || '').slice(0, 10).split('-').reverse().join('/');
const DAY = 864e5;
const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
const pick = (rand, arr) => arr[Math.min(arr.length - 1, Math.floor(rand() * arr.length))];
const joinList = (a) => (a.length <= 1 ? a.join('') : `${a.slice(0, -1).join(', ')} e ${a[a.length - 1]}`);
const lower = (s) => `${s[0].toLowerCase()}${s.slice(1)}`;
const cap = (s) => `${s[0].toUpperCase()}${s.slice(1)}`;

// ---------------------------------------------------------------------------
// 1-2. Normalização e correção de digitação
// ---------------------------------------------------------------------------
const ABBR = { oq: 'o que', hj: 'hoje', pq: 'porque', vc: 'voce', vcs: 'voces', q: 'que', qto: 'quanto', qtos: 'quantos', qts: 'quantas',
  fornec: 'fornecedor', forn: 'fornecedor', ped: 'pedido', peds: 'pedidos', tb: 'tambem', tbm: 'tambem', blz: 'beleza', vlw: 'valeu', obg: 'obrigado',
  obgd: 'obrigado', eh: 'e', ta: 'esta', to: 'estou', sou: 'sou', flw: 'falou', td: 'tudo', msm: 'mesmo', dps: 'depois', n: 'nao', ult: 'ultimo', mt: 'muito', bjs: 'beijos', tmj: 'valeu', eae: 'e ai', pfv: 'por favor', pf: 'por favor' };

/** minúsculas, sem acento nem pontuação, abreviações expandidas */
function norm(s) {
  let t = String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  t = t.replace(/\boq\s*ue\b/g, 'o que').replace(/(.)\1{2,}/g, '$1').replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  return t.split(' ').map((w) => ABBR[w] || w).join(' ');
}

/** normalização sem abreviações (nomes de fornecedor: "VC" não pode virar "você") */
const plain = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
const CHAT_WORDS = new Set(['voce', 'voces', 'beleza', 'tudo', 'bom', 'boa', 'dia', 'tarde', 'noite', 'obrigado', 'obrigada', 'valeu', 'falou', 'oi', 'ola', 'quem', 'como', 'esta', 'estou', 'sobre', 'seu', 'sua', 'meu', 'minha']);

const VOCAB = ['fornecedor', 'fornecedores', 'principal', 'principais', 'maior', 'maiores', 'ranking', 'atrasado', 'atrasados', 'atrasada', 'atraso', 'vencido', 'vencidos',
  'pedido', 'pedidos', 'compra', 'compras', 'comprei', 'compramos', 'gastei', 'gastamos', 'gasto', 'gastos', 'quanto', 'quantos', 'aberto', 'abertos', 'pendente', 'pendentes',
  'receber', 'resumo', 'panorama', 'hoje', 'atencao', 'recomendacao', 'recomendacoes', 'pendencia', 'pendencias', 'urgente', 'importante', 'obrigado', 'obrigada', 'tchau',
  'ajuda', 'semana', 'passado', 'ultimos', 'ultimo', 'recentes', 'recente', 'itens', 'produtos', 'produto', 'material', 'materiais', 'cadastro', 'deposito', 'fiscal', 'status',
  'situacao', 'prioridade', 'valeu', 'beleza', 'tudo', 'tarde', 'noite', 'semestre', 'mensal', 'caro', 'entrega', 'entregue', 'saldo', 'volume', 'concentracao'];
const VSET = new Set(VOCAB);

/** distância de edição limitada (devolve > max quando passa do limite) */
function lev(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let min = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (cur[j] < min) min = cur[j];
    }
    if (min > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

/** troca palavras digitadas errado pela palavra conhecida mais próxima (nunca mexe em nomes de fornecedor) */
function fix(n, protect = new Set()) {
  return n.split(' ').map((t) => {
    if (t.length < 5 || VSET.has(t) || protect.has(t) || /\d/.test(t)) return t;
    const max = t.length >= 9 ? 2 : 1;
    let best = null, bd = max + 1;
    for (const w of VOCAB) {
      if (w[0] !== t[0]) continue;
      const d = lev(t, w, max);
      if (d < bd) { bd = d; best = w; }
    }
    return best && bd <= max ? best : t;
  }).join(' ');
}

const STOP = new Set(['ltda', 'eireli', 'comercio', 'industria', 'servicos', 'distribuidora', 'brasil', 'materiais', 'equipamentos', 'produtos', 'sistemas',
  'compras', 'pedidos', 'pedido', 'fornecedor', 'fornecedores', 'quanto', 'comprei', 'gastei', 'principal', 'atrasados', 'abertos', 'como', 'esta', 'quem', 'qual',
  // palavras do próprio assunto nunca identificam fornecedor ("quero criar uma solicitação de compra" ≠ "COMPRA SEGURA LTDA")
  'compra', 'solicitacao', 'solicitacoes', 'cotacao', 'cotacoes', 'oferta', 'ofertas', 'criar', 'quero', 'preciso', 'nova', 'novo', 'fazer', 'abrir']);

const SUGGEST_BUYER = ['Minha fila de hoje', 'Criar pedido de compra', 'Entregas previstas', 'O que subiu de preço?'];
const SUGGEST_BASIC = ['O que você sabe fazer?', 'O que precisa da minha atenção?'];
const MORE_BUYER = ['Solicitações em aberto', 'Quais itens mais compro?', 'Últimos pedidos', 'Maior pedido do ano', 'Pedidos em aberto'];
const isBuyer = (roles) => !!(roles.buyer || roles.decider || roles.admin);

/** Período da pergunta: ano corrente (padrão), ano citado, mês, mês passado, últimos N meses, semana. */
function periodOf(n, today) {
  const y = today.getFullYear(), m = today.getMonth();
  const yr = n.match(/\b(20\d\d)\b/);
  if (yr) return { from: `${yr[1]}-01-01`, to: `${yr[1]}-12-31`, label: `em ${yr[1]}` };
  if (/ano passado|ano anterior/.test(n)) return { from: `${y - 1}-01-01`, to: `${y - 1}-12-31`, label: `em ${y - 1}` };
  if (/mes passado|mes anterior/.test(n)) return { from: ymd(new Date(y, m - 1, 1)), to: ymd(new Date(y, m, 0)), label: 'no mês passado' };
  if (/\b(este|esse|neste|nesse|no|do|desse|deste)\s+mes\b|\bmensal\b|\bmes atual\b|\bmes\b/.test(n)) {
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
const PERIOD_WORDS = /mes passado|mes anterior|ano passado|ano anterior|\b(este|esse|neste|nesse)\s+(mes|ano)\b|ultimos?\s+\d{1,2}\s+mes|semestre|\bsemana\b|\b20\d\d\b|\bno mes\b|\bno ano\b/;

function hasData(repo) { return repo.wh('SELECT COUNT(*) n FROM wh_po WHERE tenant_id = ?')[0].n > 0; }

function sourceOf(repo) {
  const s = repo.listSync().filter((x) => x.entity === 'po')[0] || repo.listSync()[0];
  const asOf = s && s.lastRun ? s.lastRun : null;
  return { label: 'Espelho do SAP (somente leitura)', asOf, stale: !!asOf && Date.now() - Date.parse(asOf) > 36 * 3600e3 };
}

const reply = (intent, text, extra = {}) => ({ intent, text, rows: [], actions: [], suggestions: [], ...extra });

// ---------------------------------------------------------------------------
// 4-5. Consultas (catálogo fechado) e redação
// ---------------------------------------------------------------------------
function topVendors({ repo, today, q, rand }) {
  const p = periodOf(q, today);
  const rows = repo.wh(`SELECT p.card_code, MAX(p.card_name) AS card_name, SUM(l.line_total) AS total, COUNT(DISTINCT p.doc_entry) AS pos
    FROM wh_po p JOIN wh_po_line l ON l.tenant_id = p.tenant_id AND l.doc_entry = p.doc_entry
    WHERE p.tenant_id = ? AND p.canceled = 0 AND p.doc_date >= ? AND p.doc_date <= ?
    GROUP BY p.card_code ORDER BY total DESC`, p.from, p.to);
  const all = rows.reduce((s, r) => s + Number(r.total || 0), 0);
  if (!rows.length || all <= 0) return reply('top-vendors', `Não encontrei compras ${p.label} no espelho do SAP. Quer tentar outro período?`, { suggestions: ['Principais fornecedores no ano passado', 'Principais fornecedores nos últimos 6 meses', 'Resumo de hoje'] });
  const first = rows[0], second = rows[1];
  const share1 = Number(first.total) / all;
  const c3 = rows.slice(0, 3).reduce((s, r) => s + Number(r.total || 0), 0) / all;
  let text = pick(rand, [
    `${cap(p.label)}, seu principal fornecedor é a **${first.card_name || first.card_code}**: ${money(first.total)}, ${pct(share1)} de tudo o que você comprou (${money(all)}).`,
    `Quem mais recebe de você ${p.label} é a **${first.card_name || first.card_code}**, com ${money(first.total)} (${pct(share1)} das compras, que somam ${money(all)}).`
  ]);
  if (second) text += ` Em segundo vem ${second.card_name || second.card_code}, com ${money(second.total)} (${pct(Number(second.total) / all)}).`;
  if (rows.length >= 3) text += ` Os 3 maiores concentram ${pct(c3)}.`;
  if (share1 >= 0.4) text += ' Isso é dependência alta de um único fornecedor, vale ter alternativa cotada.';
  else if (c3 >= 0.8) text += ' A compra está concentrada em poucos fornecedores.';
  const top = rows.slice(0, 5).map((r) => ({ label: r.card_name || r.card_code, sub: `${plural(r.pos, 'pedido', 'pedidos')} · ${r.card_code}`,
    value: money(r.total), share: Number(r.total) / all, shareText: pct(Number(r.total) / all) }));
  return reply('top-vendors', text, { rows: top, suggestions: [`Como está a ${first.card_name}?`, 'Quais itens mais compro?', 'Pedidos atrasados', 'Principais fornecedores no mês passado'] });
}

function topItems({ repo, today, q }) {
  const p = periodOf(q, today);
  const rows = repo.wh(`SELECT l.item_code, MAX(l.item_name) AS item_name, SUM(l.line_total) AS total, SUM(l.quantity) AS qty, COUNT(DISTINCT p.doc_entry) AS pos
    FROM wh_po p JOIN wh_po_line l ON l.tenant_id = p.tenant_id AND l.doc_entry = p.doc_entry
    WHERE p.tenant_id = ? AND p.canceled = 0 AND l.item_code IS NOT NULL AND p.doc_date >= ? AND p.doc_date <= ?
    GROUP BY l.item_code ORDER BY total DESC LIMIT 5`, p.from, p.to);
  const all = repo.wh(`SELECT SUM(l.line_total) AS total FROM wh_po p JOIN wh_po_line l ON l.tenant_id = p.tenant_id AND l.doc_entry = p.doc_entry
    WHERE p.tenant_id = ? AND p.canceled = 0 AND p.doc_date >= ? AND p.doc_date <= ?`, p.from, p.to)[0].total || 0;
  if (!rows.length || all <= 0) return reply('top-items', `Não encontrei itens comprados ${p.label}.`, { suggestions: SUGGEST_BUYER });
  const f = rows[0];
  return reply('top-items', `${cap(p.label)}, o item que mais pesa nas suas compras é **${f.item_name || f.item_code}**: ${money(f.total)} (${pct(Number(f.total) / all)} do total), em ${plural(f.pos, 'pedido', 'pedidos')}.`,
    { rows: rows.map((r) => ({ label: r.item_name || r.item_code, sub: `${Number(r.qty || 0).toLocaleString('pt-BR')} un · ${r.item_code}`, value: money(r.total), share: Number(r.total) / all, shareText: pct(Number(r.total) / all) })),
      suggestions: ['Quem é meu principal fornecedor?', 'Quanto gastei neste mês?', 'Últimos pedidos'] });
}

function recentOrders({ repo }) {
  const rows = repo.wh(`SELECT p.doc_entry, p.doc_num, MAX(p.card_name) AS card_name, p.doc_date, p.status, p.canceled, SUM(l.line_total) AS total
    FROM wh_po p JOIN wh_po_line l ON l.tenant_id = p.tenant_id AND l.doc_entry = p.doc_entry
    WHERE p.tenant_id = ? GROUP BY p.doc_entry, p.doc_num, p.doc_date, p.status, p.canceled ORDER BY p.doc_date DESC, p.doc_num DESC LIMIT 5`);
  if (!rows.length) return reply('recent-orders', 'Não encontrei pedidos no espelho do SAP.', { suggestions: SUGGEST_BUYER });
  const f = rows[0];
  return reply('recent-orders', `O pedido mais recente é o **${f.doc_num}**, de ${f.card_name}, emitido em ${br(f.doc_date)} (${money(f.total)}). Estes são os 5 últimos:`,
    { rows: rows.map((r) => ({ label: `Pedido ${r.doc_num} · ${r.card_name}`, sub: `${br(r.doc_date)} · ${r.canceled ? 'cancelado' : r.status === 'O' ? 'em aberto' : 'encerrado'}`, value: money(r.total) })),
      actions: [{ label: 'Abrir pedidos de compra', route: 'compras.orders' }], suggestions: ['Pedidos atrasados', 'Maior pedido do ano', 'Pedidos em aberto'] });
}

function biggestOrder({ repo, today, q }) {
  const p = periodOf(q, today);
  const rows = repo.wh(`SELECT p.doc_num, MAX(p.card_name) AS card_name, p.doc_date, SUM(l.line_total) AS total
    FROM wh_po p JOIN wh_po_line l ON l.tenant_id = p.tenant_id AND l.doc_entry = p.doc_entry
    WHERE p.tenant_id = ? AND p.canceled = 0 AND p.doc_date >= ? AND p.doc_date <= ?
    GROUP BY p.doc_entry, p.doc_num, p.doc_date ORDER BY total DESC LIMIT 3`, p.from, p.to);
  if (!rows.length) return reply('biggest-order', `Não encontrei pedidos ${p.label}.`, { suggestions: SUGGEST_BUYER });
  const f = rows[0];
  return reply('biggest-order', `O maior pedido ${p.label} é o **${f.doc_num}**, de ${f.card_name}: ${money(f.total)}, emitido em ${br(f.doc_date)}.`,
    { rows: rows.map((r) => ({ label: `Pedido ${r.doc_num} · ${r.card_name}`, sub: br(r.doc_date), value: money(r.total) })),
      actions: [{ label: 'Abrir pedidos de compra', route: 'compras.orders' }], suggestions: ['Últimos pedidos', 'Quem é meu principal fornecedor?'] });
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
    sub: `${plural(r.days, 'dia', 'dias')} de atraso (entrega ${br(r.due_date)})`, value: money(r.open_value) })) };
}

function lateReply(ctx, v) {
  const late = lateOrders({ ...ctx, vendor: v && v.card_code });
  const who = v ? ` de ${v.card_name}` : '';
  if (!late.rows.length) return reply('late-orders', v ? `Boa notícia: não há pedidos atrasados${who}.` : 'Boa notícia: nenhum pedido em aberto está com a entrega vencida.', { vendor: v, suggestions: SUGGEST_BUYER });
  const worst = late.rows[0];
  const n = late.rows.length;
  const text = pick(ctx.rand, [
    `Há **${plural(n, 'pedido atrasado', 'pedidos atrasados')}**${who}, com ${money(late.total)} ainda em aberto.`,
    `${n === 1 ? 'Um pedido passou' : `${n} pedidos passaram`} do prazo de entrega${who}, e ${money(late.total)} segue em aberto.`
  ]) + ` O mais antigo é o ${worst.doc_num}${v ? '' : ` (${worst.card_name || worst.card_code})`}, ${plural(worst.days, 'dia', 'dias')} depois da data combinada.` +
    (worst.days >= 90 ? ' Pedido parado há tanto tempo costuma ser esquecido: vale confirmar com o fornecedor ou encerrar no SAP.' : ' Vale cobrar o fornecedor.');
  return reply('late-orders', text, { vendor: v, rows: late.list, actions: [{ label: 'Abrir pedidos de compra', route: 'compras.orders' }],
    suggestions: v ? [`Como está a ${v.card_name}?`, 'Quem é meu principal fornecedor?'] : [`Como está a ${worst.card_name || worst.card_code}?`, 'Quem é meu principal fornecedor?', 'Resumo de hoje'] });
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
  return reply('open-orders', `Há **${plural(count, 'pedido', 'pedidos')} com saldo em aberto**: ${money(total)} ainda a receber, distribuídos em ${plural(rows.length, 'fornecedor', 'fornecedores')}. ` +
    `Quem mais deve entregar é ${rows[0].card_name || rows[0].card_code} (${money(rows[0].open_value)}).`,
  { rows: rows.slice(0, 5).map((r) => ({ label: r.card_name || r.card_code, sub: plural(r.pos, 'pedido', 'pedidos'), value: money(r.open_value) })),
    actions: [{ label: 'Abrir pedidos de compra', route: 'compras.orders' }], suggestions: ['Pedidos atrasados', 'Últimos pedidos', 'Quem é meu principal fornecedor?'] });
}

function spend({ repo, today, q, rand }) {
  const p = periodOf(q, today);
  const tot = repo.wh(`SELECT SUM(l.line_total) AS total, COUNT(DISTINCT p.doc_entry) AS pos
    FROM wh_po p JOIN wh_po_line l ON l.tenant_id = p.tenant_id AND l.doc_entry = p.doc_entry
    WHERE p.tenant_id = ? AND p.canceled = 0 AND p.doc_date >= ? AND p.doc_date <= ?`, p.from, p.to)[0];
  if (!tot.pos) return reply('spend', `Não encontrei pedidos ${p.label} no espelho do SAP.`, { suggestions: ['Quanto gastei no ano passado?', ...SUGGEST_BUYER.slice(0, 2)] });
  const by = repo.wh(`SELECT substr(p.doc_date, 1, 7) AS ym, SUM(l.line_total) AS total FROM wh_po p
    JOIN wh_po_line l ON l.tenant_id = p.tenant_id AND l.doc_entry = p.doc_entry
    WHERE p.tenant_id = ? AND p.canceled = 0 AND p.doc_date >= ? AND p.doc_date <= ? GROUP BY ym ORDER BY ym DESC LIMIT 6`, p.from, p.to).reverse();
  const max = Math.max(...by.map((x) => Number(x.total || 0)), 1);
  const ticket = Number(tot.total || 0) / tot.pos;
  let text = pick(rand, [`Você comprou **${money(tot.total)}** ${p.label}, em ${plural(tot.pos, 'pedido', 'pedidos')}.`, `${cap(p.label)}, as compras somam **${money(tot.total)}** (${plural(tot.pos, 'pedido', 'pedidos')}).`]) +
    ` O ticket médio é ${money(ticket)}.`;
  if (by.length >= 2) {
    const a = Number(by[by.length - 1].total), b = Number(by[by.length - 2].total);
    if (b > 0) text += ` O último mês do período ${a >= b ? 'subiu' : 'caiu'} ${pct(Math.abs(a - b) / b)} frente ao anterior.`;
  }
  return reply('spend', text, {
    rows: by.length > 1 ? by.map((x) => ({ label: `${MONTHS[Number(x.ym.slice(5, 7)) - 1]}/${x.ym.slice(2, 4)}`, value: money(x.total), share: Number(x.total) / max })) : [],
    suggestions: ['Quem é meu principal fornecedor?', 'Quais itens mais compro?', 'Quanto gastei no mês passado?']
  });
}

function recommendations({ repo, roles }) {
  repo.housekeeping();
  const list = repo.listRecommendations({ status: 'PENDENTE', limit: 200 }).filter((x) => canSee(roles, x.audience));
  if (!list.length) return reply('recommendations', 'Nenhuma recomendação pendente para você agora. Tudo em dia. ✅', { suggestions: isBuyer(roles) ? SUGGEST_BUYER : SUGGEST_BASIC });
  const high = list.filter((x) => x.severity === 'alta').length;
  return reply('recommendations', `Você tem **${plural(list.length, 'recomendação pendente', 'recomendações pendentes')}**${high ? `, ${high} de prioridade alta` : ''}. Estas são as principais:`,
    { rows: list.slice(0, 4).map((x) => ({ label: x.title, sub: x.severity === 'alta' ? 'Prioridade alta' : x.severity === 'media' ? 'Prioridade média' : 'Prioridade baixa',
      value: x.impactBRL > 0 ? money(x.impactBRL) : '' })),
    actions: [{ label: 'Abrir recomendações', route: 'beto.inbox' }], suggestions: ['Pedidos atrasados', 'Quem é meu principal fornecedor?'] });
}

function dataQuality({ repo, roles }) {
  const list = repo.listRecommendations({ status: 'PENDENTE', skill: 'fiscal-data-quality', limit: 50 }).filter((x) => canSee(roles, x.audience));
  if (!list.length) return reply('data-quality', 'Não há pendências de cadastro (CFOP, UF do fornecedor ou depósito do item) no momento.', { suggestions: SUGGEST_BUYER });
  return reply('data-quality', `Encontrei **${plural(list.length, 'tipo de pendência de cadastro', 'tipos de pendência de cadastro')}** que podem travar o recebimento. Corrigir isso no SAP evita erro na entrada da mercadoria:`,
    { rows: list.map((x) => ({ label: x.title, sub: x.severity === 'alta' ? 'Prioridade alta' : 'Corrigir no SAP', value: '' })),
      actions: [{ label: 'Abrir recomendações', route: 'beto.inbox' }], suggestions: ['Resumo de hoje', 'Pedidos atrasados'] });
}

function vendorsCount({ repo, today }) {
  const t = repo.wh('SELECT COUNT(*) AS n, SUM(CASE WHEN active = 1 THEN 1 ELSE 0 END) AS act FROM wh_vendor WHERE tenant_id = ?')[0];
  const used = repo.wh('SELECT COUNT(DISTINCT card_code) AS n FROM wh_po WHERE tenant_id = ? AND canceled = 0 AND doc_date >= ?', `${today.getFullYear()}-01-01`)[0].n;
  return reply('vendors-count', `Há **${plural(t.act || 0, 'fornecedor ativo', 'fornecedores ativos')}** no cadastro, e ${used} deles receberam pedidos em ${today.getFullYear()}.`,
    { suggestions: ['Quem é meu principal fornecedor?', 'Pedidos em aberto'] });
}

// ---------------------------------------------------------------------------
// Fornecedor citado pelo nome ou código
// ---------------------------------------------------------------------------
function findVendor(vendors, n, raw) {
  const code = String(raw || '').match(/\bF\d{3,6}\b/i);
  if (code) { const v = vendors.find((x) => x.card_code.toUpperCase() === code[0].toUpperCase()); if (v) return { found: v }; }
  // código de qualquer formato (ex.: "FOR-0012"), desde que tenha número
  const typed = new Set(String(raw || '').toUpperCase().split(/[\s(),;?!]+/).filter((t) => t.length >= 3 && /\d/.test(t)));
  const byCode = typed.size && vendors.find((x) => typed.has(String(x.card_code).toUpperCase()));
  if (byCode) return { found: byCode };
  const words = new Set(n.split(' ').filter((t) => !CHAT_WORDS.has(t)));
  const scored = vendors.map((v) => {
    const toks = plain(v.card_name).split(' ').filter((t) => t.length >= 4 && !STOP.has(t) && !CHAT_WORDS.has(t));
    return { v, hit: toks.filter((t) => words.has(t)).length };
  }).filter((x) => x.hit > 0).sort((a, b) => b.hit - a.hit);
  if (!scored.length) return null;
  const ties = scored.filter((x) => x.hit === scored[0].hit);
  return ties.length === 1 ? { found: ties[0].v } : { ambiguous: ties.slice(0, 4).map((x) => x.v) };
}

function vendorDetail({ repo, today, rand }, v) {
  const y = today.getFullYear();
  const yr = repo.wh(`SELECT SUM(l.line_total) AS total, COUNT(DISTINCT p.doc_entry) AS pos, MAX(p.doc_date) AS last FROM wh_po p
    JOIN wh_po_line l ON l.tenant_id = p.tenant_id AND l.doc_entry = p.doc_entry
    WHERE p.tenant_id = ? AND p.canceled = 0 AND p.card_code = ? AND p.doc_date >= ?`, v.card_code, `${y}-01-01`)[0];
  const open = repo.wh(`SELECT COUNT(DISTINCT p.doc_entry) AS pos, SUM(COALESCE(l.open_qty, 0) * COALESCE(l.price, 0)) AS open_value FROM wh_po p
    JOIN wh_po_line l ON l.tenant_id = p.tenant_id AND l.doc_entry = p.doc_entry
    WHERE p.tenant_id = ? AND p.status = 'O' AND p.canceled = 0 AND l.line_status = 'O' AND COALESCE(l.open_qty, 0) > 0 AND p.card_code = ?`, v.card_code)[0];
  const late = lateOrders({ repo, today, vendor: v.card_code });
  const all = repo.wh(`SELECT SUM(l.line_total) AS total FROM wh_po p JOIN wh_po_line l ON l.tenant_id = p.tenant_id AND l.doc_entry = p.doc_entry
    WHERE p.tenant_id = ? AND p.canceled = 0 AND p.doc_date >= ?`, `${y}-01-01`)[0].total || 0;
  const rows = [
    { label: `Compras em ${y}`, sub: plural(yr.pos || 0, 'pedido', 'pedidos'), value: money(yr.total) },
    { label: 'Em aberto (a receber)', sub: plural(open.pos || 0, 'pedido', 'pedidos'), value: money(open.open_value) },
    { label: 'Atrasados', sub: late.rows.length ? `o mais antigo: ${plural(late.rows[0].days, 'dia', 'dias')}` : 'nenhum', value: late.rows.length ? money(late.total) : '—' }
  ];
  let text = `**${v.card_name}** (${v.card_code}): ${money(yr.total)} comprados em ${y}${all > 0 && yr.total > 0 ? `, ${pct(Number(yr.total) / all)} do total` : ''}.`;
  text += late.rows.length ? ` Atenção: **${plural(late.rows.length, 'pedido atrasado', 'pedidos atrasados')}** (${money(late.total)} em aberto), o mais antigo há ${plural(late.rows[0].days, 'dia', 'dias')}.` : pick(rand, [' Sem pedidos atrasados.', ' Nenhum pedido atrasado, entregas em dia.']);
  if (yr.last) text += ` Último pedido em ${br(yr.last)}.`;
  return reply('vendor-detail', text, { vendor: v, rows, actions: [{ label: 'Abrir pedidos de compra', route: 'compras.orders' }],
    suggestions: [late.rows.length ? `Pedidos atrasados de ${v.card_name}` : 'Quem é meu principal fornecedor?', 'Resumo de hoje'] });
}

// ---------------------------------------------------------------------------
// Dia a dia: cobrança, entregas, solicitações, preços e quem fornece
// ---------------------------------------------------------------------------
/** Texto de cobrança pronto para copiar. O Beto não envia: quem manda é o comprador, pelo canal dele. */
function chaseReply(c, v) {
  const t0 = ymd(c.today);
  if (!v) {
    const list = ins.lateByVendor(c.repo, c.today).vendors.slice(0, 5);
    if (!list.length) return reply('chase', 'Não há pedido vencido nos últimos 180 dias para cobrar.', { suggestions: SUGGEST_BUYER });
    return reply('chase', 'De quem é a cobrança? Estes são os fornecedores com mais valor vencido:', {
      rows: list.map((x) => ({ label: x.cardName, sub: `${plural(x.count, 'pedido', 'pedidos')} · ${x.count === 1 ? 'vencido' : 'mais antigo'} há ${plural(x.oldest, 'dia', 'dias')}`, value: money(x.value), ask: `Cobrar ${x.cardName} (${x.cardCode})`, go: 'Cobrar' })) });
  }
  const late = ins.dueBetween(c.repo, '1900-01-01', ins.addDays(c.today, -1)).filter((r) => r.card_code === v.card_code);
  if (!late.length) return reply('chase', `Nada a cobrar da **${v.card_name}**: não há pedido com entrega vencida.`, { vendor: v, suggestions: SUGGEST_BUYER });
  const shown = late.slice(-15).reverse();
  const who = firstName(c.ctx);
  const many = late.length > 1;
  const msg = `Olá, equipe ${v.card_name}, tudo bem?\n\nEstou revisando as entregas em aberto e ${many ? 'estes pedidos passaram' : 'este pedido passou'} da data combinada:\n\n` +
    shown.map((r) => `• Pedido ${r.doc_num}: entrega prevista para ${br(r.due_date)}`).join('\n') + (late.length > shown.length ? `\n• e mais ${late.length - shown.length} anteriores a esses` : '') +
    `\n\nPrecisamos ajustar nossa programação. Podem me confirmar a nova data de ${many ? 'cada um' : 'entrega'}? Se algo já foi enviado, me passem o número da nota. Se algum item não puder mais ser entregue, me avisem para buscarmos alternativa.\n\nObrigado,${who ? `\n${who}` : ''}`;
  const oldest = ins.daysBetween(late[0].due_date, t0);
  return reply('chase', `Deixei a cobrança da **${v.card_name}** pronta: ${many ? `${late.length} pedidos vencidos, o mais antigo` : '1 pedido vencido'} há ${plural(oldest, 'dia', 'dias')}. Confira, copie e mande pelo seu canal.` +
    (c.repo.syncState('po') ? ' Se alguma mercadoria chegou depois da última sincronização, tire da lista.' : ''),
  { vendor: v, copy: msg, actions: [{ label: 'Abrir pedidos de compra', route: 'compras.orders' }], suggestions: [`Como está a ${v.card_name}?`, 'Minha fila de hoje'] });
}

function dueSoon(c) {
  const t0 = ymd(c.today);
  const week = /hoje/.test(c.n) ? 0 : 7;
  const rows = ins.dueBetween(c.repo, t0, ins.addDays(c.today, week));
  const when = week ? 'nos próximos 7 dias' : 'hoje';
  if (!rows.length) return reply('due-soon', `Nenhuma entrega prevista para ${week ? 'os próximos 7 dias' : 'hoje'}.`, { suggestions: ['Pedidos atrasados', ...(week ? [] : ['Entregas previstas na semana'])] });
  const n0 = rows.filter((x) => x.due_date === t0).length;
  return reply('due-soon', `${plural(rows.length, 'pedido deve', 'pedidos devem')} chegar ${when}, somando **${money(rows.reduce((s, x) => s + Number(x.open_value || 0), 0))}**${week && n0 ? `. ${n0 === 1 ? 'Um deles é' : `${n0} são`} para hoje` : ''}. Confirmar antes sai mais barato do que cobrar depois.`,
    { rows: rows.slice(0, 6).map((x) => ({ label: `Pedido ${x.doc_num} · ${x.card_name || x.card_code}`, sub: x.due_date === t0 ? 'previsto para hoje' : `previsto para ${br(x.due_date)}`, value: money(x.open_value) })),
      actions: [{ label: 'Abrir recebimentos', route: 'compras.receipts' }], suggestions: ['Pedidos atrasados', 'Minha fila de hoje'] });
}

function openRequestsReply(c) {
  const list = ins.openRequests(c.repo, c.today);
  if (!list.length) return reply('open-requests', 'Não há solicitação de compra com item em aberto.', { suggestions: SUGGEST_BUYER });
  const over = list.filter((x) => x.left !== null && x.left < 0).length;
  const cons = ins.consolidable(c.repo);
  return reply('open-requests', `Há **${plural(list.length, 'solicitação em aberto', 'solicitações em aberto')}**${over ? `, ${over} já fora da data necessária` : ''}.` +
    (cons.length ? ` Antes de comprar uma a uma: **${plural(cons.length, 'item aparece', 'itens aparecem')} em mais de uma solicitação**. Eu juntaria para negociar volume.` : ''),
  { rows: list.slice(0, 6).map((x) => ({ label: `Solicitação ${x.doc_num}${x.requester ? ` · ${x.requester}` : ''}`, sub: `${x.n === 1 ? x.item_name || '1 item' : `${x.n} itens`}${x.left === null ? '' : x.left < 0 ? ` · necessária há ${plural(-x.left, 'dia', 'dias')}` : x.left === 0 ? ' · necessária hoje' : ` · necessária em ${plural(x.left, 'dia', 'dias')}`}`, value: '' })),
    actions: [cons.length ? { label: 'Abrir mesa de consolidação', route: 'compras.consolidation' } : { label: 'Nova cotação', route: 'compras.rfqNew' }], suggestions: ['Criar pedido de compra', 'Minha fila de hoje'] });
}

function priceReply(c) {
  const list = ins.priceAlerts(c.repo, c.today, { days: 30 });
  if (!list.length) return reply('price-alerts', 'Nenhum pedido em aberto dos últimos 30 dias saiu mais de 10% acima da compra anterior do mesmo item.', { suggestions: SUGGEST_BUYER });
  const total = list.reduce((s, x) => s + x.impact, 0);
  return reply('price-alerts', `**${plural(list.length, 'item saiu', 'itens saíram')} mais de 10% acima da compra anterior** nos pedidos abertos dos últimos 30 dias. A diferença soma ${money(total)}. O pedido ainda está aberto, dá tempo de renegociar.`,
    { rows: list.slice(0, 5).map((x) => ({ label: `${x.item_name || x.item_code} · +${pct(x.up)}`, sub: `Pedido ${x.doc_num} (${x.card_name}): ${money(x.price)}. Antes: ${money(x.prevPrice)} em ${br(x.prevDate)}, ${x.prevVendor}`, value: `+${money(x.impact)}` })),
      note: 'Confira se a unidade e a moeda são as mesmas nas duas compras antes de levar ao fornecedor.',
      actions: [{ label: 'Abrir pedidos de compra', route: 'compras.orders' }], suggestions: [`Quem vende ${list[0].item_name || list[0].item_code}?`, 'Minha fila de hoje'] });
}

/** "quem vende luva?": quem já forneceu o item, com o último preço de cada um. */
function whoSells(c, term) {
  const items = c.repo.wh('SELECT item_code, item_name FROM wh_item WHERE tenant_id = ? AND active = 1');
  const known = learning.alias(c.repo, 'item_alias', term);
  const singular = known ? known.code : plain(term).split(' ').filter((w) => !/^(o|a|os|as|de|do|da|um|uma|item|produto)$/.test(w)).map((w) => (w.length > 4 ? w.replace(/s$/, '') : w)).join(' ');
  let hit = match.contains(items, singular, (i) => i.item_code, (i) => i.item_name);
  if (!hit.length) hit = match.near(items, singular, (i) => i.item_name, 1);
  if (!hit.length) return reply('item-vendors', `Não achei "${String(term).slice(0, 60)}" entre os itens de compra. Tente outra palavra ou o código.`, { suggestions: SUGGEST_BUYER });
  if (hit.length > 1) {
    const withBuys = hit.filter((i) => ins.itemHistory(c.repo, i.item_code).length);
    if (withBuys.length) hit = withBuys;
  }
  if (hit.length > 1) return reply('item-vendors', `Achei ${hit.length} itens com esse nome${hit.length > 5 ? ' (mostrando 5)' : ''}. Qual deles?`, { suggestions: hit.slice(0, 5).map((i) => `Quem vende ${i.item_code}?`) });
  const it = hit[0];
  const list = ins.vendorsForItems(c.repo, [it.item_code], c.today).map((v) => ({ ...v, last: v.items.get(it.item_code) }));
  if (!list.length) return reply('item-vendors', `Ninguém vendeu **${it.item_name}** nos últimos 24 meses. Eu abriria uma cotação.`, { actions: [{ label: 'Nova cotação', route: 'compras.rfqNew' }], suggestions: SUGGEST_BUYER });
  const best = [...list].sort((a, b) => a.last.price - b.last.price)[0];
  const text = list.length === 1
    ? `Só a **${list[0].cardName}** vendeu **${it.item_name}** nos últimos 24 meses, a ${money(list[0].last.price)}. Sem comparação, eu cotaria com mais alguém.`
    : `**${it.item_name}**: ${list.length} fornecedores nos últimos 24 meses. O menor último preço é da **${best.cardName}**, ${money(best.last.price)} em ${br(best.last.date)}.`;
  return reply('item-vendors', text, { rows: list.slice(0, 5).map((v) => ({ label: v.cardName, sub: `${plural(v.orders, 'pedido', 'pedidos')} · último em ${br(v.last.date)}`, value: money(v.last.price) })),
    note: learning.rulesFor(c.repo, it.item_code).map((r) => `Regra da casa: "${r.term}" ${r.kind === 'rule_only' ? 'só com' : r.kind === 'rule_prefer' ? 'de preferência com' : 'nunca com'} **${r.name}**.`).join(' '),
    actions: [{ label: 'Nova cotação', route: 'compras.rfqNew' }], suggestions: ['Criar pedido de compra', 'Minha fila de hoje'] });
}

// ---------------------------------------------------------------------------
// Conversa: resumo do dia, cumprimentos, despedidas
// ---------------------------------------------------------------------------
function greetingWord(n, hour) {
  if (/\bbo[mn] dia\b/.test(n)) return 'Bom dia';
  if (/\bboa tarde\b/.test(n)) return 'Boa tarde';
  if (/\bboa noite\b/.test(n)) return 'Boa noite';
  const h = Number.isInteger(hour) && hour >= 0 && hour < 24 ? hour : new Date().getHours();
  return h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite';
}
const firstName = (ctx) => {
  const name = String((ctx && ctx.firstName) || '').replace(/[^\p{L}\p{N} .'-]/gu, '').trim().slice(0, 30);
  return name ? cap(name) : '';
};

function briefing(c) {
  const { repo, roles, ctx = {}, n = '', rand } = c;
  const name = firstName(ctx);
  const queue0 = isBuyer(roles) && hasData(repo) ? agenda.forUser(repo, c.userCode || '', c.today, { reviewer: roles.decider }) : [];
  const hello = `**${greetingWord(n, ctx.hour)}${name ? `, ${name}` : ''}!**`;
  const recs = repo.listRecommendations({ status: 'PENDENTE', limit: 200 }).filter((x) => canSee(roles, x.audience));
  if (queue0.length) {
    const act = queue0.filter((i) => !i.cleanup);
    const first = act[0] || queue0[0];
    const lead = act.length > 1 ? `Separei ${act.length} coisas para hoje, na ordem em que eu faria. Comece por **${lower(first.title)}**: ${first.why}.`
      : act.length ? `Hoje eu cuidaria de uma coisa: **${lower(first.title)}**, ${first.why}.`
        : 'Nada urgente hoje. Bom dia para arrumar a casa:';
    return reply('briefing', `${hello} ${lead}`, { rows: agenda.toRows(queue0), queue: true, agendaKeys: queue0.map((i) => i.key),
      actions: recs.length ? [{ label: `Abrir recomendações (${recs.length})`, route: 'beto.inbox' }] : [], suggestions: SUGGEST_BUYER.slice(1) });
  }
  const rows = [];
  const bits = [];
  let note = '';
  const compras = isBuyer(roles);
  const withData = hasData(repo);
  const high = recs.filter((x) => x.severity === 'alta').length;
  if (recs.length) rows.push({ label: 'Recomendações pendentes', value: String(recs.length), sub: high ? `${high} de prioridade alta` : 'nenhuma de prioridade alta' });
  if (high) bits.push(plural(high, 'recomendação de prioridade alta', 'recomendações de prioridade alta'));
  if (compras && withData) {
    const late = lateOrders({ ...c, limit: 3 });
    const op = openStats(repo);
    if (late.rows.length) {
      rows.push({ label: 'Pedidos atrasados', value: String(late.rows.length), sub: `${money(late.total)} em aberto` });
      bits.push(`${plural(late.rows.length, 'pedido atrasado', 'pedidos atrasados')} (${money(late.total)} em aberto)`);
    }
    if (op.count) rows.push({ label: 'Pedidos com saldo em aberto', value: String(op.count), sub: `${money(op.total)} a receber` });
    const top = recs.find((x) => x.severity === 'alta');
    if (top) note = `**Eu começaria por:** ${top.title}.`;
  }
  let lead;
  if (compras && !withData) lead = 'Ainda não tenho os dados do SAP desta empresa para montar o resumo de compras.';
  else if (bits.length) lead = pick(rand, [`O que merece sua atenção hoje: ${joinList(bits)}.`, `Para hoje, eu olharia primeiro: ${joinList(bits)}.`, `Hoje os pontos de atenção são ${joinList(bits)}.`]);
  else if (rows.length) lead = 'Nada urgente no radar. Veja o resumo:';
  else lead = pick(rand, ['Por enquanto está tudo em ordem, sem pendências à vista.', 'Tudo tranquilo por aqui: nada urgente no radar.']);
  return reply('briefing', `${hello} ${lead}`, { rows, note, actions: recs.length ? [{ label: 'Abrir recomendações', route: 'beto.inbox' }] : [], suggestions: compras ? SUGGEST_BUYER : SUGGEST_BASIC });
}

function help(roles) {
  return reply('help', isBuyer(roles)
    ? 'Eu leio os dados do SAP (somente leitura), monto sua fila do dia e preparo o próximo passo. Você pode pedir, do seu jeito, por exemplo:\n• **minha fila de hoje**: o que fazer primeiro e por quê\n• **cobrar um fornecedor**: eu escrevo a mensagem\n• **o que subiu de preço** e **quem vende** um item\n• **solicitações em aberto** e **entregas previstas**\n• **aprenda que…**: me ensina um apelido ou uma regra da casa\n• **principal fornecedor** (no ano, no mês, mês passado, últimos 3 meses…)\n• **quanto gastei** e **quais itens mais compro**\n• **pedidos atrasados**, **em aberto**, **últimos pedidos**, **maior pedido**\n• **criar pedido de compra** (eu monto o rascunho conversando e você emite)\n• **pendências de cadastro** (CFOP, UF, depósito)\n• o **nome de um fornecedor** para ver o resumo dele'
    : 'Posso mostrar as recomendações que dizem respeito a você. Consultas de fornecedores e valores são liberadas ao time de compras.',
  { suggestions: isBuyer(roles) ? [...SUGGEST_BUYER.slice(0, 2), ...MORE_BUYER.slice(0, 2)] : SUGGEST_BASIC });
}

/** Pergunta que não casou: tenta descobrir o assunto e pergunta de volta, em vez de só dizer que não sabe. */
function fallback(n, roles, rand) {
  const buyer = isBuyer(roles);
  if (buyer) {
    if (/fornecedor/.test(n)) return reply('unknown', 'Entendi que é sobre fornecedores, mas não peguei o que você quer saber. Posso mostrar o ranking, ou o resumo de um fornecedor específico:', { suggestions: ['Quem é meu principal fornecedor?', 'Pedidos atrasados', 'Quantos fornecedores tenho?'] });
    if (/pedido|compra|entrega/.test(n)) return reply('unknown', 'Entendi que é sobre pedidos. O que você quer ver?', { suggestions: ['Pedidos atrasados', 'Pedidos em aberto', 'Últimos pedidos', 'Maior pedido do ano'] });
    if (/gast|valor|dinheiro|custo|total/.test(n)) return reply('unknown', 'Entendi que é sobre valores. Posso mostrar o total do período e como ele evoluiu mês a mês:', { suggestions: ['Quanto gastei neste mês?', 'Quanto gastei no ano passado?', 'Quais itens mais compro?'] });
    if (/item|produto|material/.test(n)) return reply('unknown', 'Entendi que é sobre itens. Posso mostrar os que mais pesam nas compras:', { suggestions: ['Quais itens mais compro?', 'Quem é meu principal fornecedor?'] });
  }
  return reply('unknown', pick(rand, ['Não entendi bem essa. Eu cuido de compras: fornecedores, pedidos, gastos e as recomendações do Beto. Tente uma destas:', 'Essa eu ainda não sei responder. Posso ajudar com compras, por exemplo:']),
    { suggestions: buyer ? SUGGEST_BUYER : SUGGEST_BASIC });
}

// ---------------------------------------------------------------------------
// 3. Entendimento da pergunta (regras). É o único ponto que a camada de linguagem substituirá.
// ---------------------------------------------------------------------------
const GREET = /^(oi+|ola+|opa|e ai|ei|hey|hello|hi|salve|fala|alo|bo[mn] dia|boa tarde|boa noite|dia|tarde|noite|beto)\b/;

const WHO_SELLS = /\bquem (?:me |nos |ja |ainda )?(?:vende|vendeu|fornece|forneceu)\s+(.+)$|\bde quem (?:eu )?(?:compro|comprei|comprar)\s+(.+)$/;

/** Intenção por conteúdo; cumprimento/conversa só entram quando nada de conteúdo casou. */
function understand(n) {
  // pedir para CRIAR documento: o Beto não lança nada no SAP, leva para a tela certa
  if (/\b(criar|crie|cria|abrir|abra|fazer|faca|lancar|lance|incluir|registrar|emitir|gerar|nov[ao])\b.*\bsolicitac|\b(quero|preciso|gostaria)\b.*\b(uma )?solicitac\w* de compra/.test(n)) return 'create-request';
  if (/\b(criar|crie|cria|abrir|abra|fazer|faca|lancar|incluir|nov[ao]|gerar|montar)\b.*\bcotac/.test(n)) return 'create-rfq';
  if (/\bquem (e|eh) voce\b|\bo que (e|eh) voce\b|\bvoce (e|eh) (quem|o que|um)\b|\bo que voce (e|eh)\b|\bse apresent|\bquem (e|eh) (o )?beto\b|\bpara que voce serve\b|\bvoce e uma? (ia|robo|pessoa|humano)|\bseu nome\b|\bcomo (voce )?se chama\b/.test(n)) return 'who-bot';
  if (/\bquem sou eu\b|\bquem (e|eh) eu\b|\bmeu (perfil|usuario|acesso|nome)\b|\bcomo (eu )?me chamo\b|\bque (eu )?sou\b|\bmeu papel\b/.test(n)) return 'who-me';
  if (/\bo que (voce )?(ja )?(aprendeu|aprendi|tem aprendido)\b|\b(seu|seus|os) aprendizados?\b|^(esquece|esqueca|desaprend\w*)\b/.test(n)) return 'learned';
  if (/\b(minha|a) (fila|lista|agenda)\b|\bfila (de|do) (hoje|dia)\b|\bprioridades\b|\bo que (eu )?faco (agora|primeiro)\b/.test(n)) return 'briefing';
  if (/\bcobr(ar|e|o|anca|ancas)\b/.test(n)) return 'chase';
  if (/\bsolicitac\w*\b.*\b(abert|parad|vencid|atrasad|pendent)/.test(n) && !/aprov/.test(n)) return 'open-requests';
  if (/\b(entregas?|recebimentos?)\b.*\b(previst|programad|hoje|semana|proxim)|\bo que\b.*\b(chega|vai chegar)\b|\bprevisao de entrega/.test(n)) return 'due-soon';
  if (/\bsub(iu|iram|indo)\b|\baument(o|os|ou|aram)\b|\bprecos?\b.*\b(alt[oa]s?|acima|mudou|mudaram)\b|\balertas? de preco/.test(n)) return 'price-alerts';
  if (/\bquantos fornecedores\b|\bnumero de fornecedores\b|\bfornecedores (ativos|cadastrados)\b/.test(n)) return 'vendors-count';
  if (/\b(principal|principais|maior|maiores|top|ranking|melhor|melhores)\b.*\bfornecedor|\bfornecedor\w*\b.*\b(principal|principais|maior|maiores|top|ranking|mais compr)|\b(para|pra) quem\b.*\bcompr|\bcom quem\b.*\bcompr|\bonde\b.*\b(mais )?compr|\bconcentracao\b/.test(n)) return 'top-vendors';
  if (/\b(maior|mais caro)\b.*\b(pedido|compra)|\b(pedido|compra)\b.*\b(maior|mais caro)/.test(n)) return 'biggest-order';
  if (/\b(itens?|produtos?|materiais|material)\b.*\b(mais|maior|maiores|principais|top|pesam?)\b|\b(mais|maior|maiores|principais)\b.*\b(itens?|produtos?)\b|\bo que (mais )?(compro|comprei|compramos)\b/.test(n)) return 'top-items';
  if (/\b(ultimos?|recentes?|mais recentes?)\b.*\b(pedidos?|compras?)|\b(pedidos?|compras?)\b.*\b(recentes?|ultimos?)|\bultimo pedido\b/.test(n)) return 'recent-orders';
  if (/\batras|\bvencid|\bem atraso|\bpassou do prazo|\bnao (chegou|entreg)|\bfora do prazo/.test(n)) return 'late-orders';
  if (/\b(pedidos?|compras?)\b.*\b(abert[oa]s?|pendentes?|a receber)\b|\bsaldo em aberto|\bo que falta (chegar|receber)|\ba receber\b/.test(n)) return 'open-orders';
  if (/\b(quanto|total|valor|volume)\b.*\b(gast|compr|pedid)|\bgast(o|os|ei|amos|ou)\b|\bcomprei\b|\bcompramos\b|\binvest/.test(n)) return 'spend';
  if (/\b(cfop|sem uf|deposito|cadastro|dados fiscais|fiscal)\b/.test(n)) return 'data-quality';
  if (/\b(recomenda|alerta|atencao|pendencia|urgente|importante|sugest|prioridade)/.test(n)) return 'recommendations';
  if (/\bhoje\b|\b(resumo|resumir|panorama|visao geral|novidades?|atualiza\w*|status|situacao|como estamos|por onde (comeco|comecar))\b|\bo que\b.*\b(preciso|tenho que|devo|tem pra|tem que|temos que)\b.*\b(ver|fazer|olhar|resolver|analisar)\b/.test(n)) return 'briefing';
  if (/\b(ajuda|ajudar|o que (voce )?(sabe|faz|pode)|help|comandos|como funciona|o que (posso|da pra) perguntar|exemplos?)\b/.test(n)) return 'help';
  if (/\b(obrigad[oa]|valeu|brigad[oa]|thanks|agradec\w*)\b/.test(n)) return 'thanks';
  if (/\b(tchau|ate (mais|logo|amanha|a proxima)|falou|vou nessa|fui|era isso|so isso|encerrar)\b/.test(n)) return 'bye';
  if (/^(oi |ola |bo[mn] dia |boa tarde |boa noite |e ai )?(beto )?(opa |e ai |ei )?(tudo (bem|bom|certo|joia)|como (voce )?(vai|esta)|beleza|firmeza)( com voce)?$/.test(n)) return 'smalltalk';
  if (/^(ok|certo|entendi|show|legal|otimo|perfeito|massa|top|combinado|beleza|bacana|boa)( beto)?$/.test(n)) return 'ack';
  if (GREET.test(n) && n.split(' ').length <= 7) return 'greeting';
  return null;
}

const DATA_INTENTS = new Set(['top-vendors', 'late-orders', 'open-orders', 'spend', 'vendor-detail', 'vendor-late', 'top-items', 'recent-orders', 'biggest-order', 'vendors-count', 'chase', 'due-soon', 'open-requests', 'price-alerts', 'item-vendors', 'learned']);
const FOLLOW = new Set(['top-vendors', 'spend', 'top-items', 'biggest-order']);
const PRON = /\b(dele|dela|deles|delas|desse|dessa|deste|desta|esse fornecedor|este fornecedor)\b/;
const KNOWN = new Set(['who-bot', 'who-me', ...DATA_INTENTS, 'briefing', 'recommendations', 'data-quality', 'help']);

/**
 * Responde uma pergunta. `input` = { message?, intent?, ctx?: { firstName, hour, state } }.
 * `state` é o contexto devolvido na resposta anterior (perguntas de acompanhamento: "e no mês passado?", "e os atrasados dele?").
 * Nunca lança por falta de dados: devolve sempre uma resposta útil.
 */
function answer({ repo, roles, today = new Date(), rand = Math.random, userCode = '' }, input = {}) {
  const raw = String(input.message || '').slice(0, 500);
  const ctx = input.ctx && typeof input.ctx === 'object' ? input.ctx : {};
  const src = sourceOf(repo);
  const buyer = isBuyer(roles);
  const hasD = hasData(repo);
  const vendors = hasD && buyer ? repo.wh('SELECT card_code, card_name FROM wh_vendor WHERE tenant_id = ?') : [];
  const protect = new Set(vendors.flatMap((v) => plain(v.card_name).split(' ')));
  const n = fix(norm(raw), protect);
  const st = ctx.state && typeof ctx.state === 'object' ? ctx.state : {};
  const lastVendor = typeof st.vendorCode === 'string' ? vendors.find((v) => v.card_code === st.vendorCode) : null;
  const base = { repo, roles, today, q: n, n, ctx, rand, userCode };
  const done = (r) => {
    const { vendor: v, ...rest } = r;
    return { ...rest, source: src, state: { intent: KNOWN.has(r.intent) ? r.intent : undefined, vendorCode: v ? v.card_code : undefined } };
  };

  if (input.intent === 'briefing') return done(briefing(base));
  if (!n) return done(reply('empty', 'Pode perguntar. Por exemplo: "quem é meu principal fornecedor?".', { suggestions: buyer ? SUGGEST_BUYER : SUGGEST_BASIC }));

  let intent = understand(n);
  const sells = plain(raw).match(WHO_SELLS);
  if (sells) intent = 'item-vendors';
  let vendor = null;
  if (buyer && hasD && (!intent || ['late-orders', 'spend', 'recent-orders', 'open-orders', 'chase'].includes(intent))) {
    const al = learning.aliasIn(repo, raw); // vocabulário aprovado da empresa
    vendor = al ? { found: vendors.find((v) => v.card_code === al.code) } : findVendor(vendors, n, raw);
    if (!vendor && lastVendor && PRON.test(n)) vendor = { found: lastVendor };
    if (vendor && intent !== 'chase') intent = intent === 'late-orders' ? 'vendor-late' : 'vendor-detail';
  }
  // acompanhamento só com o período: "e no mês passado?", "e em 2025?"
  if (!intent && FOLLOW.has(st.intent) && PERIOD_WORDS.test(n)) intent = st.intent;
  if (!intent) intent = 'unknown';

  if (DATA_INTENTS.has(intent) && !buyer) {
    return done(reply('restricted', 'Essa consulta é liberada ao time de compras. Posso te mostrar as recomendações que dizem respeito a você.', { suggestions: SUGGEST_BASIC }));
  }
  if (DATA_INTENTS.has(intent) && !hasD) {
    return done(reply('no-data', 'Ainda não tenho os dados do SAP desta empresa. ' + (roles.admin
      ? 'Abra **Beto › Dados do SAP**, salve a conexão e clique em **Sincronizar agora**.'
      : 'Peça a um administrador do Beto para sincronizar os dados.'), { actions: roles.admin ? [{ label: 'Abrir o Beto', route: 'beto.inbox' }] : [] }));
  }

  const nm = firstName(ctx);
  const sug = buyer ? SUGGEST_BUYER : SUGGEST_BASIC;
  switch (intent) {
    case 'create-request': return done(reply('create-request', 'Para pedir material ou serviço, abra uma **nova solicitação de compra**: ela já segue as alçadas de aprovação do SAP. Eu só leio os dados (não lanço documentos), mas depois posso acompanhar com você.',
      { actions: [{ label: 'Nova solicitação', route: 'compras.new' }], suggestions: buyer ? ['Pedidos atrasados', 'Resumo de hoje'] : ['O que precisa da minha atenção?'] }));
    case 'create-rfq': return done(reply('create-rfq', 'Para cotar com vários fornecedores, abra uma **nova cotação online**: você escolhe os itens (das solicitações ou avulsos) e cada fornecedor recebe um link para informar preços.',
      { actions: [{ label: 'Nova cotação', route: 'compras.rfqNew' }], suggestions: ['Quem é meu principal fornecedor?', 'Resumo de hoje'] }));
    case 'who-bot': return done(reply('who-bot', `Sou o **Beto**, o assistente de compras do portal. Eu leio os dados do SAP (somente leitura) e te aviso do que merece atenção: pedidos atrasados, fornecedores, gastos, itens e pendências de cadastro. Não executo nada no SAP: quem decide é você.${nm ? ` E você, ${nm}, já pode me perguntar:` : ' Experimente:'}`, { suggestions: sug }));
    case 'who-me': {
      const perfis = [roles.admin && 'administrador do Beto', roles.decider && 'aprovador', roles.buyer && 'comprador', roles.receiver && 'recebimento'].filter(Boolean);
      return done(reply('who-me', `Você entrou como **${nm || 'usuário'}**${perfis.length ? `, com perfil de ${joinList(perfis)}` : ', com acesso básico ao Beto'}. ${isBuyer(roles) ? 'Pode me perguntar sobre fornecedores, pedidos e gastos.' : 'Posso mostrar as recomendações que dizem respeito a você.'}`, { suggestions: sug }));
    }
    case 'help': return done(help(roles));
    case 'thanks': return done(reply('thanks', pick(rand, ['Por nada!', 'Disponha!', 'Sempre que precisar.']) + ' Quer ver mais alguma coisa?', { suggestions: sug }));
    case 'bye': return done(reply('bye', pick(rand, [`Até mais${nm ? `, ${nm}` : ''}! Quando precisar, é só chamar.`, 'Valeu! Qualquer coisa, estou por aqui.', 'Até logo! Eu continuo de olho nos pedidos.'])));
    case 'smalltalk': return done(reply('smalltalk', pick(rand, ['Tudo certo por aqui! Quer ver o resumo de hoje?', `Tudo bem, e por aí${nm ? `, ${nm}` : ''}? Posso te mostrar o que tem de novo nas compras.`]), { suggestions: sug }));
    case 'ack': return done(reply('ack', pick(rand, ['Combinado.', 'Beleza!', 'Certo.']) + ' Se quiser ver mais alguma coisa, é só pedir.', { suggestions: sug }));
    case 'greeting': return done(briefing(base));
    case 'briefing': return done(briefing(base));
    case 'top-vendors': return done(topVendors(base));
    case 'top-items': return done(topItems(base));
    case 'recent-orders': return done(recentOrders(base));
    case 'biggest-order': return done(biggestOrder(base));
    case 'late-orders': return done(lateReply(base));
    case 'vendor-late':
      if (vendor.ambiguous) return done(reply('vendor-ambiguous', 'Encontrei mais de um fornecedor com esse nome. Qual deles?', { suggestions: vendor.ambiguous.map((v) => `Pedidos atrasados de ${v.card_name}`) }));
      return done(lateReply(base, vendor.found));
    case 'chase':
      if (vendor && vendor.ambiguous) return done(reply('vendor-ambiguous', 'Encontrei mais de um fornecedor com esse nome. Qual deles?', { suggestions: vendor.ambiguous.map((v) => `Cobrar ${v.card_name} (${v.card_code})`) }));
      return done(chaseReply(base, vendor && vendor.found));
    case 'learned': return done(learning.learned(repo));
    case 'due-soon': return done(dueSoon(base));
    case 'open-requests': return done(openRequestsReply(base));
    case 'price-alerts': return done(priceReply(base));
    case 'item-vendors': return done(whoSells(base, sells[1] || sells[2]));
    case 'open-orders': return done(openOrders(base));
    case 'spend': return done(spend(base));
    case 'vendors-count': return done(vendorsCount(base));
    case 'vendor-detail':
      if (vendor.ambiguous) {
        return done(reply('vendor-ambiguous', 'Encontrei mais de um fornecedor com esse nome. Qual deles?',
          { suggestions: vendor.ambiguous.map((v) => `Como está o fornecedor ${v.card_code} (${v.card_name})?`) }));
      }
      return done(vendorDetail(base, vendor.found));
    case 'recommendations': return done(recommendations(base));
    case 'data-quality': return done(dataQuality(base));
    default: return done(fallback(n, roles, rand));
  }
}

/** Perguntas que podem interromper a montagem de um pedido sem perder o rascunho. */
const ASIDE = new Set(['top-vendors', 'late-orders', 'open-orders', 'top-items', 'recent-orders', 'biggest-order', 'briefing', 'due-soon', 'open-requests', 'price-alerts', 'chase', 'help']);
const isAside = (message) => { const n = fix(norm(message)); return !/^\d|:/.test(String(message).trim()) && (WHO_SELLS.test(plain(message)) || ASIDE.has(understand(n))); };

module.exports = { isAside, answer, norm, fix, periodOf, understand, findVendor };
