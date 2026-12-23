sap.ui.define([], function () {
  "use strict";

  /**
   * Beto Intelligence — análises da tela inicial.
   *
   * O que é: regras determinísticas sobre os números REAIS do painel (/api/m/compras/dashboard) e das
   * recomendações do Beto (/api/m/beto/recommendations). Cada conclusão mostra a regra usada e leva à tela
   * com os dados que a justificam.
   *
   * O que NÃO é: inteligência artificial generativa. Não há modelo de linguagem aqui e nada é inventado:
   * sem dado, a análise não aparece. As análises que ainda dependem de implementação (skills S7/S8 e a camada
   * de linguagem, etapa 4 do Beto) aparecem marcadas como "Em preparação".
   *
   * Ponto de integração da camada de linguagem: narrative(). Quando a etapa 4 existir, ela recebe os mesmos
   * achados (com números) e devolve só o texto; o guard do servidor confere que todo número citado existe.
   */

  // Limiares explícitos (mostrados ao usuário no texto de cada análise)
  var RULES = {
    top1High: 30,       // maior fornecedor com 30%+ do valor = dependência
    top3High: 60,       // 3 maiores com 60%+ = concentração
    outlierFactor: 1.8, // mês com valor >= 1,8x a mediana mensal = fora do padrão
    minMonths: 4        // só procura mês fora do padrão com 4+ meses com compra
  };

  function median(a) {
    var s = a.slice().sort(function (x, y) { return x - y; });
    var m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }

  /**
   * @param {object} c contexto
   *   c.dash, c.prev  respostas do painel (período atual e mesmo período do ano anterior; prev pode faltar)
   *   c.recs          recomendações pendentes do Beto ou null (sem módulo/sem acesso)
   *   c.monthLabel(i) rótulo do i-ésimo mês do período
   *   c.t(key, args)  texto i18n · c.money(v) · c.compact(v) · c.pct(v) · c.int(v)
   *   c.routes        { kpis, orders, contracts, rfqs, beto }: rotas liberadas ao usuário (ou vazio)
   * @returns {Array} análises { id, category, icon, tone, title, text, rule, route, link, planned }
   */
  function build(c) {
    var out = [];
    var d = c.dash;
    var o = d && d.orders;
    var r = c.routes || {};

    // 1. Resumo do desempenho das compras
    if (o && o.count) {
      var po = c.prev && c.prev.orders;
      var txt = [];
      if (po && po.total) {
        var pct = ((o.total - po.total) / po.total) * 100;
        txt.push(c.t(pct >= 0 ? "biSumUp" : "biSumDown", [c.pct(Math.abs(pct)), c.compact(po.total)]));
      }
      var monthly = o.monthly || [];
      var iMax = monthly.indexOf(Math.max.apply(null, monthly));
      if (iMax >= 0 && monthly[iMax] > 0) { txt.push(c.t("biSumPeak", [c.monthLabel(iMax), c.compact(monthly[iMax])])); }
      var nonzero = monthly.filter(function (v) { return v > 0; });
      var tone = "info";
      var rule = "";
      if (nonzero.length >= RULES.minMonths) {
        var med = median(nonzero);
        var outl = [];
        monthly.forEach(function (v, i) { if (med > 0 && v >= med * RULES.outlierFactor) { outl.push({ i: i, f: v / med }); } });
        if (outl.length) {
          tone = "warning";
          txt.push(c.t("biSumOutlier", [outl.map(function (x) { return c.monthLabel(x.i); }).join(", "), c.dec(outl[0].f, 1)]));
        }
        rule = c.t("biRuleOutlier", [c.dec(RULES.outlierFactor, 1)]);
      }
      out.push({ id: "summary", category: c.t("biCatSummary"), icon: "sap-icon://business-objects-experience", tone: tone,
        title: c.t("biSumTitle", [c.compact(o.total), c.int(o.count)]), text: txt.join(" "), rule: rule,
        route: r.kpis || r.orders || "", link: c.t(r.kpis ? "biSeeKpis" : "biSeeOrders") });
    }

    // 2. Inteligência de fornecedores: concentração e dependência
    if (o && o.topVendors && o.topVendors.length) {
      var top = o.topVendors[0];
      var k = o.concentration || { top1: top.share, top3: top.share };
      var high = k.top1 >= RULES.top1High || k.top3 >= RULES.top3High;
      out.push({ id: "vendors", category: c.t("biCatVendors"), icon: "sap-icon://supplier", tone: high ? "warning" : "positive",
        title: c.t(high ? "biVenHighTitle" : "biVenOkTitle"),
        text: c.t(high ? "biVenHigh" : "biVenOk", [top.cardName || top.cardCode, c.pct(k.top1), c.pct(k.top3), c.int(o.vendorCount || o.topVendors.length)]),
        rule: c.t("biRuleConc", [RULES.top1High, RULES.top3High]), route: r.orders || "", link: c.t("biSeeOrders") });
    }

    // 3. Inteligência de contratos
    var a = d && d.agreements;
    if (a && a.active) {
      var attn = a.expiring > 0 || a.overConsumed > 0;
      out.push({ id: "contracts", category: c.t("biCatContracts"), icon: "sap-icon://customer-and-contacts", tone: attn ? "warning" : "positive",
        title: attn ? c.t("biConAttnTitle", [c.int(a.expiring + a.overConsumed)]) : c.t("biConOkTitle"),
        text: attn ? c.t("biConAttn", [c.int(a.expiring), c.int(a.overConsumed)]) : c.t("biConOk", [c.int(a.active), c.pct(a.consumption || 0)]),
        rule: c.t("biRuleCon"), route: r.contracts || "", link: c.t("biSeeContracts") });
    }

    // 4. Oportunidades de economia (cotações online: comparação de valores)
    var q = d && d.rfq;
    if (q) {
      var has = q.savingPct !== null && q.savingPct !== undefined;
      out.push({ id: "saving", category: c.t("biCatSaving"), icon: "sap-icon://lead", tone: has ? (q.saving >= 0 ? "positive" : "warning") : "neutral",
        title: has ? c.t("biSavTitle", [c.compact(Math.abs(q.saving))]) : c.t("biSavNoneTitle"),
        text: has ? c.t(q.saving >= 0 ? "biSav" : "biSavAbove", [c.pct(Math.abs(q.savingPct)), c.int(q.awarded)]) : c.t("biSavNone", [c.int(q.count)]),
        rule: c.t("biRuleSav"), route: r.rfqs || "", link: c.t("biSeeRfqs") });
    }

    // 5. Categorias e consolidação: dependem das skills S7/S8 (ainda não implementadas) — explícito, sem simular
    out.push({ id: "categories", category: c.t("biCatOpp"), icon: "sap-icon://group-2", tone: "planned", planned: true,
      title: c.t("biOppTitle"), text: c.t("biOppText"), rule: "", route: "", link: "" });

    return out;
  }

  /** Recomendações pendentes do Beto, priorizadas por impacto financeiro (maior primeiro). */
  function topRecommendations(aRecs, n) {
    return (aRecs || []).filter(function (x) { return x.status === "PENDENTE"; })
      .sort(function (x, y) { return (Number(y.impactBRL) || 0) - (Number(x.impactBRL) || 0); })
      .slice(0, n || 3);
  }

  /**
   * Ponto de integração da camada de linguagem (etapa 4 do Beto: /api/m/beto/ask com guard de números).
   * Enquanto ela não existe, devolve null e a tela mostra só as análises determinísticas.
   */
  function narrative() { return null; }

  return { RULES: RULES, build: build, topRecommendations: topRecommendations, narrative: narrative, _median: median };
});
