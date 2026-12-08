sap.ui.define(["portal/b1/controller/BaseController"], function (BaseController) {
  "use strict";

  var esc = function (s) { return String(s === null || s === undefined ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c]; }); };
  var LOC = { pt: "pt-BR", en: "en-US", es: "es-ES" }[window.__pbLang] || "pt-BR";
  var oB = null; // textos (i18n), definido no onInit
  var T = function (k, a) { return oB ? oB.getText(k, a) : k; };
  var nf = function (v, d) { return Number(v).toLocaleString(LOC, { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 }); };
  var brl0 = function (v) { return Number(v).toLocaleString(LOC, { style: "currency", currency: "BRL", currencyDisplay: "narrowSymbol", maximumFractionDigits: 0 }); };
  var brl = function (v) { return Number(v).toLocaleString(LOC, { style: "currency", currency: "BRL", currencyDisplay: "narrowSymbol" }); };
  var MONTHS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map(function (i) { return new Date(2000, i, 1).toLocaleString(LOC, { month: "short" }).replace(".", ""); });
  var PILL = { good: "kxPillGood", warn: "kxPillWarn", bad: "kxPillBad" };
  var dmy = function (s) { var d = new Date(String(s).slice(0, 10) + "T12:00:00"); return isNaN(d) ? String(s) : d.toLocaleDateString(LOC); };

  function fmt(k) {
    if (k.value === null || k.value === undefined) { return "—"; }
    if (k.kind === "money") { return brl0(k.value); }
    if (k.kind === "pct") { return nf(k.value, 1) + "%"; }
    if (k.kind === "days") { return T("kxDays", [nf(k.value, 1)]); }
    return nf(k.value);
  }

  function delta(k, year) {
    var up, txt, good = null;
    if (k.delta !== null && k.delta !== undefined) { up = k.delta >= 0; txt = (up ? "+" : "") + nf(k.delta, 1) + "% vs " + (year - 1); }
    else if (k.deltaAbs !== null && k.deltaAbs !== undefined) { up = k.deltaAbs >= 0; txt = T("kxDeltaDays", [(up ? "+" : "") + nf(k.deltaAbs, 1), year - 1]); good = k.deltaGood === "down" ? !up : null; }
    else { return ""; }
    var cls = good === null ? "pbKxDeltaN" : (good ? "pbKxDeltaG" : "pbKxDeltaB");
    return "<span class='pbKxDelta " + cls + "'>" + (up ? "▲" : "▼") + " " + esc(txt) + "</span>";
  }

  function card(k, year) {
    return "<button class='pbKxCard pbKx-" + k.status + "' data-route='" + esc(k.route) + "' title='" + esc(k.help) + "'>" +
      "<span class='pbKxTop'><span class='pbKxName'>" + esc(k.title) + "</span>" + (PILL[k.status] ? "<span class='pbKxPill'>" + esc(T(PILL[k.status])) + "</span>" : "") + "</span>" +
      "<span class='pbKxVal'>" + esc(fmt(k)) + "</span>" + delta(k, year) +
      "<span class='pbKxSub'>" + esc(k.sub) + "</span>" +
      "<span class='pbKxRead'>" + esc(k.reading) + "</span></button>";
  }

  function monthly(m, year) {
    var upto = m.upToMonth, max = Math.max.apply(null, m.current.slice(0, upto + 1).concat(m.previous, [1]));
    var H = 150, bars = "";
    for (var i = 0; i < 12; i++) {
      var hp = Math.round((m.previous[i] / max) * H), hc = i <= upto ? Math.round((m.current[i] / max) * H) : 0;
      bars += "<div class='pbKxMonth' title='" + esc(MONTHS[i] + ": " + brl0(m.current[i]) + " (" + (year) + ") · " + brl0(m.previous[i]) + " (" + (year - 1) + ")") + "'>" +
        "<div class='pbKxBars'><i class='pbKxBarP' style='height:" + hp + "px'></i><i class='pbKxBarC' style='height:" + hc + "px'></i></div><span>" + MONTHS[i] + "</span></div>";
    }
    return "<section class='pbKxPanel pbKxWide'><h3>" + esc(T("kxByMonth")) + "</h3>" +
      "<div class='pbKxLegend'><span><i class='pbKxBarC'></i>" + year + "</span><span><i class='pbKxBarP'></i>" + (year - 1) + "</span></div>" +
      "<div class='pbKxChart'>" + bars + "</div></section>";
  }

  function vendors(list) {
    if (!list.length) { return "<section class='pbKxPanel'><h3>" + esc(T("kxTopVendors")) + "</h3><p class='pbKxEmpty'>" + esc(T("kxNoPurchases")) + "</p></section>"; }
    return "<section class='pbKxPanel'><h3>" + esc(T("kxTopVendors")) + "</h3>" + list.map(function (v) {
      return "<div class='pbKxRow'><div class='pbKxRowMain'><b>" + esc(v.cardName || v.cardCode) + "</b><span>" + esc(T(v.count === 1 ? "kxOrdersOne" : "kxOrdersMany", [v.count])) + " · " + nf(v.share, 1) + "%</span></div>" +
        "<em>" + esc(brl0(v.total)) + "</em><div class='pbKxRowBar'><i style='width:" + Math.min(100, v.share * 1.6) + "%'></i></div></div>";
    }).join("") + "</section>";
  }

  function lates(list) {
    if (!list.length) { return "<section class='pbKxPanel pbKxFull'><h3>" + esc(T("kxLatest")) + "</h3><p class='pbKxEmpty'>" + esc(T("kxNoLate")) + "</p></section>"; }
    return "<section class='pbKxPanel pbKxFull'><h3>" + esc(T("kxLatest")) + "</h3><div class='pbKxLate'>" + list.map(function (o) {
      return "<button class='pbKxLateRow' data-route='compras.orders'><span class='pbKxLateDays'>" + o.daysLate + "<small>" + esc(T("kxDaysShort")) + "</small></span>" +
        "<span class='pbKxRowMain'><b>" + esc(T("kxOrderLine", [o.docNum, o.cardName || o.cardCode])) + "</b><span>" + esc(T("kxDueOn", [dmy(o.dueDate)])) + "</span></span>" +
        "<em>" + esc(brl(o.total)) + "</em></button>";
    }).join("") + "</div></section>";
  }

  return BaseController.extend("portal.b1.modules.compras.controller.Kpis", {
    onInit: function () {
      oB = this.getOwnerComponent().getModel("i18n").getResourceBundle();
      this._data = null;
      this.byId("kpiBody").attachAfterRendering(this._paint, this);
      this.getRouter().getRoute("compras.kpis").attachPatternMatched(function () { if (this.routeOk()) { this._load(false); } }, this);
    },

    onRefresh: function () { this._load(true); },

    _load: function (bForce) {
      var that = this;
      this.busy(this.api.get("/api/m/compras/kpis" + (bForce ? "?refresh=1" : ""))).then(function (d) { that._data = d; that._error = null; that._paint(); })
        .catch(function (e) { that._data = null; that._error = e && e.message; that._paint(); });
    },

    _paint: function () {
      var o = this.byId("kpiBody"), dom = o && o.getDomRef();
      if (!dom) { return; }
      var d = this._data, h;
      if (!d) { h = this._error ? "<p class='pbKxEmpty'>" + esc(this._error) + "</p>" : ""; }
      else {
        var at = new Date(d.generatedAt).toLocaleTimeString(LOC, { hour: "2-digit", minute: "2-digit" });
        h = "<div class='pbKxHead'><div><h2>" + esc(d.summary.headline) + "</h2><p>" + esc(T("kxAsOf", [dmy(d.asOf), at])) + "</p></div></div>" +
          "<div class='pbKxGrid'>" + d.kpis.map(function (k) { return card(k, d.year); }).join("") + "</div>" +
          "<div class='pbKxCols'>" + monthly(d.monthly, d.year) + vendors(d.topVendors) + "</div>" + lates(d.lateOrders);
      }
      dom.innerHTML = "<div class='pbKx'>" + h + "</div>";
      if (this._boundDom !== dom) {
        this._boundDom = dom;
        var that = this;
        dom.addEventListener("click", function (e) {
          var el = e.target.closest("[data-route]");
          if (el && /^[a-zA-Z.]+$/.test(el.getAttribute("data-route"))) { that.getRouter().navTo(el.getAttribute("data-route")); }
        });
      }
    }
  });
});
