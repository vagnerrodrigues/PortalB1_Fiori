'use strict';
/**
 * BETO — assistente de pedido de compra por conversa.
 * O Beto conduz a conversa (fornecedor, itens, quantidades, preço, prazo) e monta um RASCUNHO.
 * Ele NÃO emite o pedido: ao confirmar, o portal abre a tela "Novo pedido" já preenchida, e uma pessoa revisa
 * (filial, depósito, centro de custo) e emite pelo fluxo normal, com as alçadas de aprovação do SAP.
 * O estado da conversa viaja no cliente (ctx.state); o servidor não guarda nada entre as mensagens.
 */
const money = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const plain = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const pick = (rand, a) => a[Math.min(a.length - 1, Math.floor(rand() * a.length))];
const num = (s) => Number(String(s).replace(/\./g, (m, i, str) => (/,/.test(str) ? '' : m)).replace(',', '.'));

const START = /\b(criar|fazer|emitir|abrir|gerar|lancar|montar|registrar|novo|nova|incluir)\b.*\bpedido\b(?!.*venda)|\bpedido de compra\b.*\b(novo|criar|fazer)\b|\bquero comprar\b|\bpreciso comprar\b|\bvou comprar\b|\bcomprar\b.*\b(de|do|da|para)\b|\bnovo pedido\b/;
const CANCEL = /^(cancela|cancelar|cancele|desisti|desisto|esquece|esqueca|deixa pra la|deixa quieto|sair|parar|abandonar)\b/;
const CONFIRM = /^(confirmar?|confirmo|confirma|pode (emitir|abrir|seguir|criar|gerar)|fechou|fechado|pode ser|isso( mesmo)?|ok|sim|vamos|bora|manda ver|esta (certo|bom)|tudo certo)\b/;
const FILLER = /\b(o|a|os|as|um|uma|fornecedor|fornecedora|empresa|e|eh|seria|sera|do|da|de|pro|para|com|na|no|quero|comprar|pedido|criar|compra|nome|chama|chamado|chamada|codigo|cod)\b/g;
const UNITS = '(?:un|und|unid|unidades?|pc|pcs|pecas?|cx|caixas?|resmas?|kg|kgs|quilos?|m|metros?|l|lt|litros?|pacotes?|pct|rolos?|pares?|jogos?|kits?|galoes|galao)';
const SINGLE = (w) => w.replace(/(oes|aes)$/, 'ao').replace(/(res|zes)$/, (m) => m[0]).replace(/s$/, '');

const SUG_START = ['Cancelar'];
const reply = (text, state, extra = {}) => ({ text, state, rows: [], actions: [], suggestions: [], ...extra });

/** Compara com a última compra: avisa aumento e deixa claro quando o preço foi sugerido pelo histórico. */
function priceNote(l) {
  if (!l.unitPrice || !l.ref) return '';
  if (l.suggested) return ` · preço da última compra (${br(l.ref.date)})`;
  const up = l.unitPrice / l.ref.price - 1;
  if (Math.abs(up) < 0.05) return '';
  return ` · ${Math.round(Math.abs(up) * 100)}% ${up > 0 ? 'acima' : 'abaixo'} da última compra (${money(l.ref.price)} em ${br(l.ref.date)})`;
}
const br = (iso) => String(iso || '').slice(0, 10).split('-').reverse().join('/');

function rowsOf(st) {
  return (st.lines || []).map((l, i) => ({
    label: `${i + 1}. ${l.itemName || l.itemCode}`,
    sub: `${l.itemCode} · ${Number(l.quantity).toLocaleString('pt-BR')} ${l.uom || 'un'}${l.unitPrice ? ` × ${money(l.unitPrice)}` : ' · preço a informar'}${priceNote(l)}`,
    value: l.unitPrice ? money(l.quantity * l.unitPrice) : ''
  }));
}
const totalOf = (st) => (st.lines || []).reduce((s, l) => s + (l.unitPrice ? l.quantity * l.unitPrice : 0), 0);

