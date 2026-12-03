'use strict';
/**
 * Indicadores (KPIs) de compras: 8 números que o gestor de compras acompanha todo dia.
 * Fonte: pedidos de compra (cabeçalho) do SAP, os mesmos do painel inicial, e as cotações online do portal.
 * Somente leitura. Cada KPI traz valor, comparação, semáforo (good | warn | bad | info) e uma leitura em uma frase.
 */
const round2 = (n) => Math.round(Number(n || 0) * 100) / 100;
const round1 = (n) => Math.round(Number(n || 0) * 10) / 10;
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const DAY = 864e5;
const days = (a, b) => Math.round((Date.parse(String(a).slice(0, 10)) - Date.parse(String(b).slice(0, 10))) / DAY);
const money = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const n1 = (v) => Number(v).toLocaleString('pt-BR', { maximumFractionDigits: 1 });
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const sum = (a, f = (x) => x.total) => a.reduce((s, o) => s + Number(f(o) || 0), 0);
const delta = (cur, prev) => (prev > 0 ? round1(((cur - prev) / prev) * 100) : null);

/**
 * @param {object} p orders (ano corrente), prevOrders (ano anterior), rfq ({saving,savingPct,awarded,count} ou null), today (Date)
 */
function compute({ orders = [], prevOrders = [], rfq = null, today = new Date() }) {
  const t0 = ymd(today);
  const year = today.getFullYear();
  const cutoff = `${year - 1}${t0.slice(4)}`;
  const valid = orders.filter((o) => o.status !== 'CANCELLED');
  const prevValid = prevOrders.filter((o) => o.status !== 'CANCELLED');
  const prevYtd = prevValid.filter((o) => o.date <= cutoff);
  const ytd = valid.filter((o) => o.date <= t0);

  const open = valid.filter((o) => o.status === 'OPEN');
  const late = open.filter((o) => o.dueDate && o.dueDate < t0).map((o) => ({ ...o, daysLate: days(t0, o.dueDate) })).sort((a, b) => b.daysLate - a.daysLate);
  const onTime = open.length - late.length;

  const byVendor = new Map();
  ytd.forEach((o) => {
    const v = byVendor.get(o.cardCode) || { cardCode: o.cardCode, cardName: o.cardName, total: 0, count: 0 };
    v.total += o.total; v.count += 1; byVendor.set(o.cardCode, v);
  });
  const vendors = [...byVendor.values()].sort((a, b) => b.total - a.total);
  const spend = round2(sum(ytd)), spendPrev = round2(sum(prevYtd));
  const top3 = vendors.slice(0, 3).reduce((s, v) => s + v.total, 0);
  const top3Pct = spend > 0 ? round1((top3 / spend) * 100) : null;

  const lead = (list) => {
    const l = list.filter((o) => o.dueDate && o.date && o.dueDate >= o.date).map((o) => days(o.dueDate, o.date));
    return l.length ? round1(l.reduce((s, x) => s + x, 0) / l.length) : null;
  };
  const leadNow = lead(ytd), leadPrev = lead(prevYtd);
  const ticket = ytd.length ? round2(spend / ytd.length) : null;
  const ticketPrev = prevYtd.length ? round2(spendPrev / prevYtd.length) : null;
  const openTotal = round2(sum(open)), lateTotal = round2(sum(late));
  const punctuality = open.length ? round1((onTime / open.length) * 100) : null;
  const lateShare = openTotal > 0 ? round1((lateTotal / openTotal) * 100) : 0;

  const kpis = [];
  const d1 = delta(spend, spendPrev);
  kpis.push({ id: 'spend', title: 'Compras no ano', kind: 'money', value: spend, status: 'info', delta: d1, deltaGood: null,
    sub: spendPrev > 0 ? `${money(spendPrev)} no mesmo período de ${year - 1}` : 'Sem base de comparação do ano anterior',
    reading: d1 === null ? 'Ainda não há histórico do ano passado para comparar.' : `${d1 >= 0 ? 'Gastando mais' : 'Gastando menos'} que no mesmo período de ${year - 1} (${d1 >= 0 ? '+' : ''}${n1(d1)}%). Confira se é volume, preço ou concentração.`,
    help: 'Soma dos pedidos de compra emitidos de 1º de janeiro até hoje, sem os cancelados.', route: 'compras.orders' });
  const d2 = delta(ytd.length, prevYtd.length);
  kpis.push({ id: 'orders', title: 'Pedidos emitidos', kind: 'int', value: ytd.length, status: 'info', delta: d2, deltaGood: null,
    sub: ticket !== null ? `Ticket médio ${money(ticket)}${ticketPrev ? ` (antes ${money(ticketPrev)})` : ''}` : 'Sem pedidos no ano',
    reading: ticket && ticketPrev ? (ticket > ticketPrev ? 'O ticket médio subiu: menos pedidos, de maior valor. Bom para negociar volume.' : 'O ticket médio caiu: mais pedidos pequenos. Vale agrupar compras e reduzir o trabalho operacional.') : 'Acompanhe o ticket médio para decidir quando agrupar compras.',
    help: 'Quantidade de pedidos emitidos no ano e o valor médio de cada um.', route: 'compras.orders' });
  kpis.push({ id: 'open', title: 'A receber (em aberto)', kind: 'money', value: openTotal, status: 'info', delta: null,
    sub: `${plural(open.length, 'pedido aguardando', 'pedidos aguardando')} entrega`,
    reading: open.length ? 'É o que você já comprou e ainda não chegou. Pesa no caixa e no estoque previsto.' : 'Nada pendente de entrega.',
    help: 'Valor total dos pedidos de compra que continuam em aberto no SAP.', route: 'compras.orders' });
  const lateStatus = !late.length ? 'good' : lateShare <= 15 ? 'warn' : 'bad';
  kpis.push({ id: 'late', title: 'Pedidos em atraso', kind: 'int', value: late.length, status: lateStatus, delta: null,
    sub: late.length ? `${money(lateTotal)} vencidos · o mais antigo há ${plural(late[0].daysLate, 'dia', 'dias')}` : 'Nenhum pedido com entrega vencida',
    reading: late.length ? `Cobre primeiro ${late[0].cardName || late[0].cardCode} (pedido ${late[0].docNum}). Pedido parado há muito tempo costuma ser esquecido: confirme a entrega ou encerre no SAP.` : 'Tudo dentro do prazo prometido.',
    help: 'Pedidos em aberto cuja data de entrega já passou. Meta: zero.', route: 'compras.orders' });
  const pStatus = punctuality === null ? 'info' : punctuality >= 90 ? 'good' : punctuality >= 75 ? 'warn' : 'bad';
  kpis.push({ id: 'punctuality', title: 'Carteira no prazo', kind: 'pct', value: punctuality, status: pStatus, delta: null,
    sub: open.length ? `${onTime} de ${open.length} pedidos em aberto estão no prazo` : 'Sem pedidos em aberto',
    reading: punctuality === null ? 'Sem pedidos em aberto para avaliar.' : punctuality >= 90 ? 'Fornecedores entregando dentro do combinado.' : 'Muita carteira vencida: revise os fornecedores que mais atrasam antes de emitir novos pedidos.',
    help: 'Percentual dos pedidos em aberto que ainda estão dentro da data de entrega. Meta: acima de 90%.', route: 'compras.orders' });
  const cStatus = top3Pct === null ? 'info' : top3Pct < 50 ? 'good' : top3Pct < 70 ? 'warn' : 'bad';
  kpis.push({ id: 'concentration', title: 'Concentração (top 3)', kind: 'pct', value: top3Pct, status: cStatus, delta: null,
    sub: vendors[0] ? `${vendors[0].cardName || vendors[0].cardCode}: ${n1(round1((vendors[0].total / spend) * 100))}% do gasto` : 'Sem compras no ano',
    reading: top3Pct === null ? 'Sem compras para avaliar.' : top3Pct >= 70 ? 'Dependência alta de poucos fornecedores: risco de abastecimento e pouca força de negociação. Cote alternativas.' : top3Pct >= 50 ? 'Concentração moderada. Acompanhe para não virar dependência.' : 'Compras bem distribuídas entre fornecedores.',
    help: 'Parcela do gasto do ano que está nos 3 maiores fornecedores. Abaixo de 50% é saudável.', route: 'parceiros.list' });
  const dl = leadNow !== null && leadPrev !== null ? round1(leadNow - leadPrev) : null;
  kpis.push({ id: 'leadtime', title: 'Prazo médio de entrega', kind: 'days', value: leadNow, status: 'info', delta: null, deltaAbs: dl, deltaGood: 'down',
    sub: leadPrev !== null ? `${n1(leadPrev)} dias em ${year - 1}` : 'Prazo prometido entre emissão e entrega',
    reading: leadNow === null ? 'Sem pedidos com data de entrega.' : dl !== null && dl > 2 ? 'Os prazos prometidos estão mais longos que no ano passado: antecipe as compras ou negocie prazo.' : 'Prazos de entrega estáveis em relação ao ano passado.',
    help: 'Média de dias entre a data do pedido e a data de entrega combinada com o fornecedor.', route: 'compras.orders' });
  const hasSaving = rfq && rfq.awarded > 0;
  kpis.push({ id: 'saving', title: 'Economia nas cotações', kind: 'money', value: hasSaving ? rfq.saving : null, status: hasSaving ? (rfq.saving > 0 ? 'good' : 'warn') : 'info', delta: null,
    sub: hasSaving ? `${rfq.savingPct !== null ? `${n1(rfq.savingPct)}% abaixo da média das propostas · ` : ''}${plural(rfq.awarded, 'cotação adjudicada', 'cotações adjudicadas')}` : 'Nenhuma cotação adjudicada no ano',
    reading: hasSaving ? 'Diferença entre o preço médio das propostas e o preço escolhido. Mostra o ganho de cotar antes de comprar.' : 'Sem cotações online adjudicadas, não dá para medir ganho de negociação. Cotar itens recorrentes é a forma mais rápida de gerar economia.',
    help: 'Para cada item adjudicado: (média das propostas − preço escolhido) × quantidade.', route: 'compras.rfqs' });

  const monthly = (list) => { const m = Array(12).fill(0); list.forEach((o) => { const i = Number(String(o.date).slice(5, 7)) - 1; if (i >= 0 && i < 12) m[i] += o.total; }); return m.map(round2); };
  const status = kpis.filter((k) => ['good', 'warn', 'bad'].includes(k.status));
  const alerts = status.filter((k) => k.status !== 'good').length;
  return {
    year, asOf: t0, generatedAt: new Date().toISOString(),
    summary: { alerts, tracked: status.length, headline: !alerts ? 'Operação de compras sob controle.' : `${plural(alerts, 'indicador pede', 'indicadores pedem')} atenção.` },
    kpis,
    monthly: { current: monthly(valid), previous: monthly(prevValid), upToMonth: today.getMonth() },
    topVendors: vendors.slice(0, 5).map((v) => ({ cardCode: v.cardCode, cardName: v.cardName, total: round2(v.total), count: v.count, share: spend > 0 ? round1((v.total / spend) * 100) : 0 })),
    lateOrders: late.slice(0, 5).map((o) => ({ entry: o.entry, docNum: o.docNum, cardCode: o.cardCode, cardName: o.cardName, dueDate: o.dueDate, daysLate: o.daysLate, total: round2(o.total) }))
  };
}

module.exports = { compute };
