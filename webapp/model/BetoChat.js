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

  BetoChat.prototype.reset = function () { this.msgs = []; this.state = undefined; this.busy = false; this.started = false; this.paint(); };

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
      that.msgs.push({ me: false, text: r.text, note: r.note, rows: r.rows || [], actions: r.actions || [], suggestions: r.suggestions || [], source: r.source, intent: r.intent });
      that.state = r.state;
      if (r.handoff) { that._handoff(r.handoff); }
    }).catch(function (e) {
      if (e && e.status === 401) { return; }
      that.msgs.push({ me: false, text: that.text("chatError") + (e && e.message ? " (" + e.message + ")" : ""), rows: [], actions: [], suggestions: [], error: true });
    }).then(function () { that.busy = false; that.paint(); });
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

  BetoChat.prototype.paint = function () {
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
    if (oScroll) { setTimeout(function () { oScroll.scrollTo(0, 99999, 150); }, 30); }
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
          (w ? "<div class=\"pbRowBar\"><i style=\"width:" + w + "%\"></i></div>" : "") + "</div>";
      }).join("") + "</div>";
    }
    if (m.note) { h += "<div class=\"pbNote\">" + rich(m.note) + "</div>"; }
    h += "</div>";
    if ((m.actions || []).length) {
      h += "<div class=\"pbActs\">" + m.actions.map(function (a) {
        return "<button type=\"button\" class=\"pbAct\" data-route=\"" + esc(a.route) + "\">" + esc(a.label) + " <span>›</span></button>";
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

  BetoChat.prototype._onClick = function (e) {
    var t = e.target.closest ? e.target.closest("[data-ask],[data-route]") : null;
    if (!t) { return; }
    if (t.getAttribute("data-ask")) { this.ask(t.getAttribute("data-ask")); return; }
    var sRoute = t.getAttribute("data-route");
    var oRouter = this.c.getRouter();
    if (sRoute && /^[A-Za-z]+(\.[A-Za-z]+)?$/.test(sRoute) && oRouter.getRoute(sRoute)) {
      oRouter.navTo(sRoute);
      this.c.closeChatIfOverlay();
    }
  };

  return BetoChat;
});
