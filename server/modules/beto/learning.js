'use strict';
/**
 * BETO — aprendizado com crivo humano (base exclusiva de cada empresa, sem IA externa e sem rede).
 *
 * O que aprende: vocabulário (apelido de fornecedor ou item) e regras da casa (só, preferir ou evitar fornecedor para um item).
 * De onde vem:   "ensinado" (alguém disse no chat) ou "observado" (a mesma escolha feita MIN_SEEN vezes).
 * Crivo:         tudo nasce fora de uso. OBSERVANDO -> PROPOSTO -> ATIVO | RECUSADO; ATIVO -> REMOVIDO | SUBSTITUIDO.
 *                Só ATIVO influencia respostas. Recusado não volta por observação, só se alguém ensinar de novo.
 * Alvo:          sempre um código que existe no espelho. Texto livre não é guardado como conhecimento.
 */
const match = require('./match');

const MIN_SEEN = 2;
const RULES = ['rule_only', 'rule_prefer', 'rule_avoid'];
const KINDS = ['vendor_alias', 'item_alias', ...RULES];
const COMMON = new Set(['fornecedor', 'fornecedores', 'pedido', 'pedidos', 'compra', 'compras', 'item', 'itens', 'produto', 'produtos', 'cotacao', 'solicitacao', 'cancelar', 'confirmar', 'sim', 'nao', 'hoje', 'tudo', 'outro', 'esse', 'este']);

