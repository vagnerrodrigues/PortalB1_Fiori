sap.ui.define(["./BaseController", "sap/ui/model/json/JSONModel", "sap/m/MessageBox", "../model/BluePulse"], function (BaseController, JSONModel, MessageBox, BluePulse) {
  "use strict";
  var ICONS = { requests: "sap-icon://document-text", approvals: "sap-icon://accept", quotes: "sap-icon://simulate", deliveries: "sap-icon://shipping-status" };
  return BaseController.extend("portal.b1.controller.Login", {
    onInit: function () {
      this.setModel(new JSONModel({ tenants: [], tenantId: "", userName: "", password: "", demo: false }), "login");
      this.getRouter().getRoute("login").attachPatternMatched(this._onMatched, this);
      // Blue Pulse: começa no horário atual; dados demonstrativos (tela pública, nada vem do SAP)
      var d = new Date();
      this.setModel(new JSONModel({}), "pulse");
      this._setPulse(d.getHours() * 60 + d.getMinutes());
    },

    // ---------- Blue Pulse ----------
    _setPulse: function (iMinute) {
      var o = BluePulse.at(iMinute);
      var oModel = this.getModel("pulse");
      var fmtTrend = function (n) { return n > 0 ? "+" + n : n < 0 ? String(-n) : ""; }; // a seta já indica a direção
      var dir = function (n) { return n > 0 ? "up" : n < 0 ? "down" : "flat"; };
      var aKeys = ["requests", "approvals", "quotes", "deliveries"];
      if (!oModel.getProperty("/cards")) { // estrutura criada uma vez; depois só os valores mudam (sem recriar os cards)
        oModel.setData({ cards: aKeys.map(function (k) { return { key: k, icon: ICONS[k] }; }) });
      }
      oModel.setProperty("/minute", o.minute);
      oModel.setProperty("/time", BluePulse.label(o.minute));
      if (oModel.getProperty("/phase") !== o.phase || !oModel.getProperty("/phaseTitle")) {
        oModel.setProperty("/phase", o.phase);
        oModel.setProperty("/phaseTitle", this.text("pulsePhase_" + o.phase + "_t"));
        oModel.setProperty("/phaseMsg", this.text("pulsePhase_" + o.phase + "_m"));
      }
      aKeys.forEach(function (k, i) {
        var sBase = "/cards/" + i + "/";
        oModel.setProperty(sBase + "label", this.text("pulse_" + k));
        oModel.setProperty(sBase + "value", o[k]);
        oModel.setProperty(sBase + "trend", fmtTrend(o[k + "Trend"]));
        oModel.setProperty(sBase + "dir", dir(o[k + "Trend"]));
      }.bind(this));
    },

    // Toque: o sap.m.Slider registra touchmove no document (passivo no Chrome) e chama preventDefault,
    // o que gera aviso no console. A rolagem já é bloqueada por CSS (touch-action: none) no Blue Pulse.
    onAfterRendering: function () {
      var oSlider = this.byId("pulseSlider");
      if (oSlider && typeof oSlider._ontouchmove === "function" && !oSlider._pbTouchPatched) {
        var fnMove = oSlider._ontouchmove;
        oSlider._ontouchmove = function (oEvent) {
          if (oEvent && oEvent.type === "touchmove") { oEvent.preventDefault = function () {}; }
          return fnMove.apply(this, arguments);
        };
        oSlider._pbTouchPatched = true;
      }
    },

    _refreshPulseTexts: function () {
      this.getModel("pulse").setProperty("/phaseTitle", ""); // força recarregar os textos no idioma atual
      this._setPulse(this.getModel("pulse").getProperty("/minute"));
    },

    onPulseLive: function (oEvent) { this._setPulse(oEvent.getParameter("value")); },
    onPulseChange: function (oEvent) { this._setPulse(oEvent.getParameter("value")); },

    // seta da faixa de contexto: pula para o início da próxima fase do dia
    onPulseNext: function () {
      this._setPulse(BluePulse.nextPhaseStart(this.getModel("pulse").getProperty("/minute")));
    },

    _onMatched: function () {
      var oModel = this.getModel("login");
      oModel.setProperty("/password", "");
      this._refreshPulseTexts(); // textos no idioma atual
      this.api.get("/api/tenants").then(function (aTenants) {
        oModel.setProperty("/tenants", aTenants);
        if (!oModel.getProperty("/tenantId") && aTenants.length) { oModel.setProperty("/tenantId", aTenants[0].id); }
        oModel.setProperty("/demo", aTenants.length === 1 && aTenants[0].id === "demo");
        this.onTenantChange();
      }.bind(this));
    },

    // Cada empresa pode ter nome/marca própria: aplica já na tela de login
    onTenantChange: function () {
      var sTenant = this.getModel("login").getProperty("/tenantId");
      if (!sTenant) { return; }
      this.api.get("/api/branding?tenant=" + encodeURIComponent(sTenant)).then(function (b) {
        this.getOwnerComponent().setBranding(b);
      }.bind(this)).catch(function () {});
    },

    onLogin: function () {
      var oData = this.getModel("login").getData();
      if (!oData.tenantId || !oData.userName || !oData.password) { return; }
      this.busy(this.api.post("/api/login", {
        tenantId: oData.tenantId, userName: oData.userName, password: oData.password
      })).then(function (oRes) {
        this.getModel("login").setProperty("/password", "");
        this.getOwnerComponent().setSession(oRes);
        this.getRouter().navTo("home", {}, true);
      }.bind(this)).catch(function (oErr) {
        // busy() não mostra 401 (sessão expirada); no login, 401 é senha/licença: precisa aparecer
        if (oErr && oErr.status === 401) { MessageBox.error(oErr.message); }
      });
    }
  });
});
