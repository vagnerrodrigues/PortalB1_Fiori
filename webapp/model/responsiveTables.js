/**
 * Tabelas responsivas por padrão (vale para TODA sap.m.Table do portal, inclusive as criadas no controller).
 *
 * No celular, colunas com largura fixa somadas passam da tela e "espremem" as outras (texto quebrando
 * letra por letra, linhas altíssimas). Regra aplicada uma vez por tabela, antes de desenhar, só no celular:
 *   - 1ª coluna (identificação) e a última, se alinhada à direita (valor), continuam como colunas;
 *   - as demais viram linhas abaixo do registro (popin), com o título da coluna;
 *   - larguras fixas da 1ª coluna são liberadas.
 * Em qualquer tamanho (tablet com muitas colunas, nomes longos): depois de desenhar, se alguma coluna
 * ficou espremida (< 64px), as colunas secundárias vão para baixo do registro e a tabela redesenha uma vez.
 * Para uma tabela com layout próprio: class="pbNoAutoPopin".
 */
sap.ui.define(["sap/m/Table", "sap/ui/Device"], function (Table, Device) {
  "use strict";

  var installed = false;

  function isPhone() {
    return Device.system.phone || Device.media.getCurrentRange(Device.media.RANGESETS.SAP_STANDARD).name === "Phone";
  }

  function adapt(oTable) {
    if (oTable._pbResponsive || oTable.hasStyleClass("pbNoAutoPopin") || !isPhone()) { return; }
    var aCols = oTable.getColumns().filter(function (c) { return c.getVisible(); });
    if (!aCols.length) { return; }
    oTable._pbResponsive = true;
    var oLast = aCols[aCols.length - 1];
    var bKeepLast = aCols.length > 1 && ["End", "Right"].indexOf(oLast.getHAlign()) >= 0;
    aCols.forEach(function (c, i) {
      var bKeep = i === 0 || (bKeepLast && c === oLast);
      if (bKeep) {
        if (i === 0 && c.getWidth()) { c.setWidth(""); }
        return;
      }
      if (!c.getMinScreenWidth()) { c.setMinScreenWidth("Tablet"); }
      c.setDemandPopin(true);
    });
    if (oTable.getPopinLayout && oTable.getPopinLayout() === "Block") { oTable.setPopinLayout("GridSmall"); }
  }

  var MIN_COL = 64;

  function rangeAbove() {
    var r = Device.media.getCurrentRange(Device.media.RANGESETS.SAP_STANDARD).name;
    return r === "Phone" ? "Tablet" : r === "Tablet" ? "Desktop" : "LargeDesktop";
  }

  // depois de desenhar: alguma coluna espremida? recolhe as secundárias (uma vez por tabela)
  function unsqueeze(oTable) {
    if (oTable._pbUnsqueezed || oTable.hasStyleClass("pbNoAutoPopin")) { return; }
    var oDom = oTable.getDomRef();
    if (!oDom || !oDom.offsetWidth) { return; }
    var aTh = [].slice.call(oDom.querySelectorAll("th.sapMListTblCell:not(.sapMListTblCellNoData)"))
      .filter(function (th) { return th.offsetWidth > 0; });
    if (aTh.length < 3 || !aTh.some(function (th) { return th.offsetWidth < MIN_COL; })) { return; }
    oTable._pbUnsqueezed = true;
    var sMin = rangeAbove();
    var aCols = oTable.getColumns().filter(function (c) { return c.getVisible() && !c.isPopin(); });
    aCols.forEach(function (c, i) {
      if (i === 0) { if (c.getWidth()) { c.setWidth(""); } return; }
      c.setMinScreenWidth(sMin);
      c.setDemandPopin(true);
    });
  }

  return {
    install: function () {
      if (installed) { return; }
      installed = true;
      var fnBefore = Table.prototype.onBeforeRendering;
      Table.prototype.onBeforeRendering = function () {
        try { adapt(this); } catch (e) { /* nunca impedir a tabela de desenhar */ }
        if (!this._pbUfHooked) { // dados que chegam depois (growing) não redesenham a tabela: mede de novo
          this._pbUfHooked = true;
          this.attachUpdateFinished(function (oEv) { var t = oEv.getSource(); setTimeout(function () { try { unsqueeze(t); } catch (e) { /* idem */ } }, 0); });
        }
        return fnBefore ? fnBefore.apply(this, arguments) : undefined;
      };
      var fnAfter = Table.prototype.onAfterRendering;
      Table.prototype.onAfterRendering = function () {
        var r = fnAfter ? fnAfter.apply(this, arguments) : undefined;
        var that = this;
        setTimeout(function () { try { unsqueeze(that); } catch (e) { /* sem efeito colateral */ } }, 0);
        return r;
      };
    },
    _adapt: adapt
  };
});
