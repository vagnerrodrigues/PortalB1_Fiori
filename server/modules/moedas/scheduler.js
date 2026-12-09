'use strict';
/**
 * Agenda das moedas (no processo do portal, como a do Beto). A cada minuto, por empresa com o módulo ligado:
 * a partir do horário configurado, roda até concluir o dia; se faltar PTAX ou der erro, tenta de novo a cada 30 min.
 */
const engine = require('./engine');
const { isoDate } = require('./bcb');

const RETRY_MS = 30 * 60000;
let timer = null;

function due(cfg, h, now = new Date()) {
  if (!cfg.enabled) return false;
  const hm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  if (hm < cfg.time || hm > '23:30') return false;
  if (h.lastSuccessDay === isoDate(now)) return false;
  if (h.lastAttempt && now - new Date(h.lastAttempt) < RETRY_MS && isoDate(new Date(h.lastAttempt)) === isoDate(now)) return false;
  return true;
}

function start({ tenants, isEnabled, mock }) {
  if (timer || process.env.MOEDAS_SCHEDULER === '0') return;
  timer = setInterval(() => {
    tenants.filter(isEnabled).forEach((t) => {
      try {
        if (engine.isRunning(t.id) || !due(engine.config(t.id), engine.history(t.id))) return;
        engine.run(t, { mock, trigger: 'agendado' }).catch((e) => console.error('[moedas] agenda:', t.id, e.message));
      } catch (e) { console.error('[moedas] agenda:', t.id, e.message); }
    });
  }, 60000);
  timer.unref();
}

module.exports = { start, due };
