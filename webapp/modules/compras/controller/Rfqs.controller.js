sap.ui.define([
  "portal/b1/controller/BaseController",
  "sap/ui/model/json/JSONModel",
  "sap/ui/model/Filter",
  "sap/ui/model/FilterOperator",
  "sap/m/MessageBox"
], function (BaseController, JSONModel, Filter, FilterOperator, MessageBox) {
  "use strict";

  var DAY = 86400000;

  return BaseController.extend("portal.b1.modules.compras.controller.Rfqs", {
    onInit: function () {
      this.setModel(new JSONModel([]), "list");
      this.setModel(new JSONModel([]), "todo");
      this.setModel(new JSONModel({ tab: "todo", todoBusy: false, todoLoaded: false, selCount: 0 }), "view");
      this.getRouter().getRoute("compras.rfqs").attachPatternMatched(this.onRefresh, this);
    },

    onRefresh: function () {
      if (!this.routeOk()) { return; }
      this.busy(this.api.get("/api/m/compras/rfq")).then(function (a) {
        this.getModel("list").setData(a);
      }.bind(this)).catch(function () {});
      this._loadTodo();
    },

    /** Solicitações efetivadas no SAP com linhas em aberto que ainda não estão em cotação ativa. */
    _loadTodo: function () {
      var oView = this.getModel("view");
      oView.setProperty("/todoBusy", true);
      oView.setProperty("/selCount", 0);
      this.byId("todo").removeSelections(true);
      this.api.get("/api/m/compras/rfq/sources").then(function (a) {
        this.getModel("todo").setData(this._groupByRequest(a || []));
        oView.setProperty("/todoLoaded", true);
        this._applySearch();
      }.bind(this)).catch(function () {}).then(function () { oView.setProperty("/todoBusy", false); });
    },

    _groupByRequest: function (aLines) {
      var mReq = {}, aOut = [], today = new Date(); today.setHours(0, 0, 0, 0);
      aLines.forEach(function (l) {
        var r = mReq[l.prEntry];
        if (!r) {
          r = mReq[l.prEntry] = { prEntry: l.prEntry, prDocNum: l.prDocNum, requester: l.requester || "", docDate: l.docDate,
            branch: l.branch, requiredDate: null, lineCount: 0, inRfqLines: 0, items: [] };
          aOut.push(r);
        }
        if (l.inRfq) { r.inRfqLines++; return; }
        r.lineCount++;
        r.items.push(l.itemName || l.itemCode);
        if (l.requiredDate && (!r.requiredDate || l.requiredDate < r.requiredDate)) { r.requiredDate = l.requiredDate; }
      });
      return aOut.filter(function (r) { return r.lineCount > 0; }).map(function (r) {
        var d = r.docDate ? new Date(String(r.docDate).slice(0, 10) + "T00:00:00") : null;
        var n = d ? Math.max(0, Math.round((today - d) / DAY)) : null;
        r.age = n;
        r.ageText = n === null ? "" : n === 1 ? "1 dia" : n + " dias";
        r.ageState = n === null ? "None" : n > 15 ? "Error" : n > 7 ? "Warning" : "Success";
        r.itemsText = r.items.slice(0, 3).join(", ") + (r.items.length > 3 ? " +" + (r.items.length - 3) : "");
        return r;
      }).sort(function (a, b) { return (b.age || 0) - (a.age || 0); });
    },

    onTab: function () { this._applySearch(); },

    onSearch: function () { this._applySearch(); },

    _applySearch: function () {
      var s = this.byId("search").getValue();
      var fnNum = function (p) { return new Filter({ path: p, test: function (v) { return String(v).indexOf(s) >= 0; } }); };
      var oList = this.byId("list").getBinding("items");
      if (oList) {
        oList.filter(s ? [new Filter({ filters: [new Filter("title", FilterOperator.Contains, s), fnNum("id")], and: false })] : []);
      }
      var oTodo = this.byId("todo").getBinding("items");
      if (oTodo) {
        oTodo.filter(s ? [new Filter({ filters: [new Filter("requester", FilterOperator.Contains, s),
          new Filter("itemsText", FilterOperator.Contains, s), fnNum("prDocNum")], and: false })] : []);
      }
    },

    onTodoSelect: function () {
      this.getModel("view").setProperty("/selCount", this.byId("todo").getSelectedContexts().length);
    },

    onTodoOpen: function (oEvent) {
      this.navToDoc("pr", "doc", oEvent.getSource().getBindingContext("todo").getProperty("prEntry"));
    },

    onTodoGenerate: function () {
      var aSel = this.byId("todo").getSelectedContexts().map(function (c) { return c.getObject(); });
      if (!aSel.length) { return; }
      var aBranches = aSel.map(function (r) { return r.branch; }).filter(function (b, i, a) { return b !== null && b !== undefined && a.indexOf(b) === i; });
      if (aBranches.length > 1) { MessageBox.warning(this.text("rfqTodoBranches")); return; }
      this.getRouter().navTo("compras.rfqNew", { query: { pr: aSel.map(function (r) { return r.prEntry; }).join(",") } });
    },

    onOpen: function (oEvent) {
      this.getRouter().navTo("compras.rfq", { id: oEvent.getSource().getBindingContext("list").getProperty("id") });
    },

    onNew: function () { this.getRouter().navTo("compras.rfqNew"); }
  });
});