/** chave de comparação: sem acento, maiúscula ou plural simples */
const keyOf = (s) => match.plain(s).split(' ').filter((w) => !/^(o|a|os|as|de|do|da|um|uma)$/.test(w)).map((w) => (w.length > 4 ? w.replace(/s$/, '') : w)).join(' ');
const clean = (s) => String(s || '').replace(/["“”'‘’]/g, '').replace(/[\s.,;:!?]+$/, '').trim().slice(0, 80);
const validTerm = (t) => { const k = keyOf(t); return k.length >= 3 && !COMMON.has(match.plain(t)) && !COMMON.has(k); };

const vendorsOf = (repo) => repo.wh('SELECT card_code AS code, card_name AS name FROM wh_vendor WHERE tenant_id = ? AND active = 1');
const itemsOf = (repo) => repo.wh('SELECT item_code AS code, item_name AS name FROM wh_item WHERE tenant_id = ? AND active = 1');
const find = (list, term) => match.contains(list, term, (x) => x.code, (x) => x.name || x.code);
const findItems = (repo, term) => find(itemsOf(repo), keyOf(term));
const targetsOf = (repo, kind) => (kind === 'item_alias' ? itemsOf(repo) : vendorsOf(repo));

// ---------- entender o que foi ensinado ----------
const PREFIX = /^(?:beto[\s,:]+)?(?:aprend[ae]|anot[ae]|lembr[ae](?:-se)?|guard[ae]|regra(?: da casa)?)(?:\s+que|\s*:)?\s+/i;
const WHEN = /^(?:beto[\s,:]+)?quando (?:eu|a gente|algu[eé]m) (?:disser|falar|escrever|digo|falo|escrevo)\s+(.+?)\s*,?\s+(?:é|eh|quer dizer|significa|entenda|quero dizer|me refiro (?:a|à|ao))\s+(?:(?:a|o|como)\s+)?(.+)$/i;
const AVOID = /^(?:nunca|n[aã]o)\s+(?:comprar?|compre|pedir|pe[cç]a)\s+(.+?)\s+(?:com|da|do|de|na|no)\s+(?:(?:a|o)\s+)?(.+)$/i;
const ONLY = /^(?:(?:comprar?|compre)\s+)?(.+?)\s+(?:(?:é|eh)\s+)?(s[oó]|somente|apenas|sempre|de prefer[eê]ncia)\s+(?:(?:comprar?|compre)\s+)?(?:com|da|do|de|na|no)\s+(?:(?:a|o)\s+)?(.+)$/i;
const SAME = /^(.+?)\s+(?:é o mesmo que|significa|quer dizer)\s+(?:(?:a|o)\s+)?(.+)$/i;
const IS = /^(.+?)\s*(?:=|\s(?:é|eh)\s)\s*(?:(?:a|o)\s+)?(.+)$/i;

/** null = não é ensinamento. sure = a pessoa pediu para aprender (merece resposta mesmo se não der para entender). */
function parse(message) {
  const raw = String(message || '').trim();
  let m = raw.match(WHEN);
  if (m) return { sure: true, op: 'alias', term: clean(m[1]), target: clean(m[2]) };
  const sure = PREFIX.test(raw);
  const t = raw.replace(PREFIX, '');
  if ((m = t.match(AVOID))) return { sure, op: 'rule_avoid', term: clean(m[1]), target: clean(m[2]) };
  if ((m = t.match(ONLY)) && !/^(quero|preciso|vou|mostr|list|pedidos?\b)/i.test(m[1])) return { sure, op: /^(s[oó]|somente|apenas)$/i.test(m[2]) ? 'rule_only' : 'rule_prefer', term: clean(m[1]), target: clean(m[3]) };
  if ((m = t.match(SAME)) || (sure && (m = t.match(IS)))) return { sure, op: 'alias', term: clean(m[1]), target: clean(m[2]) };
  return sure ? { sure, op: null } : null;
}
/** Pedido explícito de aprender: pode interromper a montagem de um pedido. */
const isExplicit = (message) => PREFIX.test(String(message).trim()) || WHEN.test(String(message).trim());

const VERB = { rule_only: 'só com', rule_prefer: 'de preferência com', rule_avoid: 'nunca com' };
function sentence(k) {
  if (k.kind === 'vendor_alias') return `"${k.term}" é o fornecedor **${k.name}** (${k.code})`;
  if (k.kind === 'item_alias') return `"${k.term}" é o item **${k.name}** (${k.code})`;
  return `comprar "${k.term}" ${VERB[k.kind]} **${k.name}** (${k.code})`;
}

const REVIEW = [{ label: 'Revisar aprendizado', route: 'beto.inbox', tab: 'learn' }];
const say = (intent, text, extra = {}) => ({ intent, text, rows: [], actions: [], suggestions: [], ...extra });
const HOW = 'Me ensine assim: **aprenda que embra é a Embramec**, **aprenda que luva é só com a F0002** ou **aprenda que nunca comprar parafuso da F0003**.';

/** Trata um ensinamento. Devolve a resposta do chat, ou null quando a mensagem não é um ensinamento. */
function teach(repo, message, user) {
  const p = parse(message);
  if (!p) return null;
  const no = (text, extra) => (p.sure ? say('teach-help', text, extra) : null); // frase ambígua sem pedido explícito: segue a conversa normal
  if (!p.op || !p.term || !p.target) return no(`Quero aprender, mas não entendi a relação. ${HOW}`);
  if (!validTerm(p.term)) return no(`"${p.term}" é curto ou comum demais para virar aprendizado: ia confundir outras conversas. Use um termo mais específico.`);
  let vend = find(vendorsOf(repo), p.target);
  let kind = p.op;
  if (p.op === 'alias') {
    kind = 'vendor_alias';
    if (!vend.length) { vend = findItems(repo, p.target); kind = 'item_alias'; }
  } else {
    const covered = findItems(repo, p.term);
    const viaAlias = active(repo, ['item_alias']).some((k) => k.term_key === keyOf(p.term));
    if (!covered.length && !viaAlias) return no(`Não achei item com "${p.term}" no nome ou no código, então a regra nunca seria usada. Que palavra aparece no cadastro do item?`);
  }
  if (!vend.length) return no(`Não achei "${p.target}" no cadastro. Tente o nome como está no SAP ou o código.`);
  if (vend.length > 1) {
    return no(`"${p.target}" bate com ${vend.length} cadastros. Qual deles?`, { suggestions: vend.slice(0, 4).map((v) => (p.op === 'alias' ? `Aprenda que ${p.term} é ${v.code}`
      : p.op === 'rule_avoid' ? `Aprenda que nunca comprar ${p.term} de ${v.code}` : `Aprenda que ${p.term} ${p.op === 'rule_only' ? 'só' : 'sempre'} com ${v.code}`)) });
  }
  const k = { kind, term: p.term, term_key: keyOf(p.term), code: vend[0].code, name: vend[0].name || vend[0].code };
  const r = record(repo, k, user, 'ensinado');
  if (r.status === 'ATIVO') return say('teach', `Isso eu já sei: ${sentence(k)}.`, { actions: REVIEW });
  const n = RULES.includes(kind) ? findItems(repo, p.term).length : 0;
  return say('teach', `Entendi: ${sentence(k)}.${n ? ` Vale para ${n} ${n === 1 ? 'item' : 'itens'} do cadastro.` : ''} Deixei **para revisão**: só passo a usar depois que alguém aprovar.`, { actions: REVIEW });
}

/** Registra um aprendizado (ensinado ou observado). Nunca ativa nada. */
function record(repo, k, user, origin) {
  const same = repo.knowledge({}).filter((x) => x.kind === k.kind && x.term_key === k.term_key && x.code === k.code);
  const live = same.find((x) => ['ATIVO', 'PROPOSTO', 'OBSERVANDO'].includes(x.status));
  if (live) {
    if (live.status === 'ATIVO') return live;
    const seen = live.seen + (origin === 'observado' ? 1 : 0);
    const status = origin === 'ensinado' || seen >= MIN_SEEN ? 'PROPOSTO' : live.status;
    return repo.updateKnowledge(live.id, { seen, status, origin: origin === 'ensinado' ? 'ensinado' : live.origin }, user, status !== live.status ? 'LEARN_PROPOSED' : null);
  }
  if (origin === 'observado' && same.some((x) => ['RECUSADO', 'REMOVIDO'].includes(x.status))) return same[0];
  return repo.insertKnowledge({ ...k, origin, seen: origin === 'observado' ? 1 : 0, status: origin === 'ensinado' ? 'PROPOSTO' : 'OBSERVANDO' }, user);
}

/** Escolha feita na conversa ("embraer" -> tocou em Embramec). O alvo é conferido no espelho: o estado vem do navegador. */
function observe(repo, l, user) {
  if (!l || !['vendor_alias', 'item_alias'].includes(l.kind) || !validTerm(clean(l.term))) return null;
  const t = targetsOf(repo, l.kind).find((x) => x.code === l.code);
  if (!t) return null;
  const term = clean(l.term);
  if (match.plain(term) === match.plain(t.name) || match.plain(term) === match.plain(t.code)) return null;
  return record(repo, { kind: l.kind, term, term_key: keyOf(term), code: t.code, name: t.name || t.code }, user, 'observado');
}

// ---------- uso (só o que foi aprovado) ----------
const active = (repo, kinds) => repo.knowledge({ status: 'ATIVO' }).filter((k) => kinds.includes(k.kind));

function alias(repo, kind, term) {
  const key = keyOf(term);
  const k = key && active(repo, [kind]).find((x) => x.term_key === key);
  if (!k || !targetsOf(repo, kind).some((x) => x.code === k.code)) return null; // cadastro inativado: o apelido para de valer
  repo.touchKnowledge(k.id);
  return { code: k.code, name: k.name, term: k.term };
}

/** Apelido de fornecedor citado no meio de uma frase. O mais longo ganha. */
function aliasIn(repo, text) {
  const t = ` ${keyOf(text)} `;
  const k = active(repo, ['vendor_alias']).filter((x) => t.includes(` ${x.term_key} `)).sort((a, b) => b.term_key.length - a.term_key.length)[0];
  return k ? alias(repo, 'vendor_alias', k.term) : null;
}

/** Regras da casa que alcançam um item (pelo nome, código ou apelido aprovado). */
function rulesFor(repo, itemCode) {
  const rules = active(repo, RULES);
  if (!rules.length) return [];
  const item = itemsOf(repo).filter((i) => i.code === itemCode);
  const names = active(repo, ['item_alias']).filter((a) => a.code === itemCode).map((a) => a.term_key);
  return rules.filter((r) => names.includes(r.term_key) || find(item, r.term_key).length);
}

/** Avisos para um pedido: o que foge das regras da casa. */
function violations(repo, cardCode, itemCodes) {
  const out = new Map();
  itemCodes.forEach((c) => rulesFor(repo, c).forEach((r) => {
    if (r.kind === 'rule_avoid' ? r.code === cardCode : r.code !== cardCode) out.set(r.id, r);
  }));
  out.forEach((r) => repo.touchKnowledge(r.id));
  return [...out.values()].map((r) => ({ kind: r.kind, text: `${sentence(r)}` }));
}

// ---------- revisão ----------
function fail(status, message) { const e = new Error(message); e.status = status; throw e; }

function review(repo, id, decision, user) {
  const k = repo.knowledge({}).find((x) => x.id === id);
  if (!k) fail(404, 'Aprendizado não encontrado');
  const flow = { APROVAR: [['PROPOSTO', 'OBSERVANDO', 'RECUSADO', 'REMOVIDO'], 'ATIVO', 'LEARN_APPROVED'], RECUSAR: [['PROPOSTO', 'OBSERVANDO'], 'RECUSADO', 'LEARN_REJECTED'], REMOVER: [['ATIVO'], 'REMOVIDO', 'LEARN_REMOVED'] }[decision];
  if (!flow) fail(400, 'Decisão inválida');
  if (!flow[0].includes(k.status)) fail(409, 'Este aprendizado já foi revisado');
  return repo.tx(() => {
    if (decision === 'APROVAR') {
      // um apelido aponta para um cadastro só; "só com" e "de preferência" também: o novo toma o lugar do antigo
      const group = ['rule_only', 'rule_prefer'].includes(k.kind) ? ['rule_only', 'rule_prefer'] : [k.kind];
      const old = active(repo, group).filter((x) => x.term_key === k.term_key && x.id !== k.id && (k.kind !== 'rule_avoid' || x.code === k.code));
      old.forEach((x) => repo.updateKnowledge(x.id, { status: 'SUBSTITUIDO' }, user, 'LEARN_REPLACED'));
    }
    return repo.updateKnowledge(id, { status: flow[1], reviewed: true }, user, flow[2]);
  });
}

/** Corrigir termo ou alvo. O que estava ativo volta para revisão: a correção também passa pelo crivo. */
function edit(repo, id, { term, code }, user) {
  const k = repo.knowledge({}).find((x) => x.id === id);
  if (!k) fail(404, 'Aprendizado não encontrado');
  const t = clean(term);
  if (!validTerm(t)) fail(400, 'Termo curto ou comum demais');
  const target = targetsOf(repo, k.kind).find((x) => String(x.code).toUpperCase() === String(code || '').trim().toUpperCase());
  if (!target) fail(400, 'Código não encontrado entre os cadastros ativos');
  if (RULES.includes(k.kind) && !findItems(repo, t).length && !active(repo, ['item_alias']).some((a) => a.term_key === keyOf(t))) fail(400, 'Nenhum item do cadastro tem esse termo');
  return repo.updateKnowledge(id, { term: t, term_key: keyOf(t), code: target.code, name: target.name || target.code, status: 'PROPOSTO' }, user, 'LEARN_EDITED');
}

/** Lista para a tela, com o alerta de quando o apelido já encontra outro cadastro. */
function list(repo, status) {
  const vend = vendorsOf(repo), itm = itemsOf(repo);
  return repo.knowledge({ status }).filter((k) => k.status !== 'SUBSTITUIDO').map((k) => {
    const al = !RULES.includes(k.kind);
    const other = al ? find(k.kind === 'item_alias' ? itm : vend, k.term).filter((x) => x.code !== k.code) : [];
    return { id: k.id, kind: k.kind, term: k.term, code: k.code, name: k.name, status: k.status, origin: k.origin, seen: k.seen, uses: k.uses, lastUsed: k.last_used,
      createdBy: k.created_by, createdAt: k.created_at, reviewedBy: k.reviewed_by, reviewedAt: k.reviewed_at,
      items: al ? null : find(itm, k.term_key).length, clash: other.length ? other.slice(0, 2).map((x) => x.name).join(', ') : null };
  });
}

function learned(repo) {
  const all = list(repo);
  const on = all.filter((k) => k.status === 'ATIVO'), wait = all.filter((k) => k.status === 'PROPOSTO');
  if (!on.length && !wait.length) return say('learned', `Ainda não aprendi nada específico da empresa. ${HOW} Também observo as escolhas do dia a dia e proponho o que se repete. Nada vale antes de alguém aprovar.`, { actions: REVIEW });
  return say('learned', `${on.length ? `Uso **${on.length} ${on.length === 1 ? 'aprendizado aprovado' : 'aprendizados aprovados'}**` : 'Ainda não tenho aprendizado aprovado'}${wait.length ? `, e ${wait.length} ${wait.length === 1 ? 'espera' : 'esperam'} revisão` : ''}.`, {
    rows: [...wait, ...on].slice(0, 6).map((k) => ({ label: sentence(k).replace(/\*\*/g, ''), sub: k.status === 'ATIVO' ? `em uso · ${k.uses} ${k.uses === 1 ? 'vez' : 'vezes'}` : 'esperando revisão', value: '' })), actions: REVIEW });
}

module.exports = { parse, teach, observe, alias, aliasIn, rulesFor, violations, review, edit, list, learned, isExplicit, keyOf, KINDS, MIN_SEEN };
