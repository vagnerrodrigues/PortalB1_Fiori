sap.ui.define([
  "portal/b1/controller/BaseController",
  "sap/ui/model/json/JSONModel",
  "sap/m/MessageBox"
], function (BaseController, JSONModel, MessageBox) {
  "use strict";

  var SUPPORTED = ["USD", "EUR", "GBP", "JPY", "CHF", "CAD", "AUD", "DKK", "NOK", "SEK"];
  var STATE = { ready: "Information", pending: "Warning", written: "Success", done: "Success", kept: "Warning", error: "Error", skip: "None", nodata: "Error" };

  return BaseController.extend("portal.b1.modules.moedas.controller.Rates", {
    onInit: function () {
      this.setModel(new JSONModel({ admin: false, running: false, config: {}, form: {}, preview: [], history: [], supported: SUPPORTED,
        statusText: "", statusType: "Information", previewBusy: false, previewEmpty: "" }), "mo");
      this.getRouter().getRoute("moedas.rates").attachPatternMatched(this._load, this);
    },

    _load: function () {
      if (!this.routeOk()) { return; }
      this.busy(this.api.get("/api/m/moedas/status")).then(this._apply.bind(this)).catch(function () {});
      this.onPreview();
    },

    _apply: function (o) {
      var m = this.getModel("mo");
      var c = o.config || {};
      m.setProperty("/admin", !!o.admin);
      m.setProperty("/running", !!o.running);
      m.setProperty("/config", c);
      m.setProperty("/form", {
        enabled: !!c.enabled, time: c.time, until: c.until, mode: c.mode, rateType: c.rateType, fillGaps: !!c.fillGaps, overwrite: !!c.overwrite,
        currencies: (c.currencies || []).map(function (x) { return { bcb: x.bcb, sap: x.sap }; }), userName: c.userName || "", password: ""
      });
      m.setProperty("/history", (o.history || []).map(this._row.bind(this)));
      var r = o.lastRun;
      var sAuto = c.enabled ? this.text("moAutoOn", [c.time]) : this.text("moAutoOff");
      if (!r) {
        m.setProperty("/statusText", sAuto + " " + this.text("moNeverRun"));
        m.setProperty("/statusType", c.enabled ? "Information" : "Warning");
      } else {
        m.setProperty("/statusText", sAuto + " " + this.text("moLastRun", [this._dt(r.at), r.summary]));
        m.setProperty("/statusType", r.error ? "Error" : (r.ok ? "Success" : "Warning"));
      }
    },

    _num: function (v) {
      return v === null || v === undefined ? "" : Number(v).toLocaleString("pt-BR", { minimumFractionDigits: 4, maximumFractionDigits: 6 });
    },
    _d: function (s) { return s ? s.slice(8, 10) + "/" + s.slice(5, 7) + "/" + s.slice(0, 4) : ""; },
    _dt: function (s) { var d = new Date(s); return isNaN(d) ? "" : d.toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }); },

    _row: function (i) {
      var o = Object.assign({}, i);
      o.dateText = this._d(i.date);
      o.rateText = this._num(i.rate);
      o.previousText = this._num(i.previous);
      o.state = STATE[i.status] || "None";
      o.statusText = this.text("moSt_" + i.status);
      o.refText = !i.ref ? "" : (i.ref === i.date ? this.text("moRefSame") : this.text("moRefOther", [this._d(i.ref)]));
      o.runText = i.runAt ? this._dt(i.runAt) + " · " + (i.trigger === "agendado" ? this.text("moByAgenda") : (i.by || "")) : "";
      return o;
    },

    onPreview: function () {
      var m = this.getModel("mo");
      m.setProperty("/previewBusy", true);
      this.api.get("/api/m/moedas/preview").then(function (o) {
        var a = (o.items || []).slice().reverse().map(this._row.bind(this));
        m.setProperty("/preview", a);
        m.setProperty("/previewEmpty", this.text("moNoPreview"));
      }.bind(this)).catch(function (e) {
        m.setProperty("/preview", []);
        m.setProperty("/previewEmpty", this.text("moBcbError", [e.message]));
      }.bind(this)).finally(function () { m.setProperty("/previewBusy", false); });
    },

    onRun: function () {
      var that = this;
      MessageBox.confirm(this.text("moRunConfirm"), {
        onClose: function (a) {
          if (a !== MessageBox.Action.OK) { return; }
          that.getModel("mo").setProperty("/running", true);
          that.busy(that.api.post("/api/m/moedas/run")).then(function (r) {
            (r.error ? MessageBox.error : MessageBox.success)(r.summary);
            that._load();
          }).catch(function () {}).finally(function () { that.getModel("mo").setProperty("/running", false); });
        }
      });
    },

    _payload: function () {
      var f = Object.assign({}, this.getModel("mo").getProperty("/form"));
      f.currencies = (f.currencies || []).map(function (c) { return { bcb: c.bcb, sap: String(c.sap || "").trim().toUpperCase() }; });
      if (!f.password) { delete f.password; }
      return f;
    },

    onSave: function () {
      this.busy(this.api.put("/api/m/moedas/config", this._payload())).then(function () {
        this.toast(this.text("moSaved"));
        this._load();
      }.bind(this)).catch(function () {});
    },

    onTest: function () {
      var f = this._payload();
      this.busy(this.api.post("/api/m/moedas/test", { userName: f.userName, password: f.password })).then(function (o) {
        var a = [];
        a.push((o.bcb && o.bcb.ok ? "✔ " : "✘ ") + this.text("moTestBcb") + (o.bcb && o.bcb.ok && o.bcb.last
          ? ": " + this._d(o.bcb.last.date) + " · " + this.text("moSell") + " " + this._num(o.bcb.last.venda)
          : (o.bcb && o.bcb.error ? ": " + o.bcb.error : "")));
        a.push((o.login && o.login.ok ? "✔ " : "✘ ") + this.text("moTestLogin") + (o.login && o.login.error ? ": " + o.login.error : ""));
        (o.currencies || []).forEach(function (c) { a.push((c.ok ? "✔ " : "✘ ") + this.text("moTestCurrency", [c.sap]) + (c.error ? ": " + c.error : "")); }, this);
        var bOk = o.bcb && o.bcb.ok && o.login && o.login.ok && (o.currencies || []).every(function (c) { return c.ok; });
        (bOk ? MessageBox.success : MessageBox.warning)(a.join("\n"));
      }.bind(this)).catch(function () {});
    },

    onAddCurrency: function () {
      var m = this.getModel("mo");
      var a = m.getProperty("/form/currencies").slice();
      a.push({ bcb: "EUR", sap: "EUR" });
      m.setProperty("/form/currencies", a);
    },

    onRemoveCurrency: function (oEvent) {
      var m = this.getModel("mo");
      var sPath = oEvent.getSource().getBindingContext("mo").getPath();
      var idx = Number(sPath.split("/").pop());
      m.setProperty("/form/currencies", m.getProperty("/form/currencies").filter(function (x, i) { return i !== idx; }));
    }
  });
});
