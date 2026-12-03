sap.ui.define(["portal/b1/controller/BaseController"], function (BaseController) {
  "use strict";

  var esc = function (s) { return String(s === null || s === undefined ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c]; }); };
  var nf = function (v, d) { return Number(v).toLocaleString("pt-BR", { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 }); };
  var brl0 = function (v) { return Number(v).toLocaleString("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 }); };
  var brl = function (v) { return Number(v).toLocaleString("pt-BR", { style: "currency", currency: "BRL" }); };
  var MONTHS = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
  var PILL = { good: "No alvo", warn: "Atenção", bad: "Crítico" };

  function fmt(k) {
    if (k.value === null || k.value === undefined) { return "—"; }
    if (k.kind === "money") { return brl0(k.value); }
    if (k.kind === "pct") { return nf(k.value, 1) + "%"; }
    if (k.kind === "days") { return nf(k.value, 1) + " dias"; }
    return nf(k.value);
  }

  function delta(k, year) {
    var up, txt, good = null;
    if (k.delta !== null && k.delta !== undefined) { up = k.delta >= 0; txt = (up ? "+" : "") + nf(k.delta, 1) + "% vs " + (year - 1); }
    else if (k.deltaAbs !== null && k.deltaAbs !== undefined) { up = k.deltaAbs >= 0; txt = (up ? "+" : "") + nf(k.deltaAbs, 1) + " dias vs " + (year - 1); good = k.deltaGood === "down" ? !up : null; }
    else { return ""; }
    var cls = good === null ? "pbKxDeltaN" : (good ? "pbKxDeltaG" : "pbKxDeltaB");
    return "<span class='pbKxDelta " + cls + "'>" + (up ? "▲" : "▼") + " " + esc(txt) + "</span>";
  }

  function card(k, year) {
    return "<button class='pbKxCard pbKx-" + k.status + "' data-route='" + esc(k.route) + "' title='" + esc(k.help) + "'>" +
      "<span class='pbKxTop'><span class='pbKxName'>" + esc(k.title) + "</span>" + (PILL[k.status] ? "<span class='pbKxPill'>" + PILL[k.status] + "</span>" : "") + "</span>" +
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
    return "<section class='pbKxPanel pbKxWide'><h3>Compras por mês</h3>" +
      "<div class='pbKxLegend'><span><i class='pbKxBarC'></i>" + year + "</span><span><i class='pbKxBarP'></i>" + (year - 1) + "</span></div>" +
      "<div class='pbKxChart'>" + bars + "</div></section>";
  }

  function vendors(list) {
    if (!list.length) { return "<section class='pbKxPanel'><h3>Maiores fornecedores</h3><p class='pbKxEmpty'>Sem compras no ano.</p></section>"; }
    return "<section class='pbKxPanel'><h3>Maiores fornecedores</h3>" + list.map(function (v) {
      return "<div class='pbKxRow'><div class='pbKxRowMain'><b>" + esc(v.cardName || v.cardCode) + "</b><span>" + v.count + (v.count === 1 ? " pedido" : " pedidos") + " · " + nf(v.share, 1) + "%</span></div>" +
        "<em>" + esc(brl0(v.total)) + "</em><div class='pbKxRowBar'><i style='width:" + Math.min(100, v.share * 1.6) + "%'></i></div></div>";
    }).join("") + "</section>";
  }

  function lates(list) {
    if (!list.length) { return "<section class='pbKxPanel pbKxFull'><h3>Maiores atrasos</h3><p class='pbKxEmpty'>Nenhum pedido com entrega vencida. ✅</p></section>"; }
    return "<section class='pbKxPanel pbKxFull'><h3>Maiores atrasos</h3><div class='pbKxLate'>" + list.map(function (o) {
      return "<button class='pbKxLateRow' data-route='compras.orders'><span class='pbKxLateDays'>" + o.daysLate + "<small>dias</small></span>" +
        "<span class='pbKxRowMain'><b>Pedido " + esc(o.docNum) + " · " + esc(o.cardName || o.cardCode) + "</b><span>Entrega prevista em " + esc(String(o.dueDate).slice(0, 10).split("-").reverse().join("/")) + "</span></span>" +
        "<em>" + esc(brl(o.total)) + "</em></button>";
    }).join("") + "</div></section>";
  }

  return BaseController.extend("portal.b1.modules.compras.controller.Kpis", {
    onInit: function () {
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
        var at = new Date(d.generatedAt).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
        h = "<div class='pbKxHead'><div><h2>" + esc(d.summary.headline) + "</h2><p>Posição de " + esc(d.asOf.split("-").reverse().join("/")) + " · dados do SAP, atualizados às " + at + "</p></div></div>" +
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