function summary(st, lead, lookup) {
  if (!st.vendor) return askVendorForItems(st, lead, lookup);
  const broken = lookup && lookup.violations ? lookup.violations(st.vendor.cardCode, st.lines.map((l) => l.itemCode)) : [];
  const missingPrice = (st.lines || []).filter((l) => !l.unitPrice).length;
  const tot = totalOf(st);
  const high = (st.lines || []).filter((l) => l.unitPrice && l.ref && !l.suggested && l.unitPrice / l.ref.price >= 1.1);
  const text = `${lead ? `${lead} ` : ''}Rascunho do pedido para **${st.vendor.cardName}** (${st.vendor.cardCode}), entrega em ${st.dueDays} dias:` +
    `${tot ? ` total parcial ${money(tot)}.` : ''}${missingPrice ? ` ${missingPrice === 1 ? 'Falta o preço de 1 item' : `Faltam os preços de ${missingPrice} itens`} (você informa na tela, ou diga "preço do item 2 é 15,50").` : ''}` +
    `${high.length ? ` **Atenção ao preço:** ${high.length === 1 ? `${high[0].itemName} está` : `${high.length} itens estão`} bem acima da última compra. Vale negociar antes de emitir.` : ''}` +
    `${broken.length ? ` **Foge da regra da casa:** ${broken.map((b) => b.text).join('; ')}.` : ''}`;
  return reply(text, st, {
    rows: rowsOf(st),
    note: 'Diga **confirmar** para abrir a tela de pedido já preenchida, ou continue: adicione mais itens, "remover item 2", "prazo 15 dias", "observação: ...".',
    suggestions: ['Confirmar', 'Adicionar item', 'Mudar fornecedor', 'Cancelar']
  });
}

/** O estado vem do navegador: nunca confiar no formato. */
function sanitize(s) {
  const str = (v, n) => String(v === null || v === undefined ? '' : v).slice(0, n);
  const vend = (v) => (v && v.cardCode ? { cardCode: str(v.cardCode, 30), cardName: str(v.cardName, 100) } : null);
  const stp = ['vendor', 'pick-vendor', 'items', 'pick-item', 'review'].includes(s.step) ? s.step : 'vendor';
  return {
    flow: 'po', step: stp, vendor: vend(s.vendor), asked: s.asked ? str(s.asked, 60) : undefined, comments: str(s.comments, 200),
    dueDays: Math.min(Math.max(Number(s.dueDays) || 10, 1), 365),
    lines: (Array.isArray(s.lines) ? s.lines : []).slice(0, 40).map((l) => ({ itemCode: str(l.itemCode, 50), itemName: str(l.itemName, 120), uom: l.uom ? str(l.uom, 10) : null,
      quantity: Math.max(Number(l.quantity) || 0, 0), unitPrice: Number(l.unitPrice) > 0 ? Number(l.unitPrice) : null,
      suggested: !!l.suggested, ref: l.ref && Number(l.ref.price) > 0 ? { price: Number(l.ref.price), date: str(l.ref.date, 10) } : null })).filter((l) => l.itemCode && l.quantity > 0),
    queue: (Array.isArray(s.queue) ? s.queue : []).slice(0, 20).map((e) => ({ qty: Math.max(Number(e.qty) || 0, 0), desc: str(e.desc, 80), price: Number(e.price) > 0 ? Number(e.price) : null })).filter((e) => e.qty > 0 && e.desc),
    candidates: Array.isArray(s.candidates) ? s.candidates.slice(0, 5).map((c) => ({ cardCode: str(c.cardCode, 30), cardName: str(c.cardName, 100), itemCode: str(c.itemCode, 50), itemName: str(c.itemName, 120), uom: c.uom ? str(c.uom, 10) : null, price: Number(c.price) > 0 ? Number(c.price) : null })) : undefined
  };
}

/** "10 canetas azuis, 5 resmas de papel a4 a 22,50" -> [{qty, desc, price}] */
function parseEntries(raw) {
  const t = plain(raw).replace(/r\$\s*/g, ' r$ ');
  const chunks = t.split(/[;\n]|,\s+(?=\d+\s*(?:x\s*)?[a-z])|\s+e\s+(?=\d+\s*(?:x\s*)?[a-z])/).map((x) => x.trim()).filter(Boolean);
  const out = [];
  const bad = [];
  chunks.forEach((c) => {
    let price = null;
    const pm = c.match(/\s(?:a|por|@|preco|valor|r\$)\s*(?:r\$\s*)?(\d+(?:[.,]\d+)?)\s*(?:reais|cada|un|por unidade)?\s*$/);
    let body = c;
    if (pm && /\D/.test(c.slice(0, pm.index))) { price = num(pm[1]); body = c.slice(0, pm.index).trim(); }
    let m = body.match(new RegExp(`^(\\d+(?:[.,]\\d+)?)\\s*(?:x\\s*)?(${UNITS}\\b)?\\s*(?:de\\s+)?(.+)$`));
    let qty, desc;
    if (m && m[3] && !/^\d/.test(m[3])) { qty = num(m[1]); desc = m[3]; }
    else {
      m = body.match(new RegExp(`^(.+?)\\s+(?:x\\s*)?(\\d+(?:[.,]\\d+)?)\\s*(?:${UNITS}\\b)?$`));
      if (m) { qty = num(m[2]); desc = m[1]; }
    }
    if (qty > 0 && desc && desc.replace(/[^a-z0-9]/g, '').length >= 2) out.push({ qty, desc: desc.trim(), price });
    else if (/[a-z]{3,}/.test(c) && !FILLER_ONLY.test(c)) bad.push(c);
  });
  return { entries: out, bad };
}
const FILLER_ONLY = /^(adicionar( item)?|mais um|mais itens?|outro item|item|itens)$/;

