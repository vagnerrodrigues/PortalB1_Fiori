sap.ui.define([
  "./BaseController",
  "sap/ui/model/json/JSONModel",
  "sap/ui/Device",
  "sap/m/ActionSheet",
  "sap/m/Button",
  "sap/m/ResponsivePopover",
  "sap/m/List",
  "sap/m/StandardListItem",
  "sap/tnt/NavigationListItem",
  "sap/tnt/NavigationListGroup",
  "../model/BetoChat"
], function (BaseController, JSONModel, Device, ActionSheet, Button, ResponsivePopover, List, StandardListItem, NavigationListItem, NavigationListGroup, BetoChat) {
  "use strict";

  /**
   * Menu lateral. Cada entrada aponta para um tile liberado ao usuário (modulo.tile) ou para o
   * primeiro tile de um módulo; entradas sem acesso não aparecem. "Compras" agrupa os tiles de
   * compras que não têm entrada própria (nova solicitação, aprovações, ofertas, contratos).
   */
  var NAV = [
    { key: "home", textKey: "navHome", icon: "sap-icon://home", route: "home" },
    { key: "compras", textKey: "navCompras", icon: "sap-icon://cart", group: "compras", own: ["mine", "rfq", "orders", "receipts", "kpi"], section: "proc" },
    { key: "solicitacoes", textKey: "navRequests", icon: "sap-icon://my-sales-order", tile: "compras.mine", section: "proc" },
    { key: "cotacoes", textKey: "navRfqs", icon: "sap-icon://compare", tile: "compras.rfq", section: "proc" },
    { key: "pedidos", textKey: "navOrders", icon: "sap-icon://sales-order", tile: "compras.orders", section: "proc" },
    { key: "recebimentos", textKey: "navReceipts", icon: "sap-icon://receipt", tile: "compras.receipts", section: "proc" },
    { key: "fornecedores", textKey: "navPartners", icon: "sap-icon://supplier", module: "parceiros", section: "proc" },
    { key: "indicadores", textKey: "navKpis", icon: "sap-icon://kpi-corporate-performance", tile: "compras.kpi", section: "intel" },
    { key: "beto", textKey: "navBeto", icon: "sap-icon://lightbulb", module: "beto", section: "intel" },
    { key: "relatorios", textKey: "navReports", icon: "sap-icon://business-objects-experience", module: "relatorios", section: "intel" },
    { key: "despesas", textKey: "navExpenses", icon: "sap-icon://travel-expense", module: "despesas", section: "fin" },
    { key: "moedas", textKey: "navCurrencies", icon: "sap-icon://currency", module: "moedas", section: "fin" },
    { key: "ia", textKey: "navAi", icon: "sap-icon://ai", module: "ia", section: "sys" },
    { key: "config", textKey: "navSettings", icon: "sap-icon://action-settings", module: "admin", section: "sys" }
  ];
  // Grupos do menu (na ordem); itens sem "section" ficam no topo, sem título
  var SECTIONS = [
    { id: "proc", textKey: "navGroupProcurement" },
    { id: "intel", textKey: "navGroupInsights" },
    { id: "fin", textKey: "navGroupFinance" },
    { id: "sys", textKey: "navGroupSystem" }
  ];

  // Rota -> entrada do menu (telas de detalhe ficam com a entrada da lista de origem)
  var ROUTE_KEY = {
    "home": "home",
    "compras.mine": "solicitacoes",
    "compras.rfqs": "cotacoes", "compras.rfqNew": "cotacoes", "compras.rfq": "cotacoes",
    "compras.orders": "pedidos", "compras.orderNew": "pedidos",
    "compras.kpis": "indicadores", "compras.receipts": "recebimentos", "compras.receive": "recebimentos",
    "compras.new": "compras.new", "compras.approvals": "compras.approvals", "compras.offers": "compras.offers",
    "compras.contracts": "compras.contracts", "compras.contractNew": "compras.contracts", "compras.contract": "compras.contracts"
  };
  // Rótulos curtos dos subitens de "Compras" (cabem no menu sem cortar)
  var SHORT = { "new": "navSubNew", offers: "navSubOffers", contracts: "navSubContracts", approvals: "navSubApprovals" };
  var MODULE_KEY = { beto: "beto", parceiros: "fornecedores", relatorios: "relatorios", despesas: "despesas", ia: "ia", moedas: "moedas", admin: "config" };

  /**
   * Breadcrumbs de cada tela: rotas "mãe" entre o Início e a tela atual (o título da página é o último nível).
   * Texto do link = crumb_<rota>; descrição da página (abaixo do título) = sub_<rota>. Tudo no i18n.
   */
  var CRUMBS = {
    "compras.new": ["compras.mine"], "compras.rfqNew": ["compras.rfqs"], "compras.rfq": ["compras.rfqs"],
    "compras.orderNew": ["compras.orders"], "compras.contractNew": ["compras.contracts"], "compras.contract": ["compras.contracts"],
    "compras.receive": ["compras.receipts"], "despesas.new": ["despesas.mine"], "despesas.detail": ["despesas.mine"],
    "parceiros.new": ["parceiros.list"], "parceiros.detail": ["parceiros.list"], "relatorios.run": ["relatorios.list"]
  };
  var DETAIL_PARENT = { solicitacao: "compras.mine", oferta: "compras.offers", pedido: "compras.orders", recebimento: "compras.receipts" };

  return BaseController.extend("portal.b1.controller.App", {
    onInit: function () {
      this.getView().addStyleClass(this.getOwnerComponent().getContentDensityClass());
      this.setModel(new JSONModel({ navExpanded: true, overlay: false, selectedKey: "home", nav: [], chatAvailable: false, chatOpen: false, chatNews: 0, isAdmin: false }), "shell");
      // Cabeçalho padrão das páginas (DynamicPage): breadcrumbs + descrição, pela rota atual
      this.setModel(new JSONModel({ crumbs: [], sub: "" }), "nav");
      this._chat = new BetoChat(this);
      document.addEventListener("keydown", function (e) {
        if (e.key === "Escape" && this.byId("shell") && this.byId("shell").hasStyleClass("pbChatOpen")) { this._setChat(false); }
      }.bind(this));
      this.byId("chatBody").attachAfterRendering(function () { this._chat.paint(); }, this);
      // Saiu da sessão: a conversa não fica para o próximo usuário
      this.getModel("session").bindProperty("/loggedIn").attachChange(function () {
        if (!this.getModel("session").getProperty("/loggedIn")) { this._setChat(false); this._chat.reset(); }
      }, this);
      this._routes = {};
      // setData() da sessão (login/troca de usuário) não dispara propertyChange: escuta pela binding
      this._modulesBinding = this.getModel("session").bindProperty("/modules");
      this._modulesBinding.attachChange(this._buildNav, this);
      this.getRouter().attachRouteMatched(this._onRoute, this);
      Device.media.attachHandler(this._onMedia, this, Device.media.RANGESETS.SAP_STANDARD);
      this._onMedia(Device.media.getCurrentRange(Device.media.RANGESETS.SAP_STANDARD));
      this._buildNav();
    },

    _buildNav: function () {
      var oSession = this.getModel("session");
      var aModules = oSession.getProperty("/modules") || [];
      var tiles = {};
      var that = this;
      aModules.forEach(function (m) { (m.tiles || []).forEach(function (t) { tiles[m.id + "." + t.id] = t; }); });
      this._routes = {};
      var aNav = [];
      NAV.forEach(function (n) {
        var route = n.route;
        var children;
        if (n.tile) { route = tiles[n.tile] && tiles[n.tile].route; }
        if (n.module) {
          var mod = aModules.filter(function (m) { return m.id === n.module; })[0];
          route = mod && mod.tiles && mod.tiles[0] && mod.tiles[0].route;
        }
        if (n.group) {
          var g = aModules.filter(function (m) { return m.id === n.group; })[0];
          children = ((g && g.tiles) || []).filter(function (t) { return n.own.indexOf(t.id) < 0; }).map(function (t) {
            that._routes[t.route] = t.route;
            return { key: t.route, text: SHORT[t.id] ? that.text(SHORT[t.id]) : t.title };
          });
          if (!children.length) { return; }
        }
        if (!route && !children) { return; }
        if (route) { that._routes[n.key] = route; }
        aNav.push({ key: n.key, text: that.text(n.textKey), icon: n.icon, section: n.section || "", children: children || [] });
      });
      this.getModel("shell").setProperty("/nav", aNav);
      this.getModel("shell").setProperty("/chatAvailable", aModules.some(function (m) { return m.id === "beto"; }));
      if (this.getModel("shell").getProperty("/chatAvailable")) { this._chat.watch(); }
      this.getModel("shell").setProperty("/isAdmin", aModules.some(function (m) { return m.id === "admin"; }));
      this._renderNav(aNav);
    },

    /**
     * Monta o menu em grupos (Suprimentos, Inteligência, Financeiro, Sistema). Montado em código, e não por
     * binding, porque a lista mistura grupos e itens soltos. Tooltip = nome do item (aparece com o menu recolhido).
     */
    _renderNav: function (aNav) {
      var oList = this.byId("navList");
      var that = this;
      oList.destroyItems();
      var item = function (n) {
        return new NavigationListItem({
          key: n.key, text: n.text, icon: n.icon, tooltip: n.text, expanded: false,
          items: n.children.map(function (c) { return new NavigationListItem({ key: c.key, text: c.text, tooltip: c.text }); })
        });
      };
      aNav.filter(function (n) { return !n.section; }).forEach(function (n) { oList.addItem(item(n)); });
      SECTIONS.forEach(function (sec) {
        var a = aNav.filter(function (n) { return n.section === sec.id; });
        if (!a.length) { return; }
        oList.addItem(new NavigationListGroup({ text: that.text(sec.textKey), expanded: true, items: a.map(item) }));
      });
      oList.setSelectedKey(this.getModel("shell").getProperty("/selectedKey"));
    },

    /** Todos os itens do menu (dentro e fora dos grupos), sem os subitens. */
    _navItems: function () {
      var a = [];
      this.byId("navList").getItems().forEach(function (it) {
        if (it.isA("sap.tnt.NavigationListGroup")) { a = a.concat(it.getItems()); } else { a.push(it); }
      });
      return a;
    },

    // ---------- Chat do Beto ----------
    _setChat: function (bOpen) {
      this.byId("shell").toggleStyleClass("pbChatOpen", bOpen);
      this.getModel("shell").setProperty("/chatOpen", !!bOpen);
      if (bOpen) {
        if (this._range === "Phone") { this._setOpen(false); }
        if (this._chat.started) { this._chat.resume(); } else { this._chat.start(); }
        this._chat._nudge(null);
        setTimeout(function () { var o = this.byId("chatInput"); if (o) { o.focus(); } }.bind(this), 250);
      }
    },

    onChatToggle: function () { this._setChat(!this.byId("shell").hasStyleClass("pbChatOpen")); },

    onChatWide: function () { this.byId("shell").toggleStyleClass("pbChatWide"); },

    closeChatIfOverlay: function () { if (this._range === "Phone") { this._setChat(false); } },

    onChatSend: function () {
      var o = this.byId("chatInput");
      var s = o.getValue();
      if (!String(s).trim()) { return; }
      o.setValue("");
      this._chat.ask(s);
      setTimeout(function () { o.focus(); }, 50);
    },

    _onRoute: function (oEvent) {
      var sName = oEvent.getParameter("name");
      var bLogin = sName === "login";
      this.byId("shell").toggleStyleClass("pbNoShell", bLogin);
      if (bLogin) { return; }
      this._setCrumbs(sName, oEvent.getParameter("arguments") || {});
      var sKey = ROUTE_KEY[sName] || MODULE_KEY[sName.split(".")[0]];
      if (sKey) { this.getModel("shell").setProperty("/selectedKey", sKey); }
      // Tela de um subitem (ex.: Contratos): abre o grupo "Compras" para o item selecionado aparecer
      if (sKey && sKey.indexOf("compras.") === 0) {
        this._navItems().forEach(function (it) { if (it.getKey() === "compras") { it.setExpanded(true); } });
      }
    },

    _setCrumbs: function (sName, oArgs) {
      var oBundle = this.getOwnerComponent().getModel("i18n").getResourceBundle();
      var t = function (k) { return oBundle.hasText(k) ? oBundle.getText(k) : ""; };
      var aParents = sName === "compras.detail" ? [DETAIL_PARENT[oArgs.kind] || "compras.mine"] : (CRUMBS[sName] || []);
      var aCrumbs = sName === "home" ? [] : [{ text: t("crumb_home"), route: "home" }].concat(aParents.map(function (r) {
        return { text: t("crumb_" + r.replace(".", "_")), route: r };
      }));
      this.getModel("nav").setData({ crumbs: aCrumbs, sub: t("sub_" + sName.replace(".", "_")) });
    },

    onNavSelect: function (oEvent) {
      var sKey = oEvent.getParameter("item").getKey();
      var sRoute = this._routes[sKey];
      if (!sRoute) { return; } // grupo "Compras": só expande
      this.getRouter().navTo(sRoute);
      if (this._range === "Phone") { this._setOpen(false); }
    },

    /** Desktop: menu aberto; tablet: só ícones; celular: menu escondido, abre por cima do conteúdo. */
    _onMedia: function (p) {
      this._range = p.name;
      var oShell = this.byId("shell");
      oShell.toggleStyleClass("pbModePhone", p.name === "Phone");
      oShell.toggleStyleClass("pbModeTablet", p.name === "Tablet");
      this.getModel("shell").setProperty("/navExpanded", p.name !== "Tablet");
      this.getModel("shell").setProperty("/phone", p.name === "Phone");
      this._setOpen(false);
    },

    _setOpen: function (bOpen) {
      this.byId("shell").toggleStyleClass("pbAsideOpen", bOpen);
      this.getModel("shell").setProperty("/overlay", bOpen && this._range === "Phone");
    },

    onToggleSide: function () {
      var oShell = this.getModel("shell");
      if (this._range === "Phone") {
        this._setOpen(!this.byId("shell").hasStyleClass("pbAsideOpen"));
        return;
      }
      oShell.setProperty("/navExpanded", !oShell.getProperty("/navExpanded"));
    },

    onHelp: function () {
      window.open(this.getModel("brand").getProperty("/supportUrl"), "_blank", "noopener");
    },

    initials: function (s) {
      var p = String(s || "").trim().split(/\s+/).filter(Boolean);
      return ((p[0] || "?")[0] + (p.length > 1 ? p[p.length - 1][0] : "")).toUpperCase();
    },

    onHome: function () { this.getRouter().navTo("home"); },

    onSettings: function () { this.getRouter().navTo("admin.settings"); },

    onUserMenu: function (oEvent) {
      var oSrc = oEvent.getSource();
      if (!this._userMenu) {
        this._userMenu = new ActionSheet({ placement: "Bottom", buttons: [
          new Button({ text: this.text("navSettings"), icon: "sap-icon://action-settings",
            visible: { path: "session>/modules", formatter: function (a) { return (a || []).some(function (m) { return m.id === "admin"; }); } },
            press: function () { this.getRouter().navTo("admin.settings"); }.bind(this) }),
          new Button({ text: this.text("logout"), icon: "sap-icon://log", press: this.onLogout.bind(this) })
        ] });
        this.getView().addDependent(this._userMenu);
      }
      this._userMenu.openBy(oSrc);
    },

    /** Sino: mesmos alertas do quadro "Alertas e pendências" da tela inicial (modelo "alerts"). */
    onBell: function (oEvent) {
      if (!this._bell) {
        var oList = new List({ noDataText: this.text("alertsNone"), items: { path: "alerts>/items", template: new StandardListItem({
          title: "{alerts>text}", icon: "{alerts>icon}", highlight: "{alerts>state}", type: "Active", wrapping: true,
          press: function (e) {
            this.getRouter().navTo(e.getSource().getBindingContext("alerts").getProperty("route"));
            this._bell.close();
          }.bind(this)
        }) } });
        this._bell = new ResponsivePopover({ title: this.text("alertsTitle"), placement: "Bottom", contentWidth: "24rem", content: [oList] });
        this.getView().addDependent(this._bell);
      }
      this._bell.openBy(oEvent.getSource());
    }
  });
});
