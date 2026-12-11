/**
 * Blue Pulse: o "pulso" da operação de compras ao longo do dia (0 a 1439 minutos).
 *
 * Na tela de login (pública) usa SOMENTE dados demonstrativos e determinísticos: o mesmo minuto
 * sempre devolve os mesmos números, sem chamada ao servidor/SAP. Para o Dashboard, depois do
 * login, basta trocar a fonte com setSource({ anchors: {...} }) usando o mesmo formato.
 */
sap.ui.define([], function () {
  "use strict";

  // Pontos de referência por hora (minuto -> valor). Entre eles a curva é interpolada (suave).
  var DEMO = {
    requests:   [[0, 0], [300, 0], [360, 2], [480, 5], [600, 12], [720, 11], [840, 15], [960, 12], [1020, 8], [1140, 4], [1260, 2], [1439, 1]],
    approvals:  [[0, 0], [360, 0], [480, 2], [600, 6], [720, 5], [840, 4], [960, 4], [1020, 3], [1140, 2], [1260, 1], [1439, 0]],
    quotes:     [[0, 1], [360, 1], [480, 3], [600, 9], [720, 10], [840, 12], [960, 9], [1020, 6], [1140, 3], [1260, 2], [1439, 1]],
    deliveries: [[0, 0], [360, 1], [480, 2], [600, 5], [720, 6], [840, 7], [960, 6], [1020, 4], [1140, 2], [1260, 1], [1439, 0]]
  };
  var KEYS = ["requests", "approvals", "quotes", "deliveries"];

  // Fases do dia (início em minutos). Os textos ficam no i18n: pulsePhase_<id>_t / pulsePhase_<id>_m.
  var PHASES = [
    { id: "night", from: 0 },
    { id: "start", from: 360 },
    { id: "accelerate", from: 540 },
    { id: "negotiate", from: 720 },
    { id: "deliver", from: 900 },
    { id: "close", from: 1080 },
    { id: "night", from: 1380 }
  ];

  var anchors = DEMO;

  function clamp(m) { m = Math.round(Number(m) || 0); return Math.max(0, Math.min(1439, m)); }

  // interpolação com suavização (smoothstep) entre dois pontos; resultado inteiro
  function valueAt(points, m) {
    for (var i = 1; i < points.length; i++) {
      if (m <= points[i][0]) {
        var a = points[i - 1], b = points[i];
        var t = b[0] === a[0] ? 0 : (m - a[0]) / (b[0] - a[0]);
        t = t * t * (3 - 2 * t);
        return Math.round(a[1] + (b[1] - a[1]) * t);
      }
    }
    return points[points.length - 1][1];
  }

  function phaseAt(m) {
    var p = PHASES[0];
    PHASES.forEach(function (x) { if (m >= x.from) { p = x; } });
    return p;
  }

  return {
    clamp: clamp,

    /** "HH:MM" para um minuto do dia. */
    label: function (m) {
      m = clamp(m);
      var h = Math.floor(m / 60), mm = m % 60;
      return (h < 10 ? "0" : "") + h + ":" + (mm < 10 ? "0" : "") + mm;
    },

    /** Indicadores e fase do minuto. trend = variação contra uma hora antes. */
    at: function (minute) {
      var m = clamp(minute);
      var out = { minute: m, phase: phaseAt(m).id };
      KEYS.forEach(function (k) {
        var v = valueAt(anchors[k], m);
        var prev = valueAt(anchors[k], Math.max(0, m - 60));
        out[k] = v;
        out[k + "Trend"] = v - prev;
      });
      return out;
    },

    /** Início da próxima fase (volta ao início do dia depois da última). */
    nextPhaseStart: function (minute) {
      var m = clamp(minute), cur = phaseAt(m).id;
      for (var i = 0; i < PHASES.length; i++) {
        if (PHASES[i].from > m && PHASES[i].id !== cur) { return PHASES[i].from; }
      }
      return PHASES[1].from;
    },

    /** Troca a fonte de dados (ex.: números reais no Dashboard). null = volta para a demonstração. */
    setSource: function (oSource) { anchors = (oSource && oSource.anchors) || DEMO; },

    /** Só para testes. */
    _demo: DEMO
  };
});
