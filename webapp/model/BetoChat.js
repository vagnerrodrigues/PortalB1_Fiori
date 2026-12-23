sap.ui.define(["./api"], function (api) {
  "use strict";

  /**
   * Chat do Beto (painel lateral do shell). Guarda as mensagens em memória, chama POST /api/m/beto/chat
   * e desenha a conversa em HTML (tudo escapado). Cliques em sugestões e atalhos são tratados por delegação.
   */
  function esc(s) {
    return String(s === undefined || s === null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c];
    });
  }
  // **negrito** (texto já escapado)
  function rich(s) { return esc(s).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>"); }

  function ago(sIso) {
    var min = Math.max(0, Math.round((Date.now() - Date.parse(sIso)) / 60000));
    if (min < 2) { return "agora mesmo"; }
    if (min < 60) { return "há " + min + " min"; }
    var h = Math.round(min / 60);
    if (h < 48) { return "há " + h + " h"; }
    return "há " + Math.round(h / 24) + " dias";
  }

  function BetoChat(oCtrl) {
    this.c = oCtrl;          // App.controller
    this.msgs = [];
    this.busy = false;
    this.started = false;
  }

  BetoChat.prototype.reset = function () { this.msgs = []; this.state = undefined; this.busy = false; this.started = false; this._nudge(null); this.paint(); };

  BetoChat.prototype.text = function (k, a) { return this.c.text(k, a); };

  BetoChat.prototype.hasModule = function (sId) {
    return (this.c.getModel("session").getProperty("/modules") || []).some(function (m) { return m.id === sId; });
  };

  /** Primeira abertura: o Beto se apresenta com o resumo do dia. */
  BetoChat.prototype.start = function () {
    if (this.started) { return; }
    this.started = true;
    var that = this;
    this._send({ intent: "briefing" }).then(function () { that._approvals(); });
  };

  // Aprovações pendentes já têm contador no portal: complementa o resumo sem reconsultar o espelho
  BetoChat.prototype._approvals = function () {
    var that = this;
    if (!this.hasModule("compras")) { return; }
    api.get("/api/m/compras/counters").then(function (o) {
      var n = o && o.approvals;
      if (n > 0) {
        that.msgs.push({ me: false, text: that.text("chatApprovals", [n]), rows: [], suggestions: [],
          actions: [{ label: that.text("chatOpenApprovals"), route: "compras.approvals" }] });
        that.paint();
      }
    }).catch(function () {});
  };

  BetoChat.prototype.ask = function (sText) {
    sText = String(sText || "").trim();
    if (!sText || this.busy) { return Promise.resolve(); }
    this.msgs.push({ me: true, text: sText });
    return this._send({ message: sText });
  };

  BetoChat.prototype._send = function (oBody) {
    var that = this;
    var oSession = this.c.getModel("session");
    oBody.ctx = { firstName: String(oSession.getProperty("/user/userName") || "").split(" ")[0], hour: new Date().getHours(), state: this.state };
    this.busy = true;
    this.paint();
    return api.post("/api/m/beto/chat", oBody).then(function (r) {
      that.msgs.push({ me: false, text: r.text, note: r.note, rows: r.rows || [], actions: r.actions || [], suggestions: r.suggestions || [], source: r.source, intent: r.intent, copy: r.copy });
      if (r.intent === "briefing") { that._nudge(null); }
      that.state = r.state;
      if (r.handoff) { that._handoff(r.handoff); }
    }).catch(function (e) {
      if (e && e.status === 401) { return; }
      that.msgs.push({ me: false, text: that.text("chatError") + (e && e.message ? " (" + e.message + ")" : ""), rows: [], actions: [], suggestions: [], error: true });
    }).then(function () { that.busy = false; that.paint(); });
  };

  // ---------- iniciativa: aviso no botão quando há algo novo na fila do dia ----------
  /**
   * Verifica ao entrar e a cada 10 min. Só consulta se a pessoa mexeu no portal nesse intervalo:
   * a consulta renova a sessão, e uma aba esquecida não pode mantê-la aberta para sempre.
   */
  BetoChat.prototype.watch = function () {
    if (this._timer) { return; }
    var that = this;
    this._active = true;
    ["pointerdown", "keydown"].forEach(function (s) { document.addEventListener(s, function () { that._active = true; }, true); });
    setTimeout(this._poll.bind(this), 3000);
    this._timer = setInterval(this._poll.bind(this), 600000);
  };

  BetoChat.prototype._poll = function () {
    var that = this;
    if (!this._active || document.hidden || !this.c.getModel("session").getProperty("/loggedIn") || !this.hasModule("beto")) { return; }
    this._active = false;
    api.get("/api/m/beto/nudge").then(function (o) { that._nudge(o && o.count ? o : null); }).catch(function () {});
  };

  /** Balão ao lado do botão do Beto. null = some. */
  BetoChat.prototype._nudge = function (o) {
    this.news = o;
    this.c.getModel("shell").setProperty("/chatNews", o ? o.count : 0);
    var el = document.getElementById("pbNudge");
    if (!o || this.c.getModel("shell").getProperty("/chatOpen")) { if (el) { el.remove(); } return; }
    var oShell = this.c.byId("shell").getDomRef();
    if (!oShell) { return; }
    if (!el) {
      el = document.createElement("div");
      el.id = "pbNudge";
      el.className = "pbNudge";
      el.setAttribute("role", "status");
      el.addEventListener("click", this._onNudge.bind(this));
      oShell.appendChild(el);
    }
    el.innerHTML = "<div class=\"pbNudgeTxt\"><b>" + esc(o.first.title) + "</b><span>" + esc(o.first.why) + "</span></div>" +
      "<div class=\"pbNudgeBtns\"><button type=\"button\" class=\"pbAct\" data-n=\"open\">" + esc(this.text("nudgeOpen", [o.count])) + "</button>" +
      "<button type=\"button\" class=\"pbChip\" data-n=\"later\">" + esc(this.text("nudgeLater")) + "</button></div>";
  };

  BetoChat.prototype._onNudge = function (e) {
    var t = e.target.closest ? e.target.closest("[data-n]") : null;
    if (!t) { return; }
    if (t.getAttribute("data-n") === "open") { this.c.onChatToggle(); return; }
    this._nudge(null);
    api.post("/api/m/beto/nudge/seen", {}).catch(function () {});
  };

  /** Chat aberto de novo com novidade na fila: o Beto puxa o assunto. */
  BetoChat.prototype.resume = function () {
    if (this.news && !this.busy && !(this.state && this.state.flow)) { this._send({ intent: "briefing" }); }
    this._nudge(null);
  };

  BetoChat.prototype._snooze = function (sKey) {
    var that = this;
    api.post("/api/m/beto/agenda/snooze", { key: sKey }).then(function () {
      that.msgs.forEach(function (m) { (m.rows || []).forEach(function (r) { if (r.key === sKey) { r.snoozed = true; } }); });
      that.paint(true);
    }).catch(function (e) { that.c.toast(e && e.message ? e.message : that.text("chatError")); });
  };

  /** Rascunho de pedido montado na conversa: abre o "Novo pedido" preenchido para a pessoa revisar e emitir. */
  BetoChat.prototype._handoff = function (oDraft) {
    this.c.getModel("session").setProperty("/poDraft", oDraft);
    this.c.getRouter().navTo("compras.orderNew", { "?query": { chat: String(Date.now()) } });
    this.c.closeChatIfOverlay();
  };

  // ---------- desenho ----------
  BetoChat.prototype.dom = function () {
    var o = this.c.byId("chatBody");
    return o && o.getDomRef();
  };

  BetoChat.prototype.paint = function (bStay) {
    var el = this.dom();
    if (!el) { return; }
    if (!el._pbBound) {
      el._pbBound = true;
      el.addEventListener("click", this._onClick.bind(this));
    }
    var last = this.msgs.length - 1;
    var html = this.msgs.map(function (m, i) { return m.me ? this._me(m) : this._beto(m, i === last && !this.busy); }, this).join("");
    if (this.busy) { html += "<div class=\"pbMsg\"><div class=\"pbAv\">B</div><div class=\"pbBub pbTyping\"><i></i><i></i><i></i></div></div>"; }
    el.innerHTML = html;
    var oScroll = this.c.byId("chatScroll");
    if (oScroll && bStay !== true) { setTimeout(function () {
      // resposta mais alta que o painel: para no começo dela, para a pessoa ler do início
      var oBox = oScroll.getDomRef(), a = el.querySelectorAll(".pbMsg"), eLast = a[a.length - 1];
      var bTall = eLast && oBox && !eLast.classList.contains("pbMsgMe") && eLast.offsetHeight > oBox.clientHeight;
      oScroll.scrollTo(0, bTall ? Math.max(0, oBox.scrollTop + eLast.getBoundingClientRect().top - oBox.getBoundingClientRect().top - 12) : 99999, 150);
    }, 30); }
  };

  BetoChat.prototype._me = function (m) {
    return "<div class=\"pbMsg pbMsgMe\"><div class=\"pbBub\">" + esc(m.text) + "</div></div>";
  };

  BetoChat.prototype._beto = function (m, bLast) {
    var h = "<div class=\"pbMsg\"><div class=\"pbAv\">B</div><div class=\"pbBetoCol\"><div class=\"pbBub" + (m.error ? " pbBubErr" : "") + "\">" + rich(m.text);
    if ((m.rows || []).length) {
      h += "<div class=\"pbRows\">" + m.rows.map(function (r) {
        var w = typeof r.share === "number" ? Math.max(2, Math.min(100, Math.round(r.share * 100))) : 0;
        return "<div class=\"pbRow\"><div class=\"pbRowMain\"><span class=\"pbRowLbl\">" + esc(r.label) + "</span>" +
          (r.sub ? "<span class=\"pbRowSub\">" + esc(r.sub) + "</span>" : "") + "</div>" +
          "<div class=\"pbRowVal\">" + esc(r.value) + (r.shareText ? "<em>" + esc(r.shareText) + "</em>" : "") + "</div>" +
          (w ? "<div class=\"pbRowBar\"><i style=\"width:" + w + "%\"></i></div>" : "") + this._rowActs(r) + "</div>";
      }, this).join("") + "</div>";
    }
    if (m.copy) { h += "<div class=\"pbCopy\">" + esc(m.copy) + "</div>"; }
    if (m.note) { h += "<div class=\"pbNote\">" + rich(m.note) + "</div>"; }
    h += "</div>";
    var aActs = (m.actions || []).filter(function (a) { return this._canRoute(a.route); }, this);
    if (aActs.length || m.copy) {
      h += "<div class=\"pbActs\">" + (m.copy ? "<button type=\"button\" class=\"pbAct\" data-copy=\"" + this.msgs.indexOf(m) + "\">" + esc(this.text("chatCopy")) + "</button>" : "") + aActs.map(function (a) {
        return "<button type=\"button\" class=\"pbAct\" data-route=\"" + esc(a.route) + "\" data-tab=\"" + esc(a.tab) + "\">" + esc(a.label) + " <span>›</span></button>";
      }).join("") + "</div>";
    }
    if (m.source && m.source.label) {
      h += "<div class=\"pbSrc" + (m.source.stale ? " pbSrcWarn" : "") + "\">" + (m.source.stale ? "⚠ " : "") + esc(this.text("chatSource")) + ": " + esc(m.source.label) +
        (m.source.asOf ? " · " + esc(this.text("chatUpdated", [ago(m.source.asOf)])) : "") + (m.source.stale ? " · " + esc(this.text("chatStale")) : "") + "</div>";
    }
    // Sugestões só na última resposta (as antigas ficam limpas)
    if (bLast && (m.suggestions || []).length) {
      h += "<div class=\"pbChips\">" + m.suggestions.map(function (s) { return "<button type=\"button\" class=\"pbChip\" data-ask=\"" + esc(s) + "\">" + esc(s) + "</button>"; }).join("") + "</div>";
    }
    return h + "</div></div>";
  };

  /** Só oferece telas de módulos que o usuário tem. */
  BetoChat.prototype._canRoute = function (sRoute) {
    var s = String(sRoute || "").split(".")[0];
    return !!s && this.hasModule(s);
  };

  // Próximo passo de um item da fila + adiar
  BetoChat.prototype._rowActs = function (r) {
    if (r.snoozed) { return "<div class=\"pbRowActs\"><span class=\"pbRowSub\">" + esc(this.text("chatSnoozed")) + "</span></div>"; }
    var h = "";
    if (r.ask) { h += "<button type=\"button\" class=\"pbLink\" data-ask=\"" + esc(r.ask) + "\">" + esc(r.go) + " ›</button>"; }
    else if (r.route && this._canRoute(r.route)) { h += "<button type=\"button\" class=\"pbLink\" data-route=\"" + esc(r.route) + "\" data-tab=\"" + esc(r.tab) + "\">" + esc(r.go) + " ›</button>"; }
    if (r.key) { h += "<button type=\"button\" class=\"pbLink pbLinkMuted\" data-snooze=\"" + esc(r.key) + "\">" + esc(this.text("chatSnooze")) + "</button>"; }
    return h ? "<div class=\"pbRowActs\">" + h + "</div>" : "";
  };

  BetoChat.prototype._onClick = function (e) {
    var t = e.target.closest ? e.target.closest("[data-ask],[data-route],[data-copy],[data-snooze]") : null;
    if (!t) { return; }
    if (t.getAttribute("data-snooze")) { this._snooze(t.getAttribute("data-snooze")); return; }
    if (t.getAttribute("data-copy")) {
      var that = this;
      this.c.copyText((this.msgs[Number(t.getAttribute("data-copy"))] || {}).copy || "").then(function () { that.c.toast(that.text("chatCopied")); });
      return;
    }
    if (t.getAttribute("data-ask")) { this.ask(t.getAttribute("data-ask")); return; }
    var sRoute = t.getAttribute("data-route");
    var oRouter = this.c.getRouter();
    if (sRoute && /^[A-Za-z]+(\.[A-Za-z]+)?$/.test(sRoute) && oRouter.getRoute(sRoute)) {
      var sTab = t.getAttribute("data-tab");
      oRouter.navTo(sRoute, sTab ? { "?query": { tab: sTab } } : {});
      this.c.closeChatIfOverlay();
    }
  };

  return BetoChat;
});
