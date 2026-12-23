'use strict';
/** Logo enviada pela tela Configurações: grava, aparece na marca da empresa, recusa o que não é PNG, volta ao padrão. */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.SETTINGS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-logo-'));
const branding = require('../core/branding');

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const t = { id: 'empresa-a' };
let n = 0;
const ok = (m) => { n++; console.log('  ✔ ' + m); };

const before = branding.forTenant(t);
assert.strictEqual(before.customLogo.light, false);
assert.ok(/^brand\//.test(before.logo));
ok('sem logo enviada: usa a do produto');

branding.saveLogo(t.id, 'light', PNG);
const after = branding.forTenant(t);
assert.ok(after.logo.startsWith('api/branding/logo/empresa-a/light?v='));
assert.strictEqual(after.logoOnDark, after.logo, 'menu lateral também usa a logo enviada');
assert.strictEqual(after.customLogo.light, true);
assert.ok(fs.existsSync(branding.logoPath(t.id, 'light')));
ok('logo enviada vira a logo do login e do menu');

assert.strictEqual(branding.forTenant({ id: 'empresa-b' }).customLogo.light, false);
ok('logo de uma empresa não vaza para outra');

assert.throws(() => branding.saveLogo(t.id, 'light', 'data:image/svg+xml;base64,PHN2Zy8+'), /PNG/);
assert.throws(() => branding.saveLogo(t.id, 'light', 'data:image/png;base64,' + Buffer.from('nao e png').toString('base64')), /PNG válido/);
assert.throws(() => branding.saveLogo(t.id, '../x', PNG), /inválido/);
assert.throws(() => branding.saveLogo('../../etc', 'light', 'x'), /PNG/);
assert.ok(!branding.logoPath('../../etc', 'light').includes('..'));
ok('recusa SVG, arquivo falso, tipo inválido e caminho com ..');

branding.removeLogo(t.id, 'light');
branding.removeLogo(t.id, 'light'); // idempotente
assert.strictEqual(branding.forTenant(t).customLogo.light, false);
ok('voltar ao padrão remove a logo');

console.log(`\nLogo: OK (${n} verificações)`);

// nome da empresa (marca) definido em Configurações
const settings = require('../core/settings');
settings.save('empresa-c', { general: { companyName: '  Blue Ocean  ' } });
assert.strictEqual(branding.forTenant({ id: 'empresa-c' }).company, 'Blue Ocean');
assert.strictEqual(branding.forTenant({ id: 'empresa-a' }).company, branding.loadGlobal().company);
assert.throws(() => settings.save('empresa-c', { general: { companyName: 'x'.repeat(61) } }), /60/);
console.log('  ✔ nome da empresa da tela Configurações substitui o padrão');
