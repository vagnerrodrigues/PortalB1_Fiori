sap.ui.define([
  "portal/b1/controller/BaseController",
  "sap/ui/model/json/JSONModel",
  "sap/ui/model/Filter",
  "sap/m/MessageBox"
], function (BaseController, JSONModel, Filter, MessageBox) {
  "use strict";

  var LOC = { pt: "pt-BR", en: "en-US", es: "es-ES" }[window.__pbLang] || "pt-BR";
  var URG_STATE = { late: "Error", soon: "Warning", ok: "Success", none: "None" };
  var SUG = {
    agreement: { key: "sugAgreement", icon: "sap-icon://umbrella", state: "Indication05" },
    order: { key: "sugOrder", icon: "sap-icon://sales-order", state: "Indication04" },
    rfq: { key: "sugRfq", icon: "sap-icon://compare", state: "Indication06" }
  };
  var REASON_ICON = { multi: "sap-icon://combine", volume: "sap-icon://trend-up", bestPrice: "sap-icon://lead",
    agreement: "sap-icon://umbrella", recurring: "sap-icon://repost", canWait: "sap-icon://pending" };

  var qty = function (v) { return Number(v || 0).toLocaleString(LOC, { maximumFractionDigits: 3 }); };
  var brl = function (v) { return Number(v || 0).toLocaleString(LOC, { style: "currency", currency: "BRL", currencyDisplay: "narrowSymbol" }); };
  var dmy = function (s) { var d = new Date(String(s).slice(0, 10) + "T12:00:00"); return isNaN(d) ? String(s || "") : d.toLocaleDateString(LOC); };
  var brl0 = function (v) { return Number(v || 0).toLocaleString(LOC, { style: "currency", currency: "BRL", currencyDisplay: "narrowSymbol", maximumFractionDigits: 0 }); };
  /** Valor resumido para o tile (R$ 12.400 → "12,4" + escala "mil"). */
  var compact = function (v, T) {
    var n = Number(v || 0), a = Math.abs(n);
    if (a >= 1e6) { return { value: (n / 1e6).toLocaleString(LOC, { maximumFractionDigits: 1 }), scale: T("consScaleM") }; }
    if (a >= 1e3) { return { value: (n / 1e3).toLocaleString(LOC, { maximumFractionDigits: 1 }), scale: T("consScaleK") }; }
    return { value: n.toLocaleString(LOC, { maximumFractionDigits: 0 }), scale: "" };
  };

  return BaseController.extend("portal.b1.modules.compras.controller.Consolidation", {
    fmtQty: qty,

    onInit: function () {
      this.setModel(new JSONModel({ groups: [], byVendor: [], summary: {}, kpi: {} }), "cons");
      this.setModel(new JSONModel({ tab: "items", only: "cons", search: "", branch: "", busy: false, shown: 0,
        selGroups: 0, selText: "", allSelected: false }), "view");
      this.setModel(new JSONModel({ branches: [], branchItems: [], vendorSuggest: [] }), "md");
      this.setModel(new JSONModel({}), "det");
      this.setModel(new JSONModel({ items: [] }), "ord");
      this.getRouter().getRoute("compras.consolidation").attachPatternMatched(this._onMatched, this);
    },

    _onMatched: function () {
      if (!this.routeOk()) { return; }
      var oMd = this.getModel("md");
      this.api.get("/api/m/compras/branches").then(function (a) {
        oMd.setProperty("/branches", a);
        oMd.setProperty("/branchItems", [{ key: "", text: this.text("consAllBranches") }].concat(a.map(function (b) { return { key: String(b.id), text: b.name }; })));
        this._branchNames = {};
        a.forEach(function (b) { this._branchNames[String(b.id)] = b.name; }.bind(this));
        this._decorateBranches();
      }.bind(this)).catch(function () {});
      this.onRefresh();
    },

    onRefresh: function (oEvent) {
      var oView = this.getModel("view");
      var sBranch = oView.getProperty("/branch");
      var bForce = !!(oEvent && oEvent.getSource && oEvent.getSource().getIcon && oEvent.getSource().getIcon() === "sap-icon://refresh");
      var q = [];
      if (sBranch) { q.push("branch=" + encodeURIComponent(sBranch)); }
      if (bForce) { q.push("refresh=1"); }
      oView.setProperty("/busy", true);
      this.api.get("/api/m/compras/consolidation" + (q.length ? "?" + q.join("&") : "")).then(function (d) {
        this._setData(d);
      }.bind(this)).catch(function () {}).then(function () { oView.setProperty("/busy", false); });
    },

    // ---------- dados ----------
    _setData: function (d) {
      var that = this;
      (d.groups || []).forEach(function (g) {
        g.selected = false;
        g.lines.forEach(function (l) { l.selected = !l.inRfq && !l.inOrder; });
        that._decorateGroup(g);
      });
      var s = d.summary || {};
      var T = this.text.bind(this);
      var v = compact(s.consolidableValue || s.estimatedValue, T), sv = compact(s.potentialSaving, T);
      d.kpi = {
        opp: String(s.consolidable || 0),
        oppSub: this.text("consKpiOppSub", [s.consolidable || 0, s.groups || 0]),
        value: v.value, valueScale: v.scale,
        valueFoot: this.text("consKpiValueFoot", [brl0(s.estimatedValue)]),
        saving: sv.value, savingScale: sv.scale
      };
      this.getModel("cons").setData(d);
      this._decorateBranches();
      // Sem nada consolidável: mostra tudo, para a tela não parecer vazia
      if (!s.consolidable && this.getModel("view").getProperty("/only") === "cons") { this.getModel("view").setProperty("/only", "all"); }
      this._applyFilter();
      this._updateSelection();
    },

    _decorateBranches: function () {
      var m = this._branchNames || {};
      var oCons = this.getModel("cons");
      ["groups", "byVendor"].forEach(function (k) {
        (oCons.getProperty("/" + k) || []).forEach(function (x) { x.branchName = x.branch !== null && x.branch !== undefined ? m[String(x.branch)] || "" : ""; });
      });
      oCons.refresh();
    },

    _decorateGroup: function (g) {
      var free = g.lines.filter(function (l) { return !l.inRfq && !l.inOrder; });
      var nReq = g.requests;
      g.requestsText = nReq === 1 ? this.text("consRequestsOne")
        : this.text("consRequests", [nReq, g.requesters.length]);
      g.inRfqText = g.inRfqLines ? this.text("consInRfq", [g.inRfqLines]) : "";
      g.inOrderText = g.inOrderLines ? this.text("consInOrder", [g.inOrderLines]) : "";
      g.volumeText = g.volumeFactor && g.volumeFactor >= 1.2 ? this.text("consVolume", [g.volumeFactor.toLocaleString(LOC)]) : "";
      g.urgencyText = this.text("urg_" + g.urgency);
      g.urgencyState = URG_STATE[g.urgency] || "None";
      var wait = (g.reasons || []).filter(function (r) { return r.code === "canWait"; })[0];
      g.waitText = wait ? this.text("consCanWait", [dmy(wait.until)]) : "";
      g.bestText = g.price && g.price.bestPrice !== null && g.price.bestPrice < (g.refPrice || 0) ? this.text("consBest12m", [brl(g.price.bestPrice)]) : "";
      if (g.agreement && g.suggestion === "agreement") {
        g.priceText = this.text("consPriceAgreement", [g.agreement.agreementNo]);
      } else if (g.price) {
        g.priceText = this.text("consPriceLast", [g.price.lastCardName, dmy(g.price.lastDate)]);
      } else {
        g.priceText = this.text("consNoHistory");
      }
      var sug = SUG[g.suggestion] || SUG.rfq;
      g.suggestionText = this.text(sug.key);
      g.suggestionIcon = sug.icon;
      g.suggestionState = sug.state;
      g.freeQty = free.reduce(function (s, l) { return s + l.quantity; }, 0);
    },

    _reasonTexts: function (g) {
      var that = this;
      return (g.reasons || []).map(function (r) {
        var t;
        switch (r.code) {
          case "multi": t = that.text("consReasonMulti", [r.requests, r.requesters]); break;
          case "volume": t = that.text("consReasonVolume", [r.factor.toLocaleString(LOC)]); break;
          case "bestPrice": t = that.text("consReasonBest", [brl(r.bestPrice), r.cardName, brl(r.saving)]); break;
          case "agreement": t = that.text(r.covers ? "consReasonAgreementCovers" : "consReasonAgreementPartial", [r.agreementNo, qty(r.openQty)]); break;
          case "recurring": t = that.text("consReasonRecurring", [r.orders]); break;
          case "canWait": t = that.text("consReasonCanWait", [dmy(r.until)]); break;
          default: t = r.code;
        }
        return { text: t, icon: REASON_ICON[r.code] || "sap-icon://hint" };
      });
    },

    // ---------- filtros ----------
    onSearch: function () { this._applyFilter(); },
    onFilter: function () { this._applyFilter(); },
    onBranchChange: function () { this.onRefresh(); },
    onKpiCons: function () { this.getModel("view").setProperty("/only", "cons"); this.getModel("view").setProperty("/tab", "items"); this._applyFilter(); },
    onKpiAll: function () { this.getModel("view").setProperty("/only", "all"); this.getModel("view").setProperty("/tab", "items"); this._applyFilter(); },

    _applyFilter: function () {
      var oView = this.getModel("view");
      var bOnly = oView.getProperty("/only") === "cons";
      var s = String(oView.getProperty("/search") || "").toLowerCase();
      var fn = function (g) {
        if (bOnly && !g.consolidable) { return false; }
        if (!s) { return true; }
        return [g.itemCode, g.itemName, g.vendor && g.vendor.cardName, g.requesters.join(" "), g.requestNums.join(" ")]
          .join(" ").toLowerCase().indexOf(s) >= 0;
      };
      var oBinding = this.byId("groups").getBinding("items");
      if (oBinding) { oBinding.filter([new Filter({ path: "", test: fn })]); }
      oView.setProperty("/shown", (this.getModel("cons").getProperty("/groups") || []).filter(fn).length);
    },

    // ---------- seleção ----------
    _visibleGroups: function () {
      var oBinding = this.byId("groups").getBinding("items");
      return oBinding ? oBinding.getContexts(0, 10000).map(function (c) { return c.getObject(); }) : [];
    },

    onSelectAll: function (oEvent) {
      var b = oEvent.getParameter("selected");
      this._visibleGroups().forEach(function (g) { if (g.freeLines) { g.selected = b; } });
      this.getModel("cons").refresh();
      this._updateSelection();
    },

    onSelectionChange: function () { this._updateSelection(); },

    _selected: function () {
      return (this.getModel("cons").getProperty("/groups") || []).filter(function (g) {
        return g.selected && g.lines.some(function (l) { return l.selected && !l.inRfq && !l.inOrder; });
      });
    },

    _updateSelection: function () {
      var a = this._selected();
      var oView = this.getModel("view");
      var nLines = 0, oReq = {}, fValue = 0;
      a.forEach(function (g) {
        g.lines.forEach(function (l) {
          if (!l.selected || l.inRfq || l.inOrder) { return; }
          nLines += 1;
          oReq[l.prEntry] = true;
          fValue += (g.refPrice || 0) * l.quantity;
        });
      });
      oView.setProperty("/selGroups", a.length);
      oView.setProperty("/selText", a.length ? this.text("consSelected", [a.length, nLines, Object.keys(oReq).length, brl(fValue)]) : this.text("consNone"));
      var aVis = this._visibleGroups().filter(function (g) { return g.freeLines; });
      oView.setProperty("/allSelected", aVis.length > 0 && aVis.every(function (g) { return g.selected; }));
    },

    onPickVendor: function (oEvent) {
      var v = oEvent.getSource().getBindingContext("cons").getObject();
      var oCons = this.getModel("cons");
      (oCons.getProperty("/groups") || []).forEach(function (g) { g.selected = v.groupKeys.indexOf(g.key) >= 0; });
      oCons.refresh();
      var oView = this.getModel("view");
      oView.setProperty("/only", "all");
      oView.setProperty("/tab", "items");
      this._applyFilter();
      this._updateSelection();
      this.toast(this.text("consVendorPicked", [v.items, v.cardName]));
    },

    /** Itens selecionados precisam ser da mesma filial: o documento do B1 tem uma filial só. */
    _checkBranch: function (aGroups) {
      var aB = aGroups.map(function (g) { return String(g.branch === null || g.branch === undefined ? "" : g.branch); })
        .filter(function (b, i, x) { return x.indexOf(b) === i; });
      if (aB.length > 1) { MessageBox.warning(this.text("consOneBranch")); return false; }
      return true;
    },

    // ---------- detalhe do item ----------
    onOpenGroup: function (oEvent) {
      var g = oEvent.getSource().getBindingContext("cons").getObject();
      this._detGroup = g;
      var aHist = g.price ? g.price.vendors.map(function (v) {
        return Object.assign({}, v, { best: g.price.bestCardCode === v.cardCode });
      }) : [];
      this.getModel("det").setData(Object.assign({}, g, {
        lines: g.lines.map(function (l) { return Object.assign({}, l); }),
        reasonTexts: this._reasonTexts(g), history: aHist
      }));
      var p = this._detail ? Promise.resolve(this._detail) : this.loadFragment({ name: "portal.b1.modules.compras.view.fragments.ConsolidationDetail" })
        .then(function (d) { this._detail = d; return d; }.bind(this));
      p.then(function (d) { d.open(); });
    },

    onOpenRequest: function (oEvent) {
      var l = oEvent.getSource().getBindingContext("det").getObject();
      this._detail.close();
      this.navToDoc("pr", "doc", l.prEntry);
    },

    /** Aplica a escolha das linhas de origem e marca o item para cotar/pedir. */
    onDetailApply: function () {
      var g = this._detGroup;
      var aLines = this.getModel("det").getProperty("/lines");
      g.lines.forEach(function (l, i) { l.selected = !!aLines[i].selected && !l.inRfq && !l.inOrder; });
      g.selected = g.lines.some(function (l) { return l.selected; });
      this.getModel("cons").refresh();
      this._updateSelection();
      this._detail.close();
    },

    onDetailClose: function () { this._detail.close(); },

    // ---------- cotar ----------
    onRfq: function () {
      var a = this._selected();
      if (!a.length || !this._checkBranch(a)) { return; }
      var aLines = [];
      a.forEach(function (g) {
        g.lines.filter(function (l) { return l.selected && !l.inRfq && !l.inOrder; }).forEach(function (l) {
          aLines.push({ prEntry: l.prEntry, prDocNum: l.prDocNum, prLine: l.prLine, itemCode: g.itemCode, itemName: g.itemName, uom: g.uom,
            quantity: l.quantity, requiredDate: l.requiredDate, warehouse: l.warehouse, costCenter: l.costCenter, freeText: l.freeText,
            requester: l.requester, branch: g.branch });
        });
      });
      var nReq = aLines.map(function (l) { return l.prEntry; }).filter(function (x, i, arr) { return arr.indexOf(x) === i; }).length;
      // Fornecedores sugeridos: os que já venderam esses itens (até 5)
      var oSup = {};
      a.forEach(function (g) {
        if (g.vendor) { oSup[g.vendor.cardCode] = g.vendor.cardName; }
        (g.price ? g.price.vendors : []).forEach(function (v) { oSup[v.cardCode] = v.cardName; });
      });
      this.getOwnerComponent().getModel("session").setProperty("/rfqDraft", {
        title: this.text("consRfqTitle", [a.length, nReq]).slice(0, 80),
        branch: a[0].branch, lines: aLines,
        suppliers: Object.keys(oSup).slice(0, 5).map(function (k) { return { cardCode: k, cardName: oSup[k] }; })
      });
      this.getRouter().navTo("compras.rfqNew", { "?query": { cons: "1" } });
    },

    // ---------- pedido consolidado ----------
    onOrder: function () {
      var a = this._selected();
      if (!a.length || !this._checkBranch(a)) { return; }
      // Fornecedor sugerido: o que cobre mais valor entre os itens escolhidos
      var oVal = {};
      a.forEach(function (g) {
        if (!g.vendor) { return; }
        var k = g.vendor.cardCode;
        oVal[k] = oVal[k] || { cardCode: k, cardName: g.vendor.cardName, value: 0, items: 0 };
        oVal[k].value += g.estimatedValue || 0;
        oVal[k].items += 1;
      });
      var aV = Object.keys(oVal).map(function (k) { return oVal[k]; }).sort(function (x, y) { return y.items - x.items || y.value - x.value; });
      var oBest = aV[0] || null;
      var d = new Date(); d.setDate(d.getDate() + 10);
      var aDates = [];
      a.forEach(function (g) { g.lines.forEach(function (l) { if (l.selected && l.requiredDate) { aDates.push(l.requiredDate); } }); });
      aDates.sort();
      var sToday = this.isoDate(new Date());
      var sDue = aDates.length && aDates[0] > sToday ? aDates[0] : this.isoDate(d);
      var oOrd = this.getModel("ord");
      oOrd.setData({
        cardCode: oBest ? oBest.cardCode : "", cardLabel: oBest ? oBest.cardCode + " - " + oBest.cardName : "",
        vendorHint: aV.length > 1 ? this.text("consOrderVendorMix", [aV.length]) : (oBest ? this.text("consOrderVendorHint", [oBest.cardName]) : ""),
        dueDate: sDue, minDate: new Date(), numAtCard: "", comments: "", branch: a[0].branch,
        lineMode: this._lineMode(), mode: this._lineMode() === "merged" ? "merged" : "linked",
        items: a.map(function (g) {
          var aL = g.lines.filter(function (l) { return l.selected && !l.inRfq && !l.inOrder; });
          var nQty = aL.reduce(function (s, l) { return s + l.quantity; }, 0);
          return {
            key: g.key, itemCode: g.itemCode, itemName: g.itemName, uom: g.uom, quantity: nQty, lines: aL,
            unitPrice: this._priceFor(g, oBest && oBest.cardCode), priceHint: this._priceHint(g),
            originText: this.text("consOrderOrigin", [aL.map(function (l) { return l.prDocNum; }).filter(function (x, i, arr) { return arr.indexOf(x) === i; }).join(", ")]),
            total: 0, group: g
          };
        }.bind(this))
      });
      this.onOrderRecalc();
      this._loadOrderAgreements(oBest ? oBest.cardCode : "");
      var p = this._order ? Promise.resolve(this._order) : this.loadFragment({ name: "portal.b1.modules.compras.view.fragments.ConsolidationOrder" })
        .then(function (dlg) { this._order = dlg; return dlg; }.bind(this));
      p.then(function (dlg) { dlg.open(); });
    },

    /** Preço inicial: contrato do fornecedor > último preço com o fornecedor > preço de referência. */
    _priceFor: function (g, sCard) {
      if (g.agreement && g.agreement.cardCode === sCard && g.agreement.unitPrice) { return g.agreement.unitPrice; }
      var v = g.price && sCard ? g.price.vendors.filter(function (x) { return x.cardCode === sCard; })[0] : null;
      if (v && v.lastPrice) { return v.lastPrice; }
      return g.refPrice || null;
    },

    _priceHint: function (g) {
      if (!g.price) { return ""; }
      return this.text("consOrderPriceHint", [brl(g.price.lastPrice), brl(g.price.bestPrice || g.price.lastPrice)]);
    },

    /** Modo das linhas do pedido (tenants.json > defaults.consolidation.lineMode): linked | merged | choose. */
    _lineMode: function () {
      return ((this.getModel("cons").getProperty("/options") || {}).lineMode) || "linked";
    },

    /** Contratos vigentes do fornecedor do pedido: item coberto vem marcado para consumir o contrato (preço do contrato). */
    _loadOrderAgreements: function (sCard) {
      var oOrd = this.getModel("ord");
      var aItems = oOrd.getProperty("/items") || [];
      aItems.forEach(function (it) { it.agreement = null; it.useAgreement = false; it.agreementText = ""; it.agreementWarn = ""; });
      oOrd.refresh();
      if (!sCard) { return; }
      this.api.get("/api/m/compras/agreements?active=1&cardCode=" + encodeURIComponent(sCard)).then(function (a) {
        if (oOrd.getProperty("/cardCode") !== sCard) { return; }
        aItems.forEach(function (it) {
          var hit = null;
          (a || []).forEach(function (ag) {
            (ag.lines || []).forEach(function (l) {
              if (l.itemCode === it.itemCode && l.openQty > 0 && (!hit || l.openQty > hit.openQty)) {
                hit = { no: ag.agreementNo, line: l.lineNum, price: l.unitPrice, openQty: l.openQty, covers: l.openQty >= it.quantity - 1e-9 };
              }
            });
          });
          if (!hit) { return; }
          it.agreement = hit;
          it.agreementText = this.text("consUseAgreement", [hit.no, qty(hit.openQty)]);
          it.agreementWarn = hit.covers ? "" : this.text("consAgreementShort", [hit.no, qty(hit.openQty)]);
          it.useAgreement = hit.covers;
          if (it.useAgreement && hit.price) { it.unitPrice = hit.price; }
        }.bind(this));
        this.onOrderRecalc();
      }.bind(this)).catch(function () {});
    },

    onUseAgreement: function (oEvent) {
      var it = oEvent.getSource().getBindingContext("ord").getObject();
      if (it.useAgreement && it.agreement && it.agreement.price) { it.unitPrice = it.agreement.price; }
      this.onOrderRecalc();
    },

    onVendorSuggest: function (oEvent) {
      this.suggest("/api/m/compras/vendors?q=" + encodeURIComponent(oEvent.getParameter("suggestValue")), this.getModel("md"), "/vendorSuggest");
    },

    onVendorSelected: function (oEvent) {
      var oItem = oEvent.getParameter("selectedItem");
      if (!oItem) { return; }
      var v = oItem.getBindingContext("md").getObject();
      var oOrd = this.getModel("ord");
      oOrd.setProperty("/cardCode", v.cardCode);
      oOrd.setProperty("/cardLabel", v.cardCode + " - " + v.cardName);
      oOrd.setProperty("/vendorHint", "");
      // Troca de fornecedor: reaplica o preço conhecido desse fornecedor (contrato ou último pedido)
      oOrd.getProperty("/items").forEach(function (it) { it.unitPrice = this._priceFor(it.group, v.cardCode); }.bind(this));
      this.onOrderRecalc();
      this._loadOrderAgreements(v.cardCode);
    },

    onVendorTyped: function () { this.getModel("ord").setProperty("/cardCode", ""); this._loadOrderAgreements(""); },

    onOrderRecalc: function () {
      var oOrd = this.getModel("ord");
      var f = 0;
      (oOrd.getProperty("/items") || []).forEach(function (it) {
        it.total = Math.round((Number(it.unitPrice) || 0) * it.quantity * 100) / 100;
        f += it.total;
      });
      oOrd.setProperty("/total", Math.round(f * 100) / 100);
      oOrd.refresh();
    },

    onOrderClose: function () { this._order.close(); },

    onOrderConfirm: function () {
      var d = this.getModel("ord").getData();
      if (!d.cardCode) { MessageBox.warning(this.text("orderNeedVendor")); return; }
      if (d.items.some(function (it) { return !(Number(it.unitPrice) > 0); })) { MessageBox.warning(this.text("consOrderNeedPrice")); return; }
      var oPayload = {
        cardCode: d.cardCode, dueDate: d.dueDate, numAtCard: d.numAtCard || undefined, comments: d.comments || undefined,
        mode: d.mode, lines: []
      };
      d.items.forEach(function (it) {
        it.lines.forEach(function (l) {
          oPayload.lines.push({ prEntry: l.prEntry, prLine: l.prLine, quantity: l.quantity, unitPrice: Number(it.unitPrice),
            agreementNo: it.useAgreement && it.agreement ? it.agreement.no : undefined,
            agreementLine: it.useAgreement && it.agreement ? it.agreement.line : undefined });
        });
      });
      this.busy(this.api.post("/api/m/compras/consolidation/order", oPayload)).then(function (r) {
        this._order.close();
        var sMsg = r.source === "draft" ? this.text(r.mode === "merged" ? "consOrderPendingMerged" : "consOrderPending", [r.entry])
          : this.text(r.mode === "merged" ? "consOrderDoneMerged" : "consOrderDone", [r.docNum, r.docLines, r.requests.length]);
        if (r.unlinked && r.mode === "linked") { sMsg += "\n\n" + this.text("consOrderUnlinked"); }
        if (r.closeErrors && r.closeErrors.length) { sMsg += "\n\n" + this.text("consCloseErrors") + "\n" + r.closeErrors.join("\n"); }
        MessageBox[r.closeErrors && r.closeErrors.length ? "warning" : "success"](sMsg, {
          actions: [this.text("consOpenOrder"), MessageBox.Action.CLOSE],
          emphasizedAction: this.text("consOpenOrder"),
          onClose: function (sAction) {
            if (sAction === this.text("consOpenOrder")) { this.navToDoc("po", r.source, r.entry); } else { this.onRefresh(); }
          }.bind(this)
        });
      }.bind(this)).catch(function () {});
    }
  });
});
