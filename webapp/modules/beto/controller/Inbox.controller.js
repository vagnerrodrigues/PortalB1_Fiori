sap.ui.define([
  "portal/b1/controller/BaseController",
  "sap/ui/model/json/JSONModel",
  "sap/m/Dialog",
  "sap/m/Button",
  "sap/m/VBox",
  "sap/m/HBox",
  "sap/m/Text",
  "sap/m/Title",
  "sap/m/Label",
  "sap/m/TextArea",
  "sap/m/DatePicker",
  "sap/m/Table",
  "sap/m/Column",
  "sap/m/ColumnListItem",
  "sap/m/ObjectStatus",
  "sap/m/MessageToast",
  "sap/m/Input"
], function (BaseController, JSONModel, Dialog, Button, VBox, HBox, Text, Title, Label, TextArea, DatePicker, Table, Column, ColumnListItem,
  ObjectStatus, MessageToast, Input) {
  "use strict";

  var oB = null; // textos (i18n), definido no onInit
  var T = function (k, a) { return oB ? oB.getText(k, a) : k; };
  var LOC = { pt: "pt-BR", en: "en-US", es: "es-ES" }[window.__pbLang] || "pt-BR";
  var SEV = { alta: ["btSevHigh", "Error"], media: ["btSevMedium", "Warning"], baixa: ["btSevLow", "Information"] };
  var ST = { PENDENTE: ["btStPending", "Warning"], ACEITA: ["btStAccepted", "Success"], REJEITADA: ["btStRejected", "None"], ADIADA: ["btStSnoozed", "Information"],
    RESOLVIDA: ["btStResolved", "Success"], EXPIRADA: ["btStExpired", "None"] };
  var sevText = function (k) { return SEV[k] ? T(SEV[k][0]) : k; };
  var stText = function (k) { return ST[k] ? T(ST[k][0]) : k; };
  // Rótulos dos valores das evidências (as skills gravam em chaves técnicas)
  var LABEL = { dueDate: ["btLblDue", "date"], daysLate: ["btLblDaysLate"], total: ["btLblTotal", "money"], price: ["btLblPrice", "money"], openValue: ["btLblOpen", "money"],
    openLines: ["btLblOpenLines"], cardName: ["btLblVendor"],
    avgPrice: ["btLblAvgPrice", "money"], quantity: ["btLblQty"], openQty: ["btLblOpen"], itemName: ["btLblItem"] };
  var dt = function (s) { return s ? new Date(s).toLocaleString(LOC, { dateStyle: "short", timeStyle: "short" }) : "–"; };

  /** BETO — caixa de recomendações (etapa 1). O Beto recomenda; a pessoa decide; as telas do portal executam. */
  return BaseController.extend("portal.b1.modules.beto.controller.Inbox", {
    onInit: function () {
      oB = this.getOwnerComponent().getModel("i18n").getResourceBundle();
      this.setModel(new JSONModel({ tab: "recs", learnStatus: "PROPOSTO", learn: [], learnAll: [], learnCounts: {}, status: "PENDENTE", recs: [], runs: [], skills: [], roles: {}, health: {}, conn: { userName: "", password: "", tables: [] }, wh: [] }), "beto");
      this.getRouter().getRoute("beto.inbox").attachPatternMatched(this._onMatched, this);
    },

    _m: function () { return this.getModel("beto"); },

    _onMatched: function (oEvent) {
      var q = (oEvent.getParameter("arguments") || {})["?query"] || {};
      this._wantLearn = q.tab === "learn";
      if (this._wantLearn) { this._m().setProperty("/learnStatus", "PROPOSTO"); }
      this._load();
      this._loadLearn();
    },

    // ---------- O que o Beto aprendeu ----------
    _loadLearn: function () {
      var m = this._m();
      if (!this.routeOk()) { return Promise.resolve(); }
      // chamada silenciosa: quem não é de compras recebe 403 e a aba nem aparece
      return this.api.get("/api/m/beto/me").then(function (me) {
        if (!me.roles.buyer && !me.roles.decider) { return; }
        return this.api.get("/api/m/beto/learning").then(function (o) {
          m.setProperty("/learnCounts", o.counts);
          m.setProperty("/learnAll", o.items.map(function (k) {
            var a = [k.origin === "observado" ? T("lrSeen", [k.seen]) : T("lrTaught", [k.createdBy || "?"]), dt(k.createdAt)];
            if (k.items !== null) { a.push(T("lrItems", [k.items])); }
            if (k.reviewedBy) { a.push(T("lrReviewed", [k.reviewedBy, dt(k.reviewedAt)])); }
            if (k.status === "ATIVO") { a.push(T("lrUses", [k.uses])); }
            return Object.assign({}, k, { text: T("lr_" + k.kind, [k.term, k.name + " (" + k.code + ")"]), meta: a.join(" · "), clashText: k.clash ? T("lrClash", [k.clash]) : "" });
          }));
          this.onLearnFilter();
          m.setProperty("/roles", me.roles);
          // a aba só pode ser selecionada depois de visível (depende do perfil)
          if (this._wantLearn) { this._wantLearn = false; setTimeout(function () { m.setProperty("/tab", "learn"); }, 0); }
        }.bind(this));
      }.bind(this)).catch(function () {});
    },

    onLearnFilter: function () {
      var m = this._m(), s = m.getProperty("/learnStatus");
      m.setProperty("/learn", m.getProperty("/learnAll").filter(function (k) { return s === "FORA" ? k.status === "RECUSADO" || k.status === "REMOVIDO" : k.status === s; }));
    },

    _review: function (oEvent, sDecision, sMsg) {
      var id = oEvent.getSource().getBindingContext("beto").getProperty("id");
      this.busy(this.api.post("/api/m/beto/learning/" + id + "/review", { decision: sDecision })).then(function () { MessageToast.show(T(sMsg)); }).catch(function () {})
        .then(this._loadLearn.bind(this));
    },
    onLearnApprove: function (e) { this._review(e, "APROVAR", "lrApproved"); },
    onLearnReject: function (e) { this._review(e, "RECUSAR", "lrRejected"); },
    onLearnRemove: function (e) { this._review(e, "REMOVER", "lrRemoved"); },

    onLearnEdit: function (oEvent) {
      var k = oEvent.getSource().getBindingContext("beto").getObject();
      var oTerm = new Input({ value: k.term, maxLength: 80, width: "100%" });
      var oCode = new Input({ value: k.code, maxLength: 50, width: "100%" });
      var dlg = new Dialog({
        title: T("lrEditTitle"), contentWidth: "26rem",
        content: [new VBox({ items: [new Label({ text: T("lrTerm"), required: true, labelFor: oTerm }), oTerm,
          new Label({ text: T(k.kind === "item_alias" ? "lrItemCode" : "lrVendorCode"), required: true, labelFor: oCode }), oCode,
          new Text({ text: T("lrEditHint") }).addStyleClass("pbMuted pbSmall sapUiTinyMarginTop")] }).addStyleClass("sapUiSmallMargin")],
        beginButton: new Button({ text: T("lrSave"), type: "Emphasized", press: function () {
          this.busy(this.api.put("/api/m/beto/learning/" + k.id, { term: oTerm.getValue(), code: oCode.getValue() })).then(function () {
            dlg.close(); MessageToast.show(T("lrEdited")); this._loadLearn();
          }.bind(this)).catch(function () {});
        }.bind(this) }),
        endButton: new Button({ text: T("btCancel"), press: function () { dlg.close(); } }),
        afterClose: function () { dlg.destroy(); }
      });
      this.getView().addDependent(dlg);
      dlg.open();
    },

    _load: function (bQuiet) {
      if (!this.routeOk()) { return; }
      var m = this._m();
      var st = m.getProperty("/status");
      var fmt = this.formatter;
      var p = Promise.all([
        this.api.get("/api/m/beto/recommendations" + (st ? "?status=" + st : "")),
        this.api.get("/api/m/beto/health"),
        this.api.get("/api/m/beto/runs"),
        this.api.get("/api/m/beto/skills")
      ]);
      (bQuiet ? p : this.busy(p)).then(function (a) {
        m.setProperty("/roles", a[0].roles);
        m.setProperty("/recs", a[0].items.map(function (r) {
          var sev = SEV[r.severity] || [r.severity, "None"];
          var s = ST[r.status] || [r.status, "None"];
          return Object.assign({}, r, {
            severityText: sevText(r.severity), severityState: sev[1], statusText: stText(r.status), statusState: s[1],
            impactText: r.impactBRL ? fmt.money(r.impactBRL) : "",
            meta: T("btMetaDocs", [r.evidenceCount]) + " · " + r.skill + " · " + dt(r.createdAt) + (r.snoozeUntil ? " · " + T("btSnoozedUntil", [fmt.date(r.snoozeUntil)]) : "")
          });
        }));
        m.setProperty("/health", a[1]);
        var conn = (a[1].sap && a[1].sap.connection) || {};
        m.setProperty("/conn/userName", m.getProperty("/conn/userName") || conn.userName || "manager");
        m.setProperty("/conn/configured", !!conn.configured);
        m.setProperty("/conn/info", conn.configured ? T("btConnInfo", [conn.userName, conn.updatedBy || "?", dt(conn.updatedAt)]) : T("btConnNotSet"));
        m.setProperty("/conn/tables", ((conn.lastTest && conn.lastTest.tables) || []).map(function (x) {
          return { tables: x.tables, how: x.sql ? T("btHowSql") : x.odata ? T("btHowOData") : T("btHowNone"), state: x.sql ? "Success" : x.odata ? "Warning" : "Error" };
        }));
        m.setProperty("/conn/testText", conn.lastTest ? T(conn.lastTest.ok ? "btLastTestOk" : "btLastTestFail", [dt(conn.lastTest.at)]) + (conn.lastTest.error ? " · " + conn.lastTest.error : "") : "");
        var NAMES = { po: T("btWhPo"), vendor: T("btWhVendor"), item: T("btWhItem") };
        m.setProperty("/wh", ((a[1].sap && a[1].sap.warehouse) || []).map(function (w) {
          return { name: NAMES[w.entity] || w.entity, total: w.total, rows: w.rows, mode: w.mode === "sql" ? "SQL" : w.mode === "odata" ? "OData" : w.mode === "demo" ? T("btDemo") : "–",
            last: dt(w.lastRun), ms: w.ms, ok: w.ok, error: w.error || "", watermark: w.watermark ? fmt.date(w.watermark) : "–" };
        }));
        this._poll(a[1].running);
        m.setProperty("/lastRunText", a[1].lastRun ? dt(a[1].lastRun.endedAt || a[1].lastRun.startedAt) + " · " + a[1].lastRun.status : T("btNeverRun"));
        m.setProperty("/runs", a[2].map(function (r) {
          return Object.assign({}, r, { startedText: dt(r.startedAt), stepsText: r.steps.map(function (s) { return s.step + " (" + s.rows + ", " + s.ms + " ms" + (s.error ? ", " + s.error : "") + ")"; }).join(" · ") });
        }));
        m.setProperty("/skills", a[3].map(function (s) {
          return Object.assign({}, s, { meta: (s.financialImpact ? T("btFinImpact") + " · " : "") + T("btAudience", [s.audience]) + (s.mockOnly ? " · " + T("btDemoOnly") : "") });
        }));
      }.bind(this)).catch(function () {});
    },

    onRefresh: function () { this._load(); this._loadLearn(); },
    onStatus: function () { this._load(); },

    onRun: function () { this._start("/api/m/beto/runs"); },
    onSync: function () { this._start("/api/m/beto/sync"); },

    /** Execução/sincronização: no SAP real roda em segundo plano (202) e a tela acompanha. */
    _start: function (url) {
      this.busy(this.api.post(url, {})).then(function (r) {
        if (r.status === "EXECUTANDO") { MessageToast.show(T("btRunning")); this._load(); return; }
        MessageToast.show(r.status === "CONCLUIDO" ? T("btRunDone", [r.findings || 0, r.newRecs || 0]) : T("btRunWarn", [(r.errors || []).join("; ")]));
        this._load();
      }.bind(this)).catch(function () {});
    },

    _poll: function (running) {
      clearTimeout(this._timer);
      if (running) { this._timer = setTimeout(this._load.bind(this, true), 5000); }
    },

    onSaveConn: function () {
      var m = this._m();
      this.busy(this.api.put("/api/m/beto/connection", { userName: m.getProperty("/conn/userName"), password: m.getProperty("/conn/password") })).then(function (c) {
        m.setProperty("/conn/password", "");
        MessageToast.show(T(c.test && c.test.ok ? "btConnSaved" : "btConnSavedWarn"));
        this._load();
      }.bind(this)).catch(function () {});
    },

    onTestConn: function () {
      this.busy(this.api.post("/api/m/beto/connection/test", {})).then(function (t) {
        MessageToast.show(t.ok ? T("btConnOk") : T("btConnFail", [t.error || T("btNoTables")]));
        this._load();
      }.bind(this)).catch(function () {});
    },

    onSkillToggle: function (oEvent) {
      var o = oEvent.getSource().getBindingContext("beto").getObject();
      this.busy(this.api.put("/api/m/beto/skills/" + encodeURIComponent(o.id), { enabled: oEvent.getParameter("state"), params: {} }))
        .then(this._load.bind(this)).catch(this._load.bind(this));
    },

    onOpen: function (oEvent) {
      var id = oEvent.getSource().getBindingContext("beto").getProperty("id");
      this.busy(this.api.get("/api/m/beto/recommendations/" + id)).then(this._detail.bind(this)).catch(function () {});
    },

    _detail: function (r) {
      var fmt = this.formatter;
      var canDecide = this._m().getProperty("/roles/decider") && (r.status === "PENDENTE" || r.status === "ADIADA");
      var ev = new Table({ growing: true, growingThreshold: 20, columns: [
        new Column({ header: new Text({ text: T("btColDoc") }) }), new Column({ header: new Text({ text: T("btColPartner") }) }),
        new Column({ header: new Text({ text: T("btColDetails") }), minScreenWidth: "Tablet", demandPopin: true })
      ] });
      r.evidence.forEach(function (e) {
        var v = e.values || {};
        ev.addItem(new ColumnListItem({ cells: [
          new Text({ text: e.kind === "vendor" ? T("btLblVendor") : e.kind === "item" ? T("btEvItem", [e.itemCode])
            : T("btEvOrder", [e.docNum || e.docEntry]) + (e.lineNum != null ? " / " + T("btEvLine", [e.lineNum + 1]) : "") + (e.itemCode ? " · " + e.itemCode : "") }),
          new Text({ text: [e.cardCode, v.cardName].filter(Boolean).join(" - ") }),
          new Text({ text: Object.keys(v).filter(function (k) { return k !== "cardName" && v[k] != null && v[k] !== ""; }).map(function (k) {
            var l = LABEL[k] || [k];
            var val = l[1] === "money" ? fmt.money(v[k]) : l[1] === "date" ? fmt.date(v[k]) : v[k];
            return (LABEL[k] ? T(l[0]) : l[0]) + ": " + val;
          }).join(" · ") })
        ] }));
      });
      var hist = new VBox({ items: r.history.map(function (h) { return new Text({ text: dt(h.at) + " · " + h.action + (h.actor ? " · " + h.actor : "") }).addStyleClass("pbMuted pbSmall"); }) });
      var dlg = new Dialog({
        title: r.title, contentWidth: "52rem", resizable: true, draggable: true,
        content: [new VBox({ items: [
          new HBox({ wrap: "Wrap", items: [
            new ObjectStatus({ text: sevText(r.severity), state: (SEV[r.severity] || [0, "None"])[1], inverted: true }).addStyleClass("sapUiTinyMarginEnd"),
            new ObjectStatus({ text: stText(r.status), state: (ST[r.status] || [0, "None"])[1] }).addStyleClass("sapUiTinyMarginEnd"),
            new Text({ text: r.impactBRL ? T("btImpact", [fmt.money(r.impactBRL)]) : "" })
          ] }),
          new Text({ text: r.explanation }).addStyleClass("sapUiSmallMarginTop"),
          new Text({ text: T("btSkillMeta", [r.skill, r.finding && r.finding.skillVersion, dt(r.finding && r.finding.firstSeen), dt(r.finding && r.finding.lastSeen)]) }).addStyleClass("pbMuted pbSmall sapUiTinyMarginTop"),
          new Title({ text: T("btEvidence", [r.evidenceCount]), level: "H3" }).addStyleClass("sapUiSmallMarginTop"), ev,
          new Title({ text: T("btHistory"), level: "H3" }).addStyleClass("sapUiSmallMarginTop"), hist
        ] }).addStyleClass("sapUiSmallMargin")],
        buttons: (canDecide ? [
          new Button({ text: T("btAcceptOpen"), type: "Emphasized", press: function () { this._decide(dlg, r, "ACEITA"); }.bind(this) }),
          new Button({ text: T("btSnooze"), press: function () { this._ask(dlg, r, "ADIADA"); }.bind(this) }),
          new Button({ text: T("btReject"), type: "Reject", press: function () { this._ask(dlg, r, "REJEITADA"); }.bind(this) })
        ] : []).concat([new Button({ text: T("btClose"), press: function () { dlg.close(); } })]),
        afterClose: function () { dlg.destroy(); }
      });
      this.getView().addDependent(dlg);
      dlg.open();
    },

    _ask: function (parent, r, decision) {
      var reason = new TextArea({ width: "100%", rows: 3, maxLength: 500, placeholder: T("btReasonPh") });
      var until = new DatePicker({ width: "100%", valueFormat: "yyyy-MM-dd", minDate: new Date(Date.now() + 864e5), visible: decision === "ADIADA" });
      var ask = new Dialog({
        title: T(decision === "ADIADA" ? "btSnoozeTitle" : "btRejectTitle"), contentWidth: "26rem",
        content: [new VBox({ items: [new Label({ text: T("btReason"), required: true, labelFor: reason }), reason,
          new Label({ text: T("btSnoozeUntil"), required: true, labelFor: until, visible: decision === "ADIADA" }), until] }).addStyleClass("sapUiSmallMargin")],
        beginButton: new Button({ text: T("btConfirm"), type: "Emphasized", press: function () {
          this._decide(parent, r, decision, reason.getValue(), until.getValue(), ask);
        }.bind(this) }),
        endButton: new Button({ text: T("btCancel"), press: function () { ask.close(); } }),
        afterClose: function () { ask.destroy(); }
      });
      this.getView().addDependent(ask);
      ask.open();
    },

    _decide: function (dlg, r, decision, reason, snoozeUntil, ask) {
      this.busy(this.api.post("/api/m/beto/recommendations/" + r.id + "/decision", { decision: decision, reason: reason, snoozeUntil: snoozeUntil })).then(function (out) {
        if (ask) { ask.close(); }
        dlg.close();
        MessageToast.show(T("btDecided", [stText(out.status)]));
        // Aceitar: o Beto não executa nada; abre a tela existente para a pessoa agir
        if (out.action && out.action.route) { this.getRouter().navTo(out.action.route, out.action.params || {}); return; }
        if (out.action && out.action.label) { MessageToast.show(T("btNextStep", [out.action.label])); }
        this._load();
      }.bind(this)).catch(function () {});
    }
  });
});