async function pickItem(lookup, desc) {
  const known = lookup.aliasItem && lookup.aliasItem(desc);
  if (known) return [known];
  const toks = [...new Set(plain(desc).split(/[^a-z0-9]+/).filter((w) => w.length >= 2 && !/^(de|do|da|com|para|em|um|uma|os|as|e)$/.test(w)).map(SINGLE))];
  if (!toks.length) return [];
  const seed = [...toks].sort((a, b) => b.length - a.length)[0];
  const found = await lookup.items(seed);
  const scored = found.map((i) => {
    const name = plain(`${i.itemCode} ${i.itemName}`);
    return { i, score: toks.filter((w) => name.includes(w)).length };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score);
  if (!scored.length) return [];
  const top = scored[0].score;
  return scored.filter((x) => x.score === top).map((x) => x.i).slice(0, 5);
}

async function resolveQueue(st, lookup) {
  const notes = [];
  while (st.queue && st.queue.length) {
    const e = st.queue[0];
    const cands = await pickItem(lookup, e.desc);
    if (!cands.length) { notes.push(`não achei "${e.desc}" no cadastro`); st.queue.shift(); continue; }
    if (cands.length === 1) { await addLine(st, cands[0], e, lookup); st.queue.shift(); continue; }
    st.step = 'pick-item'; st.candidates = cands.map((c) => ({ itemCode: c.itemCode, itemName: c.itemName, uom: c.uom, price: c.lastPrice || c.price || null }));
    return reply(`Para "${e.desc}" (${e.qty}) encontrei mais de um item. Qual deles?`, st,
      { suggestions: [...st.candidates.map((c) => `item ${c.itemCode} - ${c.itemName}`), 'Pular este item'], note: notes.length ? `Obs.: ${notes.join('; ')}.` : '' });
  }
  st.step = 'review'; st.candidates = undefined;
  if (!st.lines.length) {
    return reply(`${notes.length ? `Não consegui incluir: ${notes.join('; ')}. ` : ''}Descreva os itens com a quantidade, por exemplo: **10 canetas azuis, 5 resmas de papel A4**.`, st, { suggestions: SUG_START });
  }
  const r = summary(st, '', lookup);
  if (notes.length) r.note = `Atenção: ${notes.join('; ')}. ${r.note}`;
  return r;
}

async function addLine(st, item, e, lookup) {
  const last = lookup.lastPrice ? lookup.lastPrice(item.itemCode, st.vendor && st.vendor.cardCode) : null;
  const price = e.price || (last && last.price) || item.lastPrice || item.price || null;
  const ref = last ? { price: last.price, date: last.date } : null;
  const uom = item.uom || (lookup.uom ? await lookup.uom(item.itemCode) : null);
  const ex = st.lines.find((l) => l.itemCode === item.itemCode);
  if (ex) { ex.quantity += e.qty; if (e.price) { ex.unitPrice = e.price; ex.suggested = false; } return; }
  st.lines.push({ itemCode: item.itemCode, itemName: item.itemName, uom: uom || null, quantity: e.qty, unitPrice: price, suggested: !e.price && !!price && !!ref, ref });
}

/** Itens anotados sem fornecedor: propõe quem já vendeu esses itens, em vez de só perguntar. */
function askVendorForItems(st, lead, lookup) {
  st.step = 'vendor'; st.candidates = undefined;
  const n = st.lines.length;
  const codes = st.lines.map((l) => l.itemCode);
  let list = lookup && lookup.vendorsForItems ? lookup.vendorsForItems(codes) : [];
  // regras da casa: quem a empresa escolheu vem primeiro, quem ela evita sai da lista
  const rules = lookup && lookup.rulesFor ? codes.flatMap((c) => lookup.rulesFor(c)) : [];
  const avoid = new Set(rules.filter((r) => r.kind === 'rule_avoid').map((r) => r.code));
  const chosen = rules.find((r) => r.kind === 'rule_only') || rules.find((r) => r.kind === 'rule_prefer');
  list = list.filter((v) => !avoid.has(v.cardCode));
  if (chosen) {
    const has = list.find((v) => v.cardCode === chosen.code) || { cardCode: chosen.code, cardName: chosen.name, items: new Map(), covers: 0, orders: 0 };
    list = [has, ...list.filter((v) => v !== has)];
  }
  list = list.slice(0, 4);
  const got = `${lead ? `${lead} ` : ''}Anotei ${n === 1 ? `**${Number(st.lines[0].quantity).toLocaleString('pt-BR')} × ${st.lines[0].itemName}**` : `**${n} itens**`}.`;
  if (!list.length) return reply(`${got} Não achei compra anterior ${n === 1 ? 'desse item' : 'desses itens'}. De qual **fornecedor** você quer comprar?`, st, { rows: rowsOf(st), suggestions: SUG_START });
  const f = list[0];
  if (chosen) {
    return reply(`${got} Pela regra da casa, "${chosen.term}" se compra ${chosen.kind === 'rule_only' ? 'só' : 'de preferência'} com **${chosen.name}**. Sigo com ele?`, st, {
      rows: rowsOf(st), suggestions: [...list.map((v) => `fornecedor ${v.cardCode} - ${v.cardName}`), 'Cancelar'] });
  }
  return reply(`${got} Quem já vendeu ${n === 1 ? 'esse item' : 'esses itens'}: eu iria de **${f.cardName}**${n > 1 ? `, que cobre ${f.covers} de ${n}` : ''}${f.orders > 1 ? ` e aparece em ${f.orders} pedidos` : ''}. Qual você escolhe?`, st, {
    rows: list.map((v) => { const p = v.items.get(st.lines[0].itemCode); return { label: v.cardName, sub: `${n > 1 ? `${v.covers} de ${n} itens · ` : ''}${v.orders} ${v.orders === 1 ? 'pedido' : 'pedidos'} em 24 meses${p && n === 1 ? ` · último em ${br(p.date)}` : ''}`, value: p && n === 1 ? money(p.price) : '' }; }),
    suggestions: [...list.map((v) => `fornecedor ${v.cardCode} - ${v.cardName}`), 'Cancelar'] });
}

/** Lista que começa com quantidade ("10 canetas, 5 resmas de papel"): é item, não nome de fornecedor. */
const looksLikeItems = (m) => /^\s*\d+([.,]\d+)?\s*(x\s*)?\s[a-zà-ú]{2,}/i.test(String(m)) && parseEntries(m).entries.length > 0;

async function chooseVendor(st, lookup, message) {
  const raw = String(message || '');
  const code = raw.match(/\b[Ff]\d{3,6}\b/);
  // toque numa sugestão: "fornecedor <código> - <nome>"
  const chip = raw.match(/^fornecedor\s+(\S+)\s+-\s/i);
  if (chip) {
    const c = (await lookup.vendors(chip[1])).find((x) => x.cardCode.toUpperCase() === chip[1].toUpperCase());
    if (c) return chosenFor(st, c, lookup);
  }
  if (/^(buscar|procurar|comecar|começar)\b.*\bite(m|ns)\b/i.test(raw)) {
    return reply('Boa. Me diga os itens com a quantidade (ex.: **10 canetas azuis, 5 resmas de papel A4**) e eu mostro quem já vendeu.', st, { suggestions: SUG_START });
  }
  if (looksLikeItems(raw)) {
    st.queue = [...(st.queue || []), ...parseEntries(raw).entries];
    return resolveQueue(st, lookup);
  }
  if (st.candidates && code) {
    const c = st.candidates.find((x) => x.cardCode.toUpperCase() === code[0].toUpperCase());
    if (c) return chosenFor(st, c, lookup);
  }
  const term = plain(raw).replace(/[^a-z0-9\s]/g, ' ').replace(FILLER, ' ').replace(/\s+/g, ' ').trim() || plain(raw).trim();
  if (!term) return reply('Para qual fornecedor? Escreva o nome (ou parte dele) e eu busco.', st, { suggestions: SUG_START });
  let found = await lookup.vendors(term);
  if (!found.length) {
    const words = term.split(' ').filter((w) => w.length >= 3).sort((a, b) => b.length - a.length);
    for (const w of words) { found = await lookup.vendors(w); if (found.length) break; }
  }
  if (found.length !== 1) st.asked = term;
  if (!found.length) {
    st.step = 'vendor'; st.candidates = undefined;
    const near = lookup.nearVendors ? lookup.nearVendors(term) : [];
    const byItem = st.lines.length ? [] : ['Buscar pelo item'];
    const chips = near.map((v) => `fornecedor ${v.cardCode} - ${v.cardName}`);
    return reply(`Não encontrei "${raw.slice(0, 60)}" entre os fornecedores ativos do SAP.${near.length ? ` ${near.length === 1 ? `O mais parecido é **${near[0].cardName}**. É esse?` : 'Os mais parecidos estão aqui embaixo. É algum deles?'}` : ''}` +
      `${byItem.length ? ' Se preferir, me diga o que quer comprar e eu mostro quem já vendeu.' : ''}`, st, {
      note: 'Fornecedor novo? O portal cadastra como **lead** e o time de cadastro converte no SAP. O rascunho fica guardado aqui enquanto isso.',
      actions: [{ label: 'Cadastrar parceiro', route: 'parceiros.new' }], suggestions: [...chips, ...byItem, 'Cancelar'] });
  }
  if (found.length === 1) { st.asked = undefined; return setVendor(st, found[0], lookup); }
  st.step = 'pick-vendor'; st.candidates = found.slice(0, 5).map((v) => ({ cardCode: v.cardCode, cardName: v.cardName }));
  return reply(`Encontrei ${found.length} fornecedores parecidos${found.length > 5 ? ' (mostrando 5)' : ''}. Qual deles?`, st,
    { suggestions: [...st.candidates.map((c) => `fornecedor ${c.cardCode} - ${c.cardName}`), 'Cancelar'] });
}

/** A pessoa escolheu numa lista depois de um termo que não resolvia sozinho: vira observação para o aprendizado. */
function chosenFor(st, v, lookup) {
  const term = st.asked;
  st.asked = undefined;
  const r = setVendor(st, v, lookup);
  if (term) r.observed = { kind: 'vendor_alias', term, code: v.cardCode };
  return r;
}

/** Trocar ou escolher o fornecedor depois dos itens: o preço sugerido passa a ser o dele. */
function reprice(st, lookup) {
  if (!lookup || !lookup.lastPrice) return;
  st.lines.forEach((l) => {
    const last = lookup.lastPrice(l.itemCode, st.vendor.cardCode);
    if (!last) return;
    l.ref = { price: last.price, date: last.date };
    if (l.suggested || !l.unitPrice) { l.unitPrice = last.price; l.suggested = true; }
  });
}

function setVendor(st, v, lookup) {
  st.vendor = { cardCode: v.cardCode, cardName: v.cardName }; st.candidates = undefined;
  if (st.lines && st.lines.length) { reprice(st, lookup); st.step = 'review'; return summary(st, v.learned ? `Entendi "${v.learned}" como ${v.cardName}.` : 'Fechado.', lookup); }
  st.step = 'items';
  return reply(`${v.learned ? `Entendi "${v.learned}" como ` : 'Fornecedor: '}**${v.cardName}** (${v.cardCode}). Agora descreva os itens com a quantidade, por exemplo: **10 canetas azuis, 5 resmas de papel A4**. Se souber o preço, diga "a 22,50".`, st,
    { suggestions: ['Cancelar'] });
}

/**
 * Trata uma mensagem do fluxo de pedido. Devolve null quando a mensagem não é do fluxo.
 * ctx: { message, state, lookup:{vendors,items}, today, rand }
 */
async function handle({ message, state, lookup, today = new Date(), rand = Math.random }) {
  const n = plain(message).replace(/[^a-z0-9\s$]/g, ' ').replace(/\s+/g, ' ').trim();
  let st = state && state.flow === 'po' ? sanitize(state) : null;
  if (!st) {
    if (!START.test(n)) return null;
    st = { flow: 'po', step: 'vendor', vendor: null, lines: [], queue: [], dueDays: 10, comments: '' };
    const direct = n.match(/\b(?:comprar|pedido)\b.*?\b(?:de|do|da|para|na|no)\s+(.{3,})$/);
    const hint = direct && !/\b(compra|pedido|fornecedor)\s*$/.test(direct[1]) ? direct[1] : '';
    const op = lookup.opening ? lookup.opening() : { requests: 0, consolidable: 0 };
    const recents = lookup.recentVendors ? lookup.recentVendors() : [];
    const lead = op.requests ? `Antes de começar do zero: há **${op.requests} ${op.requests === 1 ? 'solicitação em aberto' : 'solicitações em aberto'}**${op.consolidable ? `, com ${op.consolidable} ${op.consolidable === 1 ? 'item que dá' : 'itens que dão'} para juntar` : ''}. ` : pick(rand, ['Vamos montar o pedido. ', 'Bora criar o pedido de compra. ']);
    const first = reply(`${lead}${op.requests ? 'Se for um pedido novo, me diga' : 'Me diga'} o **fornecedor** ou já mande os **itens** (ex.: 10 canetas azuis) que eu mostro quem costuma vender.`, st, {
      actions: op.consolidable ? [{ label: 'Abrir mesa de consolidação', route: 'compras.consolidation' }] : [],
      suggestions: [...recents.map((v) => `fornecedor ${v.cardCode} - ${v.cardName}`), 'Cancelar'] });
    if (looksLikeItems(hint || n.replace(/^.*?\bcomprar\s+/, ''))) {
      st.queue = parseEntries(hint || n.replace(/^.*?\bcomprar\s+/, '')).entries;
      return resolveQueue(st, lookup);
    }
    if (hint) { const r = await chooseVendor(st, lookup, hint); if (r.state.vendor || r.state.step === 'pick-vendor') return r; }
    return first;
  }
  if (CANCEL.test(n)) return reply('Pedido cancelado, nada foi criado. Quando quiser, é só pedir um novo.', null, { suggestions: ['Criar pedido de compra', 'Resumo de hoje'], done: true });

  if (/^continuar( o)? (pedido|rascunho)$/.test(n)) {
    if (st.lines.length && st.vendor) return summary(st, 'Voltando ao pedido.', lookup);
    if (st.lines.length) return askVendorForItems(st, 'Voltando ao pedido.', lookup);
    if (!st.vendor) return reply('Voltando ao pedido: qual **fornecedor**, ou quais **itens**?', st, { suggestions: SUG_START });
    return setVendor(st, st.vendor, lookup);
  }
  if (st.step === 'vendor' || st.step === 'pick-vendor') return chooseVendor(st, lookup, message);

  if (st.step === 'pick-item') {
    if (/^(pular|ignorar|nenhum|nao quero)/.test(n)) { st.queue.shift(); return resolveQueue(st, lookup); }
    const code = String(message).match(/\bitem\s+([A-Za-z0-9._-]+)/i) || String(message).match(/\b([A-Za-z]{1,4}-\d{2,6})\b/);
    const cand = code && st.candidates.find((c) => c.itemCode.toLowerCase() === code[1].toLowerCase());
    const byNum = !cand && n.match(/^(\d)\b/) && st.candidates[Number(n.match(/^(\d)\b/)[1]) - 1];
    const pickd = cand || byNum;
    if (!pickd) return reply('Não entendi qual item. Toque em uma das opções ou escreva o código.', st, { suggestions: [...st.candidates.map((c) => `item ${c.itemCode} - ${c.itemName}`), 'Pular este item'] });
    await addLine(st, { itemCode: pickd.itemCode, itemName: pickd.itemName, uom: pickd.uom, price: pickd.price }, st.queue[0], lookup);
    const asked = st.queue[0].desc;
    st.queue.shift();
    const r = await resolveQueue(st, lookup);
    r.observed = { kind: 'item_alias', term: asked, code: pickd.itemCode };
    return r;
  }

  // etapa de itens / revisão
  if (/\b(mudar|trocar|alterar)\b.*\bfornecedor\b/.test(n)) { st.step = 'vendor'; return reply('Certo, qual o novo fornecedor? Escreva o nome (ou parte dele).', st, { suggestions: SUG_START }); }
  let m;
  if ((m = n.match(/\b(?:remov\w*|tirar|tira|excluir|apagar)\b.*?\bitem\s*(\d+)/))) {
    const i = Number(m[1]) - 1;
    if (!st.lines[i]) return reply(`Não existe o item ${m[1]} no rascunho.`, st, { suggestions: ['Confirmar', 'Cancelar'] });
    const gone = st.lines.splice(i, 1)[0];
    if (!st.lines.length) { st.step = 'items'; return reply(`Removi ${gone.itemName}. O rascunho ficou sem itens: descreva os itens com a quantidade.`, st, { suggestions: SUG_START }); }
    return summary(st, `Removi ${gone.itemName}.`, lookup);
  }
  if ((m = n.match(/\bitem\s*(\d+)\b.*?\b(?:quantidade|qtd|qtde|qde)\s*(?:e|eh|para|de)?\s*(\d+(?:[.,]\d+)?)/)) || (m = n.match(/\b(?:quantidade|qtd|qtde)\b.*?\bitem\s*(\d+)\b.*?\b(?:para|e|eh)\s*(\d+(?:[.,]\d+)?)/))) {
    const l = st.lines[Number(m[1]) - 1];
    if (l) { l.quantity = num(m[2]); return summary(st, `Quantidade do item ${m[1]} ajustada.`, lookup); }
  }
  if ((m = n.match(/\b(?:preco|valor)\b.*?\bitem\s*(\d+)\b.*?(\d+(?:[.,]\d+)?)\s*$/)) || (m = n.match(/\bitem\s*(\d+)\b.*?\b(?:preco|valor)\b.*?(\d+(?:[.,]\d+)?)\s*$/))) {
    const l = st.lines[Number(m[1]) - 1];
    if (l) { l.unitPrice = num(m[2]); l.suggested = false; return summary(st, `Preço do item ${m[1]} atualizado.`, lookup); }
  }
  if ((m = n.match(/\b(?:prazo|entrega|entregar)\b.*?(\d{1,3})\s*dias?/))) {
    st.dueDays = Math.min(Math.max(Number(m[1]), 1), 365);
    return summary(st, `Prazo de entrega: ${st.dueDays} dias.`, lookup);
  }
  if ((m = String(message).match(/\b(?:observa[cç][aã]o|obs|coment[aá]rio)\s*[:\-]\s*(.+)$/i))) {
    st.comments = m[1].slice(0, 200);
    return summary(st, 'Observação registrada.', lookup);
  }
  if (CONFIRM.test(n) && st.lines.length && st.vendor) {
    const due = new Date(today.getTime() + st.dueDays * 864e5);
    const handoff = {
      cardCode: st.vendor.cardCode, cardName: st.vendor.cardName, dueDate: ymd(due), comments: st.comments || 'Rascunho montado pelo Beto',
      lines: st.lines.map((l) => ({ itemCode: l.itemCode, itemName: l.itemName, uom: l.uom, quantity: l.quantity, unitPrice: l.unitPrice }))
    };
    return reply(`Pronto! Abri o **Novo pedido** com o rascunho de ${st.lines.length} ${st.lines.length === 1 ? 'item' : 'itens'} para ${st.vendor.cardName}. Falta você conferir **filial, depósito e centro de custo** e clicar em Emitir: o Beto não emite pedidos sozinho.`, null,
      { handoff, done: true, suggestions: ['Resumo de hoje'] });
  }
  if (/^(adicionar|incluir|mais)( um)?( item| itens)?$/.test(n)) {
    st.step = 'items';
    return reply('Pode mandar os itens que faltam, com a quantidade (ex.: **3 grampeadores**).', st, { suggestions: ['Cancelar'] });
  }

  const { entries, bad } = parseEntries(message);
  if (!entries.length) {
    return reply(bad.length ? `Não identifiquei a quantidade em: ${bad.map((b) => `"${b}"`).join(', ')}. Escreva a quantidade antes do item, por exemplo: **10 canetas azuis**.`
      : 'Não entendi. Descreva os itens com a quantidade (ex.: **10 canetas azuis, 5 resmas de papel A4**) ou diga **confirmar**.', st,
    { suggestions: st.lines.length ? ['Confirmar', 'Cancelar'] : SUG_START });
  }
  st.queue = [...(st.queue || []), ...entries];
  const r = await resolveQueue(st, lookup);
  if (bad.length) r.note = `Não identifiquei a quantidade de: ${bad.join('; ')}. ${r.note || ''}`.trim();
  return r;
}

module.exports = { handle, parseEntries, START };
