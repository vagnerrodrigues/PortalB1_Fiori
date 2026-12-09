'use strict';
/**
 * Módulo "Moedas": câmbio PTAX do Banco Central gravado no SAP B1 todos os dias.
 * Disponível em todas as empresas para administradores: superusuário do B1 ou tenants.json > moduleAccess.moedas.users.
 * Só grava no SAP depois de configurado (usuário + atualização automática) ou com "Atualizar agora".
 */
const express = require('express');
const engine = require('./engine');
const scheduler = require('./scheduler');

const isAdmin = (req) => !!req.session.user.superuser ||
  (((req.tenant.moduleAccess || {}).moedas || {}).users || []).includes(req.session.user.userCode);

module.exports = {
  id: 'moedas',
  title: 'Moedas',
  description: 'Câmbio PTAX do Banco Central atualizado no SAP',
  // Vem ligado em todas as empresas, visível só para administradores (superusuário do B1 ou moduleAccess.moedas.users).
  // Nada é gravado no SAP até alguém configurar o usuário e ligar a atualização automática (ou clicar em Atualizar agora).
  adminOnly: true,
  tiles: [
    { id: 'rates', title: 'Moedas', subtitle: 'Câmbio PTAX do Banco Central', icon: 'sap-icon://currency', route: 'moedas.rates' }
  ],

  createRouter({ mock, wrap, audit, tenants = [] }) {
    const r = express.Router();
    scheduler.start({ tenants, mock, isEnabled: () => true });
    const adminOnly = (req, res, next) => (isAdmin(req) ? next() : res.status(403).json({ error: 'Só administradores podem alterar ou executar a atualização de moedas' }));

    r.get('/status', wrap(async (req, res) => {
      const h = engine.history(req.tenant.id);
      res.json({ config: engine.publicConfig(req.tenant.id), lastRun: h.lastRun || null, lastSuccessDay: h.lastSuccessDay || null,
        history: (h.items || []).slice(0, 120), admin: isAdmin(req), running: engine.isRunning(req.tenant.id) });
    }));

    // Prévia: o que seria gravado agora (consulta o Banco Central; não grava no SAP)
    r.get('/preview', wrap(async (req, res) => res.json({ items: await engine.preview(req.tenant, { mock }) })));

    r.put('/config', adminOnly, wrap(async (req, res) => {
      const out = engine.save(req.tenant.id, req.body || {}, req.session.user.userCode);
      const { password, ...rest } = req.body || {};
      audit(req, 'MOEDAS_CONFIG', { ...rest, password: password ? '***' : undefined });
      res.json(out);
    }));

    r.post('/test', adminOnly, wrap(async (req, res) => {
      const { userName, password } = req.body || {};
      res.json(await engine.test(req.tenant, { mock, userName, password }));
    }));

    r.post('/run', adminOnly, wrap(async (req, res) => {
      const out = await engine.run(req.tenant, { mock, trigger: 'manual', by: req.session.user.userCode });
      audit(req, 'MOEDAS_RUN', { summary: out.summary, written: out.items.filter((i) => i.status === 'written').map((i) => `${i.currency} ${i.date} ${i.rate}`) });
      res.json(out);
    }));

    return r;
  }
};
