sap.ui.define([
  "./BaseController",
  "sap/ui/model/json/JSONModel",
  "sap/m/ResponsivePopover",
  "sap/m/Select",
  "sap/m/Label",
  "sap/m/Button",
  "sap/m/HBox",
  "sap/m/VBox",
  "sap/ui/core/Item",
  "../model/BetoInsights"
], function (BaseController, JSONModel, ResponsivePopover, Select, Label, Button, HBox, VBox, Item, BetoInsights) {
  "use strict";

  /*
   * Dashboard executivo (tela inicial).
   * Dados: /api/m/compras/dashboard?from=YYYY-MM&to=YYYY-MM (período) + o mesmo período do ano anterior,
   * contadores dos módulos (/api/m/<módulo>/counters) e recomendações do Beto. Nada aqui é simulado:
   * sem dado, o bloco mostra estado vazio.
   * A sessão do Service Layer atende uma chamada por vez: as leituras são em sequência.
   */

  var LOC = { pt: "pt-BR", en: "en-US", es: "es-ES" }[window.__pbLang] || "pt-BR";
  var MONTHS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map(function (i) { return new Date(2000, i, 1).toLocaleString(LOC, { month: "short" }).replace(".", ""); });
  var DEC = window.__pbLang === "en" ? "." : ",";
  var int = function (n) { return Number(n || 0).toLocaleString(LOC); };
  var esc = function (s) { return String(s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" }[c]; }); };
  var ym = function (y, m) { return y + "-" + String(m + 1).padStart(2, "0"); }; // m: 0-11
  var shiftYm = function (s, months) {
    var y = Number(s.slice(0, 4)); var m = Number(s.slice(5, 7)) - 1 + months;
    y += Math.floor(m / 12); m = ((m % 12) + 12) % 12;
    return ym(y, m);
  };

  // Cores das tonalidades (mesmos valores dos tokens; ícones do UI5 pedem cor literal)
  var TONE = {
    critical: { color: "#DC4C54", bg: "#FCEDEE" }, warning: { color: "#B86A0C", bg: "#FEF3E6" },
    info: { color: "#1769AA", bg: "#E8F0F7" }, positive: { color: "#0F7A65", bg: "#E6F6F2" },
    neutral: { color: "#788497", bg: "#EEF1F5" }, planned: { color: "#788497", bg: "#F4F6FA" }
  };
  var LEVEL = { Error: 0, Warning: 1, Information: 2 };

  // Ações rápidas, na ordem do produto. Só aparecem as liberadas ao usuário; se faltarem, completa com outros tiles.
  var QUICK = [
    { tile: "compras.new", titleKey: "actNew", subKey: "actNewSub", icon: "sap-icon://add-document" },
    { tile: "compras.mine", titleKey: "actMine", subKey: "actMineSub", icon: "sap-icon://search" },
    { tile: "compras.rfq", titleKey: "actRfq", subKey: "actRfqSub", icon: "sap-icon://compare" },
    { tile: "compras.orders", titleKey: "actOrders", subKey: "actOrdersSub", icon: "sap-icon://sales-order" },
    { tile: "compras.receipts", titleKey: "actReceipts", subKey: "actReceiptsSub", icon: "sap-icon://shipping-status" },
    { tile: "parceiros.search", titleKey: "actPartners", subKey: "actPartnersSub", icon: "sap-icon://supplier" }
  ];

  return BaseController.extend("portal.b1.controller.Home", {
    onInit: function () {
      this.setModel(new JSONModel({}), "home");
      this.getRouter().getRoute("home").attachPatternMatched(this._render, this);
      // Cards de indicadores clicáveis (mouse e teclado): abrem o módulo correspondente
      [["kpiSpend", "compras.orders"], ["kpiOpen", "compras.orders"], ["kpiSaving", "compras.rfqs"],
        ["kpiContracts", "compras.contracts"]].forEach(function (a) {
        var oCard = this.byId(a[0]);
        var go = function () { this.getRouter().navTo(a[1]); }.bind(this);
        oCard.addStyleClass("pb-clickable");
        oCard.attachBrowserEvent("click", function (e) { if (!e.target.closest || !e.target.closest("a, button")) { go(); } });
        oCard.attachBrowserEvent("keydown", function (e) { if (e.target === oCard.getDomRef() && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); go(); } });
        oCard.addEventDelegate({ onAfterRendering: function () {
          var el = oCard.getDomRef();
          if (el) { el.setAttribute("tabindex", "0"); el.setAttribute("role", "link"); el.setAttribute("aria-label", el.querySelector(".pb-kpi-label") ? el.querySelector(".pb-kpi-label").textContent : ""); }
        } });
      }, this);
    },

    _home: function () { return this.getModel("home"); },

    /** Saudação pela hora do dia. */
    _greeting: function (sName) {
      var h = new Date().getHours();
      return this.text(h < 12 ? "homeMorning" : h < 18 ? "homeAfternoon" : "homeEvening", [sName]);
    },

    _hasModule: function (sId) {
      return (this.getModel("session").getProperty("/modules") || []).some(function (m) { return m.id === sId; });
    },

    _render: function () {
      var oSession = this.getModel("session");
      if (!oSession.getProperty("/loggedIn")) { return; }
      var aModules = oSession.getProperty("/modules") || [];
      var oCompras = aModules.filter(function (m) { return m.id === "compras"; })[0];
      var bBuyer = !!(oCompras && oCompras.buyer);
      var bBeto = this._hasModule("beto");
      var sFirst = String(oSession.getProperty("/user/userName") || "").split(" ")[0];
      var cur = new Date().getFullYear();
      this._period = this._period || { mode: "6", year: cur };
      this._rankMode = this._rankMode || "value";
      this._counts = {};
      this._dash = null;
      this._prev = null;
      this._recs = null;
      this._home().setData({
        hello: this._greeting(sFirst),
        subtitle: this.text("homeSubtitle", [oSession.getProperty("/tenant/name"),
          new Date().toLocaleDateString(LOC, { weekday: "long", day: "numeric", month: "long" })]),
        buyer: bBuyer,
        error: false,
        year: String(this._period.year),
        years: [cur - 2, cur - 1, cur].map(function (n) { return { key: String(n) }; }),
        period: { mode: this._period.mode, line: "" },
        kpi: this._emptyKpis(),
        rank: { mode: this._rankMode, items: [], empty: "", note: "" },
        chart: { html: "", legend: "", total: "", delta: {} },
        alertsBusy: true,
        beto: { visible: bBuyer || bBeto, hasModule: bBeto, items: [], recs: [] },
        actions: [],
        modules: []
      });
      this._setLoading(bBuyer);
      this._buildTiles();

      // Contadores primeiro e o painel depois: a sessão do Service Layer atende uma chamada por vez
      var that = this;
      var aCounted = aModules.filter(function (m) { return (m.tiles || []).some(function (t) { return t.counter; }); });
      aCounted.reduce(function (p, m) {
        return p.then(function () {
          return that.api.get("/api/m/" + m.id + "/counters").then(function (o) {
            that._applyCounts(m.id, o);
            if (o && o._pending) { that._recount(m.id, 1); }
          }).catch(function () {});
        });
      }, Promise.resolve()).then(function () {
        that._buildTiles();
        that._buildAlerts();
        if (bBuyer) { return that._loadDash(false); }
        that._home().setProperty("/alertsBusy", false);
        return null;
      }).then(function () { return bBeto ? that._loadRecs() : null; });
    },

    _emptyKpis: function () {
      var dash = "–";
      return {
        spend: { value: dash, sub: "", delta: {}, cmp: "", spark: "" },
        open: { value: dash, sub: "", crit: {}, lateText: "", bar: "" },
        saving: { value: dash, sub: "", foot: "" },
        contracts: { value: dash, sub: "", bar: "", expText: "" }
      };
    },

    /** Skeleton: os cards mantêm o layout e mostram blocos animados no lugar dos números. */
    _setLoading: function (b) {
      ["kpis", "middle"].forEach(function (id) { this.byId(id).toggleStyleClass("pb-is-loading", !!b); }, this);
    },

    _applyCounts: function (sModule, o) {
      var that = this;
      Object.keys(o || {}).forEach(function (k) { if (k.charAt(0) !== "_") { that._counts[sModule + "." + k] = o[k]; } });
    },

    /** Contador que o servidor ainda estava calculando (ex.: aprovações): busca de novo em segundo plano. */
    _recount: function (sModule, nTry) {
      var that = this;
      clearTimeout(this._recountTimer);
      this._recountTimer = setTimeout(function () {
        that.api.get("/api/m/" + sModule + "/counters").then(function (o) {
          that._applyCounts(sModule, o);
          that._buildTiles();
          that._buildAlerts();
          if (o && o._pending && nTry < 8) { that._recount(sModule, nTry + 1); }
        }).catch(function () {});
      }, nTry < 3 ? 3000 : 8000);
    },

    // ---------- Ações rápidas e demais telas ----------
    _tiles: function () {
      var tiles = {};
      (this.getModel("session").getProperty("/modules") || []).forEach(function (m) { (m.tiles || []).forEach(function (t) { tiles[m.id + "." + t.id] = t; }); });
      return tiles;
    },

    /** Rota liberada ao usuário para um tile (ou "" se ele não tem acesso). */
    _route: function (sTile) { var t = this._tiles()[sTile]; return (t && t.route) || ""; },

    _buildTiles: function () {
      var aModules = this.getModel("session").getProperty("/modules") || [];
      var tiles = this._tiles();
      var that = this;
      var c = this._counts;
      var used = {};
      var aActions = QUICK.filter(function (q) { return tiles[q.tile]; }).map(function (q) {
        used[q.tile] = true;
        var n = c[q.tile];
        var fixed = q.subKey === "actNewSub" || q.subKey === "actPartnersSub";
        var sub = fixed ? that.text(q.subKey) : n === undefined ? tiles[q.tile].subtitle : that.text(q.subKey, [int(n)]);
        return { title: that.text(q.titleKey), subtitle: sub, icon: q.icon, route: tiles[q.tile].route };
      });
      // Perfis sem as ações padrão (ex.: só despesas): completa com os tiles que o usuário tem
      Object.keys(tiles).forEach(function (k) {
        if (aActions.length >= 6 || used[k]) { return; }
        used[k] = true;
        aActions.push({ title: tiles[k].title, subtitle: tiles[k].subtitle, icon: tiles[k].icon, route: tiles[k].route });
      });
      var aGroups = aModules.map(function (m) {
        return { title: m.title, tiles: (m.tiles || []).filter(function (t) { return !used[m.id + "." + t.id]; }).map(function (t) {
          var n = c[m.id + "." + t.id];
          return { title: t.title, subtitle: n === undefined ? t.subtitle : int(n) + " · " + t.subtitle, icon: t.icon, route: t.route };
        }) };
      }).filter(function (g) { return g.tiles.length; });
      this._home().setProperty("/actions", aActions);
      this._home().setProperty("/modules", aGroups);
    },

    onTile: function (oEvent) {
      this.getRouter().navTo(oEvent.getSource().getBindingContext("home").getProperty("route"));
    },

    // ---------- Alertas e pendências (também alimentam o sino do cabeçalho) ----------
    _buildAlerts: function () {
      var c = this._counts;
      var d = this._dash;
      var fmt = this.formatter;
      var that = this;
      var a = [];
      var add = function (o) {
        var tone = TONE[{ Error: "critical", Warning: "warning", Information: "info" }[o.state]];
        o.color = tone.color; o.bg = tone.bg;
        o.levelText = that.text({ Error: "hxLvlCritical", Warning: "hxLvlWarning", Information: "hxLvlInfo" }[o.state]);
        o.text = o.count + " " + o.label + (o.detail ? " · " + o.detail : "");
        a.push(o);
      };
      if (c["compras.approvals"] > 0) {
        add({ count: int(c["compras.approvals"]), label: this.text("alertApprovals"), icon: "sap-icon://approvals", state: "Warning", route: "compras.approvals" });
      }
      if (d && d.orders && d.orders.late.count > 0) {
        add({ count: int(d.orders.late.count), label: this.text("alertLate"), detail: this.text("hxLateDetail", [fmt.money(d.orders.late.total), this._periodText()]),
          icon: "sap-icon://alert", state: "Error", route: "compras.orders" });
      }
      if (c["compras.receipts"] > 0) {
        add({ count: int(c["compras.receipts"]), label: this.text("alertReceipts"), icon: "sap-icon://shipping-status", state: "Information", route: "compras.receipts" });
      }
      if (d && d.agreements && d.agreements.expiring > 0) {
        add({ count: int(d.agreements.expiring), label: this.text("alertContracts"), detail: this.text("hxContractsDetail"), icon: "sap-icon://appointment-2", state: "Warning", route: "compras.contracts" });
      }
      if (d && d.agreements && d.agreements.overConsumed > 0) {
        add({ count: int(d.agreements.overConsumed), label: this.text("hxAlertOverConsumed"), icon: "sap-icon://inventory", state: "Warning", route: "compras.contracts" });
      }
      if (c["compras.rfq"] > 0) {
        add({ count: int(c["compras.rfq"]), label: this.text("alertRfq"), detail: this.text("alertRfqDetail"), icon: "sap-icon://history", state: "Information", route: "compras.rfqs" });
      }
      if (c["beto.inbox"] > 0) {
        add({ count: int(c["beto.inbox"]), label: this.text("alertBeto"), detail: this.text("alertBetoDetail"), icon: "sap-icon://lightbulb", state: "Information", route: "beto.inbox" });
      }
      // Por criticidade: críticos, atenção, informativos (estável dentro do mesmo nível)
      a = a.map(function (x, i) { x._i = i; return x; }).sort(function (x, y) { return LEVEL[x.state] - LEVEL[y.state] || x._i - y._i; });
      var n = function (s) { return a.filter(function (x) { return x.state === s; }).length; };
      var sum = {
        critical: n("Error") ? this.text("hxSumCritical", [n("Error")]) : "",
        warning: n("Warning") ? this.text("hxSumWarning", [n("Warning")]) : "",
        info: n("Information") ? this.text("hxSumInfo", [n("Information")]) : ""
      };
      this.getModel("alerts").setData({ items: a, total: a.length, sum: sum, totalText: a.length ? this.text(a.length === 1 ? "alertsOne" : "alertsMany", [a.length]) : "" });
    },

    onAlert: function (oEvent) {
      this.getRouter().navTo(oEvent.getSource().getBindingContext("alerts").getProperty("route"));
    },

    // ---------- Período ----------
    /** Intervalo YYYY-MM do filtro atual. Ano corrente e janelas móveis terminam no mês atual. */
    _range: function () {
      var now = new Date();
      var to = ym(now.getFullYear(), now.getMonth());
      var p = this._period;
      if (p.mode === "6") { return { from: shiftYm(to, -5), to: to }; }
      if (p.mode === "12") { return { from: shiftYm(to, -11), to: to }; }
      if (p.mode === "custom" && p.from && p.to) { return { from: p.from, to: p.to }; }
      var y = Number(p.year) || now.getFullYear();
      return { from: ym(y, 0), to: y === now.getFullYear() ? to : ym(y, 11) };
    },

    _ymLabel: function (s, bYear) {
      var m = Number(s.slice(5, 7)) - 1;
      return MONTHS[m] + (bYear ? "/" + s.slice(2, 4) : "");
    },

    _periodText: function (r) {
      r = r || this._range();
      return r.from === r.to ? this._ymLabel(r.from, true) : this._ymLabel(r.from, true) + " – " + this._ymLabel(r.to, true);
    },

    onPeriodMode: function (oEvent) {
      var sKey = oEvent.getParameter("item").getKey();
      if (sKey === "custom") { this._openCustom(); return; }
      this._period.mode = sKey;
      this._loadDash(false);
    },

    onYear: function (oEvent) {
      this._period.year = Number(oEvent.getParameter("selectedItem").getKey());
      this._period.mode = "year";
      this._loadDash(false);
    },

    onRefresh: function () { this._loadDash(true); },

    onOrders: function () { this.getRouter().navTo("compras.orders"); },

    _loadDash: function (bRefresh) {
      var oHome = this._home();
      var r = this._range();
      var prevR = { from: shiftYm(r.from, -12), to: shiftYm(r.to, -12) };
      var that = this;
      var token = this._loadToken = (this._loadToken || 0) + 1;
      oHome.setProperty("/period/mode", this._period.mode);
      oHome.setProperty("/period/line", this.text("hxPeriodLine", [this._periodText(r), this._periodText(prevR)]));
      oHome.setProperty("/error", false);
      this._setLoading(true);
      this._prev = null;
      return this.api.get("/api/m/compras/dashboard?from=" + r.from + "&to=" + r.to + (bRefresh ? "&refresh=1" : "")).then(function (d) {
        if (token !== that._loadToken) { return null; }
        that._dash = d;
        that._applyDash();
        that._buildAlerts();
        that._setLoading(false);
        oHome.setProperty("/alertsBusy", false);
        // Mesmo período do ano anterior (comparativos): depois, em sequência, com cache no servidor
        return that.api.get("/api/m/compras/dashboard?from=" + prevR.from + "&to=" + prevR.to).then(function (p) {
          if (token !== that._loadToken) { return; }
          that._prev = p;
          that._applyDash();
        }).catch(function () {});
      }).catch(function () {
        if (token !== that._loadToken) { return; }
        oHome.setProperty("/error", true);
        oHome.setProperty("/kpi", that._emptyKpis());
      }).finally(function () {
        if (token !== that._loadToken) { return; }
        that._setLoading(false);
        oHome.setProperty("/alertsBusy", false);
      });
    },

    /** Variação percentual. bGoodUp: alta é boa (verde) ou neutra (azul). */
    _delta: function (cur, prev, bNeutral) {
      if (!prev) { return { text: "", state: "None", icon: "" }; }
      var pct = ((cur - prev) / prev) * 100;
      var s = (pct >= 0 ? "+" : "−") + this._dec(Math.abs(pct), 1) + "%";
      return { text: s, state: bNeutral ? "Information" : pct >= 0 ? "Success" : "Error", icon: pct >= 0 ? "sap-icon://trend-up" : "sap-icon://trend-down" };
    },

    _dec: function (n, d) { return Number(n).toFixed(d).replace(".", DEC); },

    /** Valor curto: R$ 51,29 mi / R$ 230,5 mil. */
    _compact: function (v) {
      var n = Number(v || 0);
      if (Math.abs(n) >= 1e6) { return this.text("homeShortMi", [this._dec(n / 1e6, 2)]); }
      if (Math.abs(n) >= 1e3) { return this.text("homeShortK", [this._dec(n / 1e3, 1)]); }
      return this.formatter.money(n);
    },

    _applyDash: function () {
      var d = this._dash;
      var p = this._prev;
      var fmt = this.formatter;
      var oHome = this._home();
      var k = this._emptyKpis();
      var r = this._range();
      var prevTxt = this.text("hxVsPrev", [this._periodText({ from: shiftYm(r.from, -12), to: shiftYm(r.to, -12) })]);

      if (d.orders) {
        var o = d.orders;
        k.spend = {
          value: this._compact(o.total), full: fmt.money(o.total), sub: this.text("dashOrders", [int(o.count)]),
          delta: p && p.orders ? this._delta(o.total, p.orders.total, true) : {},
          cmp: p && p.orders ? (p.orders.total ? prevTxt : this.text("hxNoPrev")) : "",
          spark: this._spark(o.monthly)
        };
        var lateShare = o.open.total ? (o.late.total / o.open.total) * 100 : 0;
        k.open = {
          value: int(o.open.count), sub: this.text("hxOpenSub", [fmt.money(o.open.total)]),
          crit: o.open.count === 0 ? {} : lateShare >= 30 ? { text: this.text("hxCritHigh"), state: "Error" }
            : o.late.count > 0 ? { text: this.text("hxCritMid"), state: "Warning" } : { text: this.text("hxCritOk"), state: "Success" },
          lateText: o.late.count ? this.text("dashLate", [int(o.late.count), fmt.money(o.late.total)]) : this.text("homeLateNone"),
          lateState: o.late.count ? "Error" : "Success", lateIcon: o.late.count ? "sap-icon://alert" : "sap-icon://accept",
          bar: this._split(100 - lateShare, lateShare, this.text("hxLateShare", [this._dec(lateShare, 0)]))
        };
      }

      var q = d.rfq;
      var has = q.savingPct !== null && q.savingPct !== undefined;
      k.saving = {
        value: has ? this._compact(q.saving) : "–", full: has ? fmt.money(q.saving) : "",
        sub: has ? this.text(q.savingPct >= 0 ? "dashSavingPct" : "dashSavingAbove", [this._dec(Math.abs(q.savingPct), 1)]) : this.text("hxSavingNone"),
        foot: this.text("hxRfqFoot", [int(q.count), int(q.awarded), q.responseRate === null ? "–" : q.responseRate])
      };

      if (d.agreements) {
        var a = d.agreements;
        var cp = Math.min(a.consumption || 0, 100);
        k.contracts = {
          value: int(a.active),
          sub: a.planned ? this.text("hxConsumed", [fmt.pct(a.consumption || 0), this._compact(a.used), this._compact(a.planned)]) : this.text("hxNoPlanned"),
          bar: a.planned ? "<div class=\"pb-meter" + (cp >= 90 ? " pb-meter-high" : "") + "\" role=\"meter\" aria-valuemin=\"0\" aria-valuemax=\"100\" aria-valuenow=\"" + Math.round(cp) +
            "\" aria-label=\"" + esc(fmt.pct(a.consumption || 0)) + "\"><span style=\"width:" + cp + "%\"></span></div>" : "",
          expText: a.expiring ? this.text("dashExpiring", [int(a.expiring)]) : this.text("hxNoExpiring"),
          expState: a.expiring ? "Warning" : "Success"
        };
      } else {
        k.contracts.sub = this.text("hxNoContracts");
      }
      oHome.setProperty("/kpi", k);
      this._buildRank();
      this._buildChart();
      this._buildInsights();
    },

    _split: function (okPct, latePct, label) {
      return "<div class=\"pb-split\" role=\"img\" aria-label=\"" + esc(label) + "\" title=\"" + esc(label) + "\"><span class=\"pb-split-ok\" style=\"width:" +
        okPct.toFixed(1) + "%\"></span><span class=\"pb-split-late\" style=\"width:" + latePct.toFixed(1) + "%\"></span></div>";
    },

    _spark: function (aValues) {
      if (!aValues || aValues.length < 2) { return ""; }
      var max = Math.max.apply(null, aValues.concat([1]));
      var step = 200 / (aValues.length - 1);
      var pts = aValues.map(function (v, i) { return (i * step).toFixed(1) + "," + (30 - (v / max) * 26).toFixed(1); }).join(" ");
      return "<svg class=\"pb-spark\" viewBox=\"0 0 200 32\" preserveAspectRatio=\"none\" aria-hidden=\"true\">" +
        "<polygon points=\"0,32 " + pts + " 200,32\" class=\"pb-spark-area\"/><polyline points=\"" + pts + "\" class=\"pb-spark-line\"/></svg>";
    },

    // ---------- Ranking de fornecedores ----------
    onRankMode: function (oEvent) {
      this._rankMode = oEvent.getParameter("item").getKey();
      this._buildRank();
    },

    _buildRank: function () {
      var d = this._dash;
      var oHome = this._home();
      var fmt = this.formatter;
      var that = this;
      var mode = this._rankMode;
      oHome.setProperty("/rank/mode", mode);
      if (!d || !d.orders) { oHome.setProperty("/rank", { mode: mode, items: [], empty: this.text("homeNoData"), note: "" }); return; }
      var list = mode === "count" ? d.orders.topByCount : mode === "ticket" ? d.orders.topByTicket : d.orders.topVendors;
      list = list || [];
      var key = mode === "count" ? "count" : mode === "ticket" ? "ticket" : "total";
      var max = list.length ? list[0][key] || 1 : 1;
      var items = list.map(function (v, i) {
        var val = mode === "count" ? that.text("hxNOrders", [int(v.count)]) : mode === "ticket" ? that._compact(v.ticket) : that._compact(v.total);
        var w = Math.max(Math.round((v[key] / max) * 100), 2);
        return {
          rank: String(i + 1), name: v.cardName || v.cardCode, valueText: val,
          bar: "<div class=\"pb-bar\" aria-hidden=\"true\"><span style=\"width:" + w + "%\"></span></div>",
          meta: that.text("hxRankMeta", [that._dec(v.share, 1), fmt.money(v.total), int(v.count)])
        };
      });
      oHome.setProperty("/rank", {
        mode: mode, items: items,
        empty: items.length ? "" : this.text(mode === "ticket" ? "hxRankTicketNone" : "homeNoData"),
        note: mode === "ticket" ? this.text("hxRankTicketNote") : ""
      });
    },

    // ---------- Visão de compras (gráfico) ----------
    _buildChart: function () {
      var d = this._dash;
      var p = this._prev;
      var oHome = this._home();
      if (!d || !d.orders || !d.period) { oHome.setProperty("/chart", { html: "", legend: "", total: "", delta: {} }); return; }
      var fmt = this.formatter;
      var that = this;
      var months = d.period.months;
      var cur = d.orders.monthly;
      var prev = p && p.orders ? p.orders.monthly : null;
      var max = 0;
      cur.forEach(function (v, i) { max = Math.max(max, v || 0, prev ? prev[i] || 0 : 0); });
      var nice = this._niceMax(max);
      var n = months.length;
      var cols = "";
      months.forEach(function (m, i) {
        var hc = cur[i] ? Math.max((cur[i] / nice) * 100, 1.5) : 0;
        var hp = prev && prev[i] ? Math.max((prev[i] / nice) * 100, 1.5) : 0;
        var mPrev = shiftYm(m, -12);
        var label = that._ymLabel(m, true) + ": " + fmt.money(cur[i] || 0) + (prev ? " · " + that._ymLabel(mPrev, true) + ": " + fmt.money(prev[i] || 0) : "");
        var showYear = i === 0 || m.slice(5) === "01";
        cols += "<div class=\"pb-col\" tabindex=\"0\" role=\"img\" aria-label=\"" + esc(label) + "\">" +
          "<div class=\"pb-col-bars\">" + (prev ? "<span class=\"pb-b-prev\" style=\"height:" + hp.toFixed(1) + "%\"></span>" : "") +
          "<span class=\"pb-b-cur\" style=\"height:" + hc.toFixed(1) + "%\"></span></div>" +
          "<em>" + esc(that._ymLabel(m, false)) + (showYear ? "<small>" + m.slice(0, 4) + "</small>" : "") + "</em>" +
          "<div class=\"pb-tip\" role=\"presentation\"><b>" + esc(that._ymLabel(m, true)) + "</b>" + esc(fmt.money(cur[i] || 0)) +
          (prev ? "<span>" + esc(that._ymLabel(mPrev, true)) + ": " + esc(fmt.money(prev[i] || 0)) + "</span>" : "") + "</div></div>";
      });
      var axis = [nice, nice / 2, 0].map(function (v) { return "<i><b>" + esc(v ? that._compact(v) : "0") + "</b></i>"; }).join("");
      var html = "<div class=\"pb-chart\" style=\"--n:" + n + "\"><div class=\"pb-axis\">" + axis + "</div>" +
        "<div class=\"pb-plot\">" + cols + "</div></div>";
      var r = this._range();
      var prevR = { from: shiftYm(r.from, -12), to: shiftYm(r.to, -12) };
      oHome.setProperty("/chart", {
        html: html,
        legend: "<div class=\"pb-legend\"><span><i class=\"pb-lg-cur\"></i>" + esc(this._periodText(r)) + "</span>" +
          (prev ? "<span><i class=\"pb-lg-prev\"></i>" + esc(this._periodText(prevR)) + "</span>" : "") + "</div>",
        total: this._compact(d.orders.total), totalFull: fmt.money(d.orders.total),
        delta: prev ? this._delta(d.orders.total, p.orders.total, true) : {},
        deltaLabel: prev ? (p.orders.total ? this.text("hxVsPrevShort") : this.text("hxNoPrev")) : ""
      });
    },

    /** Topo "redondo" para o eixo (1, 2, 2,5, 5 × 10^n). */
    _niceMax: function (v) {
      if (!v) { return 1; }
      var e = Math.pow(10, Math.floor(Math.log10(v)));
      var f = [1, 2, 2.5, 5, 10].filter(function (x) { return x * e >= v; })[0];
      return f * e;
    },

    _openCustom: function () {
      var that = this;
      var cur = new Date().getFullYear();
      if (!this._custom) {
        var months = MONTHS.map(function (m, i) { return new Item({ key: String(i), text: m }); });
        var years = [cur - 3, cur - 2, cur - 1, cur].map(function (y) { return new Item({ key: String(y), text: String(y) }); });
        var mk = function () { return { m: new Select({ width: "100%", items: months.map(function (it) { return it.clone(); }) }), y: new Select({ width: "100%", items: years.map(function (it) { return it.clone(); }) }) }; };
        this._cf = mk();
        this._ct = mk();
        var row = function (o) { return new HBox({ items: [o.m, o.y], renderType: "Bare" }).addStyleClass("pb-custom-row"); };
        this._custom = new ResponsivePopover({
          title: this.text("homeCustomTitle"), placement: "Bottom", contentWidth: "18rem",
          content: [new VBox({ items: [
            new Label({ text: this.text("homeFrom") }), row(this._cf),
            new Label({ text: this.text("homeTo") }).addStyleClass("sapUiSmallMarginTop"), row(this._ct),
            new Label({ text: this.text("hxCustomMax"), wrapping: true }).addStyleClass("sapUiSmallMarginTop")
          ] }).addStyleClass("sapUiSmallMargin")],
          endButton: new Button({ text: this.text("homeApply"), type: "Emphasized", press: function () {
            var a = ym(Number(that._cf.y.getSelectedKey()), Number(that._cf.m.getSelectedKey()));
            var b = ym(Number(that._ct.y.getSelectedKey()), Number(that._ct.m.getSelectedKey()));
            var from = a < b ? a : b;
            var to = a < b ? b : a;
            // no máximo 24 meses (limite do servidor): corta o início
            var lim = shiftYm(to, -23);
            if (from < lim) { from = lim; }
            that._period = { mode: "custom", year: that._period.year, from: from, to: to };
            that._custom.close();
            that._loadDash(false);
          } }),
          afterClose: function () { that._home().setProperty("/period/mode", that._period.mode); }
        });
        this.getView().addDependent(this._custom);
      }
      var r = this._range();
      this._cf.m.setSelectedKey(String(Number(r.from.slice(5, 7)) - 1)); this._cf.y.setSelectedKey(r.from.slice(0, 4));
      this._ct.m.setSelectedKey(String(Number(r.to.slice(5, 7)) - 1)); this._ct.y.setSelectedKey(r.to.slice(0, 4));
      this._custom.openBy(this.byId("periodMode"));
    },

    // ---------- Beto Intelligence ----------
    _loadRecs: function () {
      var that = this;
      return this.api.get("/api/m/beto/recommendations?status=PENDENTE&limit=50").then(function (o) {
        that._recs = (o && o.items) || [];
        that._buildInsights();
      }).catch(function () { that._recs = null; that._buildInsights(); });
    },

    _buildInsights: function () {
      var oHome = this._home();
      var that = this;
      var fmt = this.formatter;
      var d = this._dash;
      var r = this._range();
      var months = d && d.period ? d.period.months : [];
      var items = d ? BetoInsights.build({
        dash: d, prev: this._prev, recs: this._recs,
        monthLabel: function (i) { return months[i] ? that._ymLabel(months[i], true) : ""; },
        t: function (k, a) { return that.text(k, a); },
        money: fmt.money, compact: this._compact.bind(this), int: int,
        pct: function (v) { return that._dec(v, 1) + "%"; }, dec: this._dec.bind(this),
        routes: { kpis: this._route("compras.kpi"), orders: this._route("compras.orders"), contracts: this._route("compras.contracts"), rfqs: this._route("compras.rfq") },
        period: this._periodText(r)
      }) : [];
      items.forEach(function (x) { var t = TONE[x.tone] || TONE.neutral; x.color = t.color; x.bg = t.bg; x.planned = !!x.planned; });
      var recs = BetoInsights.topRecommendations(this._recs, 3).map(function (x) {
        return { id: x.id, title: x.title, impact: x.impactBRL ? that._compact(x.impactBRL) : "" };
      });
      oHome.setProperty("/beto/items", items);
      oHome.setProperty("/beto/recs", recs);
    },

    onInsight: function (oEvent) {
      var s = oEvent.getSource().getBindingContext("home").getProperty("route");
      if (s) { this.getRouter().navTo(s); }
    },

    onRec: function () { this.getRouter().navTo("beto.inbox"); },

    onBeto: function () { this.getRouter().navTo("beto.inbox"); }
  });
});
