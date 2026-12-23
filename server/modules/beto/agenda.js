'use strict';
/**
 * BETO — fila do dia do comprador: junta o que pede ação, em ordem, cada item com o motivo e o próximo passo.
 * Só lê o espelho. O próximo passo é uma pergunta ao Beto (`ask`) ou uma tela do portal (`route`): nada é executado aqui.
 *
 * Ordem = urgência do tipo + peso do valor (até 30 pontos). Pedidos vencidos há mais de 180 dias viram UMA linha
 * de limpeza no fim da fila: tratá-los como cobrança enterraria o que importa hoje.
 */
const ins = require('./insights');

const money = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const br = (iso) => String(iso || '').slice(0, 10).split('-').reverse().slice(0, 2).join('/');
const pl = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const weight = (v) => Math.min(30, 7 * Math.log10(1 + Math.max(0, Number(v || 0)) / 100));
const MAX = 6;

function build(repo, today = new Date()) {
  const t0 = ins.ymd(today);
  const out = [];
  const late = ins.lateByVendor(repo, today);
  late.vendors.map((v) => ({
    key: `late:${v.cardCode}`, score: 50 + weight(v.value) + Math.min(10, v.oldest / 9), value: v.value,
    title: `Cobrar ${v.cardName}`, why: v.count === 1 ? `1 pedido vencido há ${pl(v.oldest, 'dia', 'dias')}` : `${v.count} pedidos vencidos, o mais antigo há ${v.oldest} dias`,
    ask: `Cobrar ${v.cardName} (${v.cardCode})`, label: 'Ver cobrança'
  })).sort((a, b) => b.score - a.score).slice(0, 3).forEach((x) => out.push(x));

  const alerts = ins.priceAlerts(repo, today);
  if (alerts.length) {
    const a = alerts[0];
    const impact = alerts.reduce((s, x) => s + x.impact, 0);
    out.push({ key: `price:${a.doc_entry}:${a.item_code}`, score: 48 + weight(impact), value: impact,
      title: alerts.length === 1 ? `Rever o preço de ${a.item_name || a.item_code}` : `Rever ${alerts.length} preços que subiram`,
      why: `${a.item_name || a.item_code}: ${Math.round(a.up * 100)}% acima da compra anterior (pedido ${a.doc_num})`, ask: 'O que subiu de preço?', label: 'Ver preços' });
  }

  const reqs = ins.openRequests(repo, today).filter((r) => r.left !== null && r.left <= 3 && r.left >= -180);
  if (reqs.length) {
    const over = reqs.filter((r) => r.left < 0).length;
    out.push({ key: `req:${reqs.map((r) => r.doc_entry).sort((a, b) => a - b).join('.').slice(0, 80)}`, score: over ? 58 : 45, value: null,
      title: `Atender ${pl(reqs.length, 'solicitação', 'solicitações')} no limite`,
      why: over ? `${pl(over, 'já passou', 'já passaram')} da data necessária` : `data necessária até ${br(reqs[reqs.length - 1].req_date)}`,
      ask: 'Solicitações em aberto', label: 'Ver solicitações' });
  }

  const due = ins.dueBetween(repo, t0, ins.addDays(today, 2));
  if (due.length) {
    const now = due.filter((d) => d.due_date === t0).length;
    const v = due.reduce((s, d) => s + Number(d.open_value || 0), 0);
    out.push({ key: `due:${t0}`, score: (now ? 42 : 30) + weight(v) / 2, value: v, title: `Confirmar ${pl(due.length, 'entrega', 'entregas')} até ${br(ins.addDays(today, 2))}`,
      why: now ? `${pl(now, 'prevista', 'previstas')} para hoje` : 'previstas para os próximos 2 dias', ask: 'Entregas previstas', label: 'Ver entregas' });
  }

  const cons = ins.consolidable(repo);
  if (cons.length) {
    out.push({ key: `cons:${cons.map((c) => c.item_code).sort().join('.').slice(0, 80)}`, score: 34 + Math.min(10, cons.length), value: null,
      title: `Juntar ${pl(cons.length, 'item pedido', 'itens pedidos')} em várias solicitações`, why: `${cons[0].item_name || cons[0].item_code} está em ${cons[0].reqs} solicitações: mais volume para negociar`,
      route: 'compras.consolidation', label: 'Abrir mesa' });
  }

  if (late.old.count) {
    out.push({ key: `old:${t0.slice(0, 7)}`, score: 5, value: late.old.value, cleanup: true, title: `Limpar ${pl(late.old.count, 'pedido parado', 'pedidos parados')} há mais de 180 dias`,
      why: 'provavelmente esquecidos: encerre no SAP o que não vem mais', route: 'compras.orders', label: 'Abrir pedidos' });
  }
  return out.sort((a, b) => b.score - a.score);
}

/** Fila do usuário: sem o que ele adiou, marcando o que ainda não viu hoje. */
function forUser(repo, userCode, today = new Date(), { reviewer = false } = {}) {
  const t0 = ins.ymd(today);
  const st = repo.agendaState(userCode);
  const all = build(repo, today);
  const wait = reviewer ? repo.knowledge({ status: 'PROPOSTO' }) : [];
  if (wait.length) {
    all.push({ key: `learn:${wait.length}:${wait[0].id}`, score: 25, value: null, title: `Revisar ${pl(wait.length, 'aprendizado', 'aprendizados')} do Beto`,
      why: 'só passo a usar o que você aprovar', route: 'beto.inbox', tab: 'learn', label: 'Revisar' });
    all.sort((a, b) => b.score - a.score);
  }
  return all.filter((i) => { const s = st.get(i.key); return !(s && s.snoozeUntil && s.snoozeUntil > t0); })
    .slice(0, MAX).map((i) => ({ ...i, isNew: (st.get(i.key) || {}).seenDay !== t0 }));
}

/** Linhas para desenhar no chat */
const toRows = (items) => items.map((i) => ({ key: i.key, label: i.title, sub: i.why, value: i.value > 0 ? money(i.value) : '', ask: i.ask, route: i.route, tab: i.tab, go: i.label }));

module.exports = { build, forUser, toRows };
