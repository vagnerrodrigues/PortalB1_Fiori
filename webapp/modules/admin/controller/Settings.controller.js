sap.ui.define([
  "portal/b1/controller/BaseController",
  "sap/ui/model/json/JSONModel",
  "sap/m/MessageBox"
], function (BaseController, JSONModel, MessageBox) {
  "use strict";

  var PRESETS = {
    o365: { host: "smtp.office365.com", port: 587, security: "starttls" },
    gmail: { host: "smtp.gmail.com", port: 465, security: "ssl" },
    other: { host: "", port: 587, security: "starttls" }
  };

  return BaseController.extend("portal.b1.modules.admin.controller.Settings", {
    onInit: function () {
      this.setModel(new JSONModel({}), "cfg");
      this.getRouter().getRoute("admin.settings").attachPatternMatched(this._load, this);
    },

    _load: function () {
      if (!this.routeOk()) { return; }
      this.busy(this.api.get("/api/m/admin/settings")).then(function (o) {
        o.password = "";
        o.testTo = "";
        this.getModel("cfg").setData(o);
      }.bind(this)).catch(function () {});
    },

    onPreset: function (sKey) {
      var oModel = this.getModel("cfg");
      var p = PRESETS[sKey];
      oModel.setProperty("/email/host", p.host);
      oModel.setProperty("/email/port", p.port);
      oModel.setProperty("/email/security", p.security);
      if (sKey === "gmail") { this.toast(this.text("admGmailHint")); }
    },

    _payload: function () {
      var d = this.getModel("cfg").getData();
      var email = Object.assign({}, d.email);
      delete email.hasPassword;
      if (d.password) { email.password = d.password; }
      return { general: d.general, email: email, notify: d.notify };
    },

    onSave: function () {
      return this.busy(this.api.put("/api/m/admin/settings", this._payload())).then(function (o) {
        o.password = "";
        o.testTo = this.getModel("cfg").getProperty("/testTo");
        this.getModel("cfg").setData(o);
        this.getOwnerComponent().setBranding(o.branding); // nome novo já no topo
        // módulos que dependem das configurações (ex.: Assistente de IA) aparecem sem novo login
        this.api.get("/api/me").then(function (oMe) { this.getOwnerComponent().setSession(oMe); }.bind(this)).catch(function () {});
        this.toast(this.text("admSaved"));
      }.bind(this)).catch(function () {});
    },

    // ---------- logo ----------
    // A imagem é tratada no navegador: corta a borda de cor uniforme (ex.: fundo branco), reduz para no máximo
    // 960 x 240 px e vira PNG. O servidor só aceita PNG (SVG poderia carregar script).
    onLogoFile: function (oEvent) {
      var oUp = oEvent.getSource();
      var sKind = oUp.data("kind");
      var oFile = (oEvent.getParameter("files") || [])[0];
      oUp.clear();
      if (!oFile) { return; }
      if (oFile.size > 10 * 1024 * 1024) { MessageBox.error(this.text("admLogoTooBig")); return; }
      this.busy(this._logoToPng(oFile).then(function (sDataUrl) {
        return this.api.put("/api/m/admin/settings/logo/" + sKind, { dataUrl: sDataUrl });
      }.bind(this))).then(function (o) {
        this.getOwnerComponent().setBranding(o.branding);
        this.toast(this.text("admLogoSaved"));
      }.bind(this)).catch(function (e) {
        if (e && e.logoRead) { MessageBox.error(this.text("admLogoInvalid")); }
      }.bind(this));
    },

    onLogoType: function () { MessageBox.error(this.text("admLogoInvalid")); },

    onLogoReset: function (sKind) {
      this.busy(this.api.del("/api/m/admin/settings/logo/" + sKind)).then(function (o) {
        this.getOwnerComponent().setBranding(o.branding);
        this.toast(this.text("admLogoRestored"));
      }.bind(this)).catch(function () {});
    },

    _logoToPng: function (oFile) {
      return new Promise(function (resolve, reject) {
        var sUrl = URL.createObjectURL(oFile);
        var oImg = new window.Image();
        oImg.onerror = function () { URL.revokeObjectURL(sUrl); reject({ logoRead: true }); };
        oImg.onload = function () {
          URL.revokeObjectURL(sUrl);
          try {
            var w = oImg.naturalWidth || 800, h = oImg.naturalHeight || 200;
            var src = document.createElement("canvas");
            src.width = w; src.height = h;
            var cx = src.getContext("2d");
            cx.drawImage(oImg, 0, 0, w, h);
            var px = cx.getImageData(0, 0, w, h).data;
            // fundo = cor do canto superior esquerdo; corta linhas/colunas só com essa cor (ou transparentes)
            var r0 = px[0], g0 = px[1], b0 = px[2], a0 = px[3];
            var isBg = function (i) {
              var a = px[i + 3];
              if (a < 16) { return true; }
              return a0 >= 16 && Math.abs(px[i] - r0) < 24 && Math.abs(px[i + 1] - g0) < 24 && Math.abs(px[i + 2] - b0) < 24 && Math.abs(a - a0) < 24;
            };
            var top = h, left = w, right = -1, bottom = -1;
            for (var y = 0; y < h; y++) {
              for (var x = 0; x < w; x++) {
                if (!isBg((y * w + x) * 4)) {
                  if (x < left) { left = x; } if (x > right) { right = x; }
                  if (y < top) { top = y; } if (y > bottom) { bottom = y; }
                }
              }
            }
            if (right < 0) { top = 0; left = 0; right = w - 1; bottom = h - 1; } // imagem toda de uma cor: mantém
            var cw = right - left + 1, ch = bottom - top + 1;
            var k = Math.min(1, 960 / cw, 240 / ch);
            var out = document.createElement("canvas");
            out.width = Math.max(1, Math.round(cw * k)); out.height = Math.max(1, Math.round(ch * k));
            var ox = out.getContext("2d");
            ox.imageSmoothingQuality = "high";
            ox.drawImage(src, left, top, cw, ch, 0, 0, out.width, out.height);
            resolve(out.toDataURL("image/png"));
          } catch (e) { reject({ logoRead: true }); }
        };
        oImg.src = sUrl;
      });
    },

    // Salva antes de testar (o teste usa a configuração gravada no servidor)
    onTestEmail: function () {
      var sTo = this.getModel("cfg").getProperty("/testTo") || this.getModel("session").getProperty("/user/email");
      this.onSave().then(function () {
        return this.busy(this.api.post("/api/m/admin/settings/test-email", { to: sTo }));
      }.bind(this)).then(function (r) {
        if (r) { MessageBox.success(this.text("admTestOk", [r.to])); }
      }.bind(this)).catch(function () {});
    }
  });
});
