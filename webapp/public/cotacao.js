/* Página pública do fornecedor: resposta da cotação online (sem login, link com token). */
(function () {
  "use strict";
  var token = decodeURIComponent(location.pathname.split("/").filter(Boolean).pop() || "");
  var api = "/api/public/compras/cotacao/" + encodeURIComponent(token);
  var state = null;
  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); };
  // Idioma: o fornecedor não é usuário do SAP; vale o idioma do navegador dele (pt | en | es)
  var LANG = (function () { var l = String(navigator.language || "pt").slice(0, 2).toLowerCase(); return ["pt", "en", "es"].indexOf(l) >= 0 ? l : "pt"; })();
  var LOC = { pt: "pt-BR", en: "en-US", es: "es-ES" }[LANG];
  var TXT = {
    pt: { title: "Cotação nº {0} — {1}", h1: "Cotação nº {0}", forSup: "Para <b>{0}</b> · solicitada por {1}", until: "Responder até {0}", closed: "Prazo encerrado",
      item1: "{0} item", itemN: "{0} itens", sentOn: "Resposta enviada em {0}", declined: "Você informou que não vai cotar",
      noMore: "Esta cotação não recebe mais respostas. Em caso de dúvida, fale com o comprador.", received: "Recebemos sua proposta. Você pode alterá-la até {0}.",
      change: "Alterar resposta", thanks: "Obrigado pelo retorno. Mudou de ideia?", sendPrices: "Enviar preços", noItem: "Não tenho este item",
      qty: "Quantidade", needBy: "precisa até {0}", unitPrice: "Preço unitário (R$)", unitPriceS: "Preço unit. (R$)", unitPriceA: "Preço unitário", delivery: "Entrega prevista",
      note: "Observação", notePh: "marca, modelo…", total: "Total", buyerMsg: "Mensagem do comprador", items: "Itens", item: "Item", terms: "Condições da proposta",
      pay: "Condição de pagamento", payPh: "ex.: 28 dias", freight: "Frete", select: "Selecione", cif: "CIF (por conta do fornecedor)", fob: "FOB (por conta do comprador)",
      validUntil: "Proposta válida até", ref: "Nº da sua proposta", obs: "Observações gerais", reason: "Motivo (opcional)", reasonPh: "ex.: sem estoque, fora da nossa linha",
      declineOk: "Confirmar: não vou cotar", back: "Voltar", itemsCount: "{0}/{1} itens", checkPrices: "Confira os preços destacados (use vírgula para centavos) ou marque \"Não tenho este item\".",
      needOne: "Informe o preço de ao menos um item, ou use \"Não vou cotar\".", unavailable: "Link indisponível", error: "Erro {0}", loading: "Carregando cotação…",
      proposalTotal: "Total da proposta", decline: "Não vou cotar", send: "Enviar cotação", pageTitle: "Cotação" },
    en: { title: "Quotation no. {0} — {1}", h1: "Quotation no. {0}", forSup: "For <b>{0}</b> · requested by {1}", until: "Reply by {0}", closed: "Deadline passed",
      item1: "{0} item", itemN: "{0} items", sentOn: "Response sent on {0}", declined: "You said you will not quote",
      noMore: "This quotation no longer accepts responses. If in doubt, contact the buyer.", received: "We received your proposal. You can change it until {0}.",
      change: "Change response", thanks: "Thank you for your reply. Changed your mind?", sendPrices: "Send prices", noItem: "I don't have this item",
      qty: "Quantity", needBy: "needed by {0}", unitPrice: "Unit price (R$)", unitPriceS: "Unit price (R$)", unitPriceA: "Unit price", delivery: "Expected delivery",
      note: "Note", notePh: "brand, model…", total: "Total", buyerMsg: "Message from the buyer", items: "Items", item: "Item", terms: "Proposal terms",
      pay: "Payment terms", payPh: "e.g. 28 days", freight: "Freight", select: "Select", cif: "CIF (paid by supplier)", fob: "FOB (paid by buyer)",
      validUntil: "Proposal valid until", ref: "Your proposal no.", obs: "General remarks", reason: "Reason (optional)", reasonPh: "e.g. out of stock, not in our range",
      declineOk: "Confirm: I will not quote", back: "Back", itemsCount: "{0}/{1} items", checkPrices: "Check the highlighted prices or tick \"I don't have this item\".",
      needOne: "Enter the price of at least one item, or use \"I will not quote\".", unavailable: "Link unavailable", error: "Error {0}", loading: "Loading quotation…",
      proposalTotal: "Proposal total", decline: "I will not quote", send: "Send quotation", pageTitle: "Quotation" },
    es: { title: "Cotización nº {0} — {1}", h1: "Cotización nº {0}", forSup: "Para <b>{0}</b> · solicitada por {1}", until: "Responder hasta {0}", closed: "Plazo cerrado",
      item1: "{0} artículo", itemN: "{0} artículos", sentOn: "Respuesta enviada el {0}", declined: "Usted informó que no va a cotizar",
      noMore: "Esta cotización ya no recibe respuestas. Ante cualquier duda, hable con el comprador.", received: "Recibimos su propuesta. Puede modificarla hasta el {0}.",
      change: "Modificar respuesta", thanks: "Gracias por su respuesta. ¿Cambió de idea?", sendPrices: "Enviar precios", noItem: "No tengo este artículo",
      qty: "Cantidad", needBy: "necesario hasta {0}", unitPrice: "Precio unitario (R$)", unitPriceS: "Precio unit. (R$)", unitPriceA: "Precio unitario", delivery: "Entrega prevista",
      note: "Observación", notePh: "marca, modelo…", total: "Total", buyerMsg: "Mensaje del comprador", items: "Artículos", item: "Artículo", terms: "Condiciones de la propuesta",
      pay: "Condición de pago", payPh: "ej.: 28 días", freight: "Flete", select: "Seleccione", cif: "CIF (a cargo del proveedor)", fob: "FOB (a cargo del comprador)",
      validUntil: "Propuesta válida hasta", ref: "Nº de su propuesta", obs: "Observaciones generales", reason: "Motivo (opcional)", reasonPh: "ej.: sin stock, fuera de nuestra línea",
      declineOk: "Confirmar: no voy a cotizar", back: "Volver", itemsCount: "{0}/{1} artículos", checkPrices: "Revise los precios destacados (use coma para los centavos) o marque \"No tengo este artículo\".",
      needOne: "Informe el precio de al menos un artículo, o use \"No voy a cotizar\".", unavailable: "Enlace no disponible", error: "Error {0}", loading: "Cargando cotización…",
      proposalTotal: "Total de la propuesta", decline: "No voy a cotizar", send: "Enviar cotización", pageTitle: "Cotización" }
  }[LANG];
  var T = function (k) { var a = Array.prototype.slice.call(arguments, 1); return String(TXT[k]).replace(/\{(\d)\}/g, function (_, i) { return a[i] !== undefined ? a[i] : ""; }); };
  var brl = function (n) { return Number(n || 0).toLocaleString(LOC, { style: "currency", currency: "BRL", currencyDisplay: "narrowSymbol" }); };
  var br = function (s) { if (!s) { return ""; } var d = new Date(String(s).slice(0, 10) + "T12:00:00"); return isNaN(d) ? String(s) : d.toLocaleDateString(LOC); };
  var today = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  function parseNum(s) {
    s = String(s || "").trim().replace(/\s|R\$/g, "");
    if (!s) { return null; }
    if (LANG === "en") { s = s.replace(/,/g, ""); } // 1,234.56
    else if (s.indexOf(",") >= 0) { s = s.replace(/\./g, "").replace(",", "."); } // 1.234,56
    var n = Number(s);
    return isFinite(n) ? n : NaN;
  }
  var fmtNum = function (n) { return n == null ? "" : Number(n).toLocaleString(LOC, { minimumFractionDigits: 2, maximumFractionDigits: 4 }); };

  function request(method, body) {
    return fetch(api, {
      method: method, credentials: "omit",
      headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest", "X-Portal-Lang": LANG },
      body: body ? JSON.stringify(body) : undefined
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) { var e = new Error(j.error || T("error", r.status)); e.status = r.status; throw e; }
        return j;
      });
    });
  }

  /** Mesmo item vindo de várias solicitações: o fornecedor cota uma vez (quantidade somada). */
  function groupLines(lines) {
    var groups = [], byItem = {};
    lines.forEach(function (l) {
      var id = l.itemCode ? l.itemCode + "|" + (l.uom || "") : "k" + l.key;
      var g = byItem[id];
      if (!g) {
        g = byItem[id] = { gid: groups.length, keys: [], itemCode: l.itemCode, itemName: l.itemName, uom: l.uom, quantity: 0, requiredDate: l.requiredDate, notes: [] };
        groups.push(g);
      }
      g.keys.push(l.key);
      g.quantity = Math.round((g.quantity + Number(l.quantity)) * 1000) / 1000;
      if (l.requiredDate && (!g.requiredDate || l.requiredDate < g.requiredDate)) { g.requiredDate = l.requiredDate; }
      if (l.freeText && g.notes.indexOf(l.freeText) < 0) { g.notes.push(l.freeText); }
    });
    return groups;
  }

  function applyBrand(b) {
    if (!b) { return; }
    var c = b.colors || {}, root = document.documentElement.style;
    ["header", "headerText", "accent", "primary"].forEach(function (k) { if (c[k]) { root.setProperty("--" + k, c[k]); } });
    var logo = b.logoOnDark || b.logo;
    if (logo) { $("logo").src = "/" + String(logo).replace(/^\/+/, ""); $("logo").hidden = false; }
  }

  function render(editing) {
    var d = state;
    document.title = T("title", d.number, d.company);
    $("company").textContent = d.company;
    var a = d.answer || { lines: [] };
    var byKey = {};
    (a.lines || []).forEach(function (l) { byKey[l.key] = l; });
    var answered = d.answeredAt && !d.declined;
    var readOnly = !d.open || (!editing && (answered || d.declined));

    var head = '<h1>' + esc(T("h1", d.number)) + (d.title ? " — " + esc(d.title) : "") + '</h1>' +
      '<p class="sub">' + T("forSup", esc(d.supplier.cardName), esc(d.buyer.name)) +
      (d.buyer.email ? ' (<a href="mailto:' + esc(d.buyer.email) + '">' + esc(d.buyer.email) + '</a>)' : "") + '</p>' +
      '<div class="chips">' +
        '<span class="chip ' + (d.open ? "warn" : "err") + '">' + esc(d.open ? T("until", br(d.deadline)) : T("closed")) + '</span>' +
        '<span class="chip">' + esc(T(groupLines(d.lines).length === 1 ? "item1" : "itemN", groupLines(d.lines).length)) + '</span>' +
        (answered ? '<span class="chip ok">' + esc(T("sentOn", br(d.answeredAt))) + '</span>' : "") +
        (d.declined ? '<span class="chip err">' + esc(T("declined")) + '</span>' : "") +
      '</div>';

    var notice = "";
    if (!d.open) { notice = '<div class="alert info">' + esc(T("noMore")) + '</div>'; }
    else if (readOnly && answered) { notice = '<div class="alert ok">' + esc(T("received", br(d.deadline))) + ' <button class="ghost" id="btnEdit" type="button" style="margin-left:8px;padding:6px 12px">' + esc(T("change")) + '</button></div>'; }
    else if (readOnly && d.declined) { notice = '<div class="alert info">' + esc(T("thanks")) + ' <button class="ghost" id="btnEdit" type="button" style="margin-left:8px;padding:6px 12px">' + esc(T("sendPrices")) + '</button></div>'; }

    state.groups = groupLines(d.lines);
    var rows = state.groups.map(function (l) {
      var x = byKey[l.keys[0]] || {};
      l.freeText = l.notes.join(" · ");
      var skipped = x.key !== undefined && !x.quoted;
      var dis = readOnly ? " disabled" : "";
      return '<tr data-gid="' + l.gid + '"' + (skipped ? ' class="skipped"' : "") + '>' +
        '<td class="item"><b>' + esc(l.itemName || l.itemCode) + '</b><small>' + esc(l.itemCode || "") + (l.freeText ? " · " + esc(l.freeText) : "") + '</small>' +
          (readOnly ? "" : '<label class="skip"><input type="checkbox" class="skipChk"' + (skipped ? " checked" : "") + '> ' + esc(T("noItem")) + '</label>') + '</td>' +
        '<td class="num" data-l="' + esc(T("qty")) + '">' + fmtNum(l.quantity).replace(/[.,]00$/, "") + " " + esc(l.uom || "") +
          (l.requiredDate ? '<br><small style="color:var(--muted)">' + esc(T("needBy", br(l.requiredDate))) + '</small>' : "") + '</td>' +
        '<td class="num" data-l="' + esc(T("unitPrice")) + '"><input type="text" inputmode="decimal" class="price" placeholder="' + fmtNum(0) + '" value="' + (x.quoted ? fmtNum(x.unitPrice) : "") + '"' + (skipped ? " disabled" : dis) + ' aria-label="' + esc(T("unitPriceA")) + '"></td>' +
        '<td data-l="' + esc(T("delivery")) + '"><input type="date" class="dd" min="' + today + '" value="' + (x.deliveryDate || "") + '"' + (skipped ? " disabled" : dis) + ' aria-label="' + esc(T("delivery")) + '"></td>' +
        '<td data-l="' + esc(T("note")) + '"><input type="text" class="nt" maxlength="90" value="' + esc(x.notes || "") + '"' + dis + ' aria-label="' + esc(T("note")) + '" placeholder="' + esc(T("notePh")) + '"></td>' +
        '<td class="num lt" data-l="' + esc(T("total")) + '">' + (x.quoted ? brl(x.unitPrice * l.quantity) : "—") + '</td>' +
      '</tr>';
    }).join("");

    var dis = readOnly ? " disabled" : "";
    var html = head + notice + '<div id="err"></div>' +
      (d.message ? '<div class="card"><h2>' + esc(T("buyerMsg")) + '</h2><div class="msg">' + esc(d.message) + '</div></div>' : "") +
      '<div class="card"><h2>' + esc(T("items")) + '</h2><table><thead><tr><th>' + esc(T("item")) + '</th><th class="num">' + esc(T("qty")) + '</th><th class="num">' + esc(T("unitPriceS")) + '</th><th>' + esc(T("delivery")) + '</th><th>' + esc(T("note")) + '</th><th class="num">' + esc(T("total")) + '</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
      '<div class="card"><h2>' + esc(T("terms")) + '</h2><div class="grid">' +
        '<div><label class="f" for="pay">' + esc(T("pay")) + '</label><input type="text" id="pay" maxlength="60" placeholder="' + esc(T("payPh")) + '" value="' + esc(a.paymentTerms || "") + '"' + dis + '></div>' +
        '<div><label class="f" for="frt">' + esc(T("freight")) + '</label><select id="frt"' + dis + '><option value="">' + esc(T("select")) + '</option><option value="CIF"' + (a.freight === "CIF" ? " selected" : "") + '>' + esc(T("cif")) + '</option><option value="FOB"' + (a.freight === "FOB" ? " selected" : "") + '>' + esc(T("fob")) + '</option></select></div>' +
        '<div><label class="f" for="val">' + esc(T("validUntil")) + '</label><input type="date" id="val" min="' + today + '" value="' + (a.validUntil || "") + '"' + dis + '></div>' +
        '<div><label class="f" for="ref">' + esc(T("ref")) + '</label><input type="text" id="ref" maxlength="40" value="' + esc(a.proposalRef || "") + '"' + dis + '></div>' +
      '</div><div style="margin-top:12px"><label class="f" for="obs">' + esc(T("obs")) + '</label><textarea id="obs" rows="2" maxlength="120"' + dis + '>' + esc(a.notes || "") + '</textarea></div>' +
      '<div class="decline" id="declineBox"><label class="f" for="reason">' + esc(T("reason")) + '</label><input type="text" id="reason" maxlength="120" placeholder="' + esc(T("reasonPh")) + '">' +
        '<div style="margin-top:10px;display:flex;gap:8px"><button class="primary" id="btnDeclineOk" type="button">' + esc(T("declineOk")) + '</button><button class="ghost" id="btnDeclineCancel" type="button">' + esc(T("back")) + '</button></div></div>' +
      '</div>';
    $("app").innerHTML = html;
    $("footer").hidden = readOnly;
    wire(readOnly);
    recalc();
  }

  function collect() {
    var lines = [], errors = 0;
    Array.prototype.forEach.call(document.querySelectorAll("tbody tr"), function (tr) {
      var g = state.groups[Number(tr.getAttribute("data-gid"))];
      var skip = tr.querySelector(".skipChk");
      var inp = tr.querySelector(".price");
      var price = parseNum(inp.value);
      var skipped = (skip && skip.checked) || price === null;
      inp.classList.toggle("invalid", !skipped && !(price > 0));
      if (!skipped && !(price > 0)) { errors++; }
      g.keys.forEach(function (key) {
        lines.push({ key: key, quoted: !skipped, unitPrice: skipped ? null : price, deliveryDate: skipped ? null : (tr.querySelector(".dd").value || null), notes: tr.querySelector(".nt").value });
      });
    });
    return { lines: lines, errors: errors };
  }

  function recalc() {
    var total = 0, count = 0;
    Array.prototype.forEach.call(document.querySelectorAll("tbody tr"), function (tr) {
      var l = state.groups[Number(tr.getAttribute("data-gid"))];
      var skip = tr.querySelector(".skipChk");
      var p = parseNum(tr.querySelector(".price").value);
      var ok = !(skip && skip.checked) && p > 0;
      tr.querySelector(".lt").textContent = ok ? brl(p * l.quantity) : "—";
      if (ok) { total += p * l.quantity; count++; }
    });
    $("total").textContent = brl(total) + (count ? " · " + T("itemsCount", count, state.groups.length) : "");
  }

  function showError(msg) {
    $("err").innerHTML = msg ? '<div class="alert err" role="alert">' + esc(msg) + '</div>' : "";
    if (msg) { $("err").scrollIntoView({ behavior: "smooth", block: "center" }); }
  }

  function busy(b) { $("btnSend").disabled = b; $("btnDecline").disabled = b; }

  function wire(readOnly) {
    var edit = $("btnEdit");
    if (edit) { edit.onclick = function () { render(true); }; }
    if (readOnly) { return; }
    Array.prototype.forEach.call(document.querySelectorAll("tbody tr"), function (tr) {
      var chk = tr.querySelector(".skipChk");
      tr.querySelector(".price").addEventListener("input", recalc);
      tr.querySelector(".price").addEventListener("blur", function (e) {
        var n = parseNum(e.target.value);
        if (n > 0) { e.target.value = fmtNum(n); }
      });
      if (chk) {
        chk.addEventListener("change", function () {
          tr.classList.toggle("skipped", chk.checked);
          tr.querySelector(".price").disabled = chk.checked;
          tr.querySelector(".dd").disabled = chk.checked;
          if (chk.checked) { tr.querySelector(".price").classList.remove("invalid"); }
          recalc();
        });
      }
    });
    $("btnSend").onclick = function () {
      var c = collect();
      if (c.errors) { showError(T("checkPrices")); return; }
      if (!c.lines.some(function (l) { return l.quoted; })) { showError(T("needOne")); return; }
      showError("");
      busy(true);
      request("POST", {
        lines: c.lines, paymentTerms: $("pay").value, freight: $("frt").value, validUntil: $("val").value || null,
        proposalRef: $("ref").value, notes: $("obs").value
      }).then(function (d) {
        state = d; render(false);
        window.scrollTo({ top: 0, behavior: "smooth" });
      }).catch(function (e) { showError(e.message); }).finally(function () { busy(false); });
    };
    $("btnDecline").onclick = function () { $("declineBox").classList.add("show"); $("reason").focus(); };
    $("btnDeclineCancel").onclick = function () { $("declineBox").classList.remove("show"); };
    $("btnDeclineOk").onclick = function () {
      busy(true);
      request("POST", { decline: true, reason: $("reason").value }).then(function (d) {
        state = d; render(false); window.scrollTo({ top: 0, behavior: "smooth" });
      }).catch(function (e) { showError(e.message); }).finally(function () { busy(false); });
    };
  }

  // textos fixos da página
  document.documentElement.lang = LOC;
  document.title = T("pageTitle");
  $("app").innerHTML = '<div class="center">' + esc(T("loading")) + '</div>';
  $("btnDecline").textContent = T("decline");
  $("btnSend").textContent = T("send");
  $("total").textContent = brl(0);
  $("totalLbl").textContent = T("proposalTotal");

  request("GET").then(function (d) {
    applyBrand(d.branding);
    state = d;
    render(false);
  }).catch(function (e) {
    $("app").innerHTML = '<div class="center"><h1>' + esc(T("unavailable")) + '</h1><p>' + esc(e.message) + '</p></div>';
  });
})();
