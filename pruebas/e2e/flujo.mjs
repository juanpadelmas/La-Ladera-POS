// Prueba de punta a punta de un servicio (v7.6) con el simulador de eFactura, en una carpeta temporal.
// Requiere Playwright (playwright o playwright-core con un Chromium; o la variable LADERA_CHROMIUM).
//   node pruebas/e2e/flujo.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PUERTO = 8790, SIM = 8791, BASE = `http://localhost:${PUERTO}`;
const requerir = createRequire(import.meta.url);
let pw;
try { pw = requerir('playwright'); } catch { pw = requerir('playwright-core'); }
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ladera-e2e-'));
const env = { ...process.env, LADERA_HOME: home };
const hijos = [];
function correr(args) {
  const h = spawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
  hijos.push(h);
  let log = '';
  h.stdout.on('data', d => { log += d; }); h.stderr.on('data', d => { log += d; });
  h.log = () => log;
  return h;
}
const terminar = h => new Promise(ok => h.on('exit', ok));
const esperar = ms => new Promise(r => setTimeout(r, ms));
const srv = path.join(RAIZ, 'servidor', 'servidor.mjs');
let pasos = 0, navegador = null;
const paso = n => { pasos++; console.log('✓', n); };
const filas = async () => (await (await fetch(BASE + '/api/datos', { headers: { 'X-Ladera-Datos': '1' } })).json()).rows;

try {
  await terminar(correr([srv, 'ruta-config']));
  const rutaCfg = path.join(home, 'config.json');
  const cfg = JSON.parse(fs.readFileSync(rutaCfg, 'utf8'));
  Object.assign(cfg, { puerto: PUERTO, origenCaja: BASE, emisor: { rut: '76086428-5', local: 'prueba' } });
  cfg.proveedor.urlBase = `http://127.0.0.1:${SIM}`;
  fs.writeFileSync(rutaCfg, JSON.stringify(cfg, null, 2));
  fs.writeFileSync(path.join(home, 'credenciales.json'), JSON.stringify({ usuario: 'sintetico', password: 'sintetico' }));
  await terminar(correr([srv, 'activar', '--confirmar']));
  correr([path.join(RAIZ, 'servidor', 'simulador-i2d.mjs'), String(SIM)]);
  const servidor = correr([srv]);
  for (let i = 0; i < 50 && !servidor.log().includes('La Ladera POS'); i++) await esperar(100);

  navegador = await pw.chromium.launch(process.env.LADERA_CHROMIUM ? { executablePath: process.env.LADERA_CHROMIUM } : {});
  const ctx = await navegador.newContext({ viewport: { width: 1366, height: 850 } });
  await ctx.addCookies([{ name: 'ladera_caja', value: 'directa', domain: 'localhost', path: '/' }]);
  const errores = [];
  const pagina = async url => {
    const p = await ctx.newPage();
    p.on('pageerror', e => errores.push(e.message));
    p.on('dialog', d => d.accept(d.type()==='prompt'?'Error de terminal':undefined));
    await p.goto(BASE + url); await p.waitForTimeout(900);
    return p;
  };

  const caja = await pagina('/caja.html');
  await caja.fill('#turno-quien', 'Prueba'); await caja.click('button:has-text("Abrir turno")'); await caja.waitForTimeout(600);
  await caja.fill('#caja-quien', 'Prueba'); await caja.fill('#caja-fondo', '50000'); await caja.click('button:has-text("Abrir caja")'); await caja.waitForTimeout(600);
  paso('turno y caja abiertos');

  const pos = await pagina('/');
  await pos.setInputFiles('#master-input', path.join(RAIZ, 'pruebas', 'e2e', 'maestro.json')); await pos.waitForTimeout(800);
  await pos.click('text=C1'); await pos.click('text=Elegir productos →');
  await pos.click('text=＋ Pizza Margherita'); await pos.click('text=＋ Pizza Margherita'); await pos.click('text=＋ Pisco sour');
  await pos.click('button:has-text("Confirmar ·")'); await pos.waitForTimeout(900);
  const ordenes = JSON.parse((await filas()).find(r => r.key === 'laladera-pos-kds-orders-v2').raw);
  assert.deepEqual(ordenes[0].items.map(i => [i.name, i.qty]), [['Pizza Margherita', 2], ['Pisco sour', 1]]);
  paso('dos toques del mismo producto = una línea 2x');

  const kds = await pagina('/la-ladera-kds-mvp.html');
  await kds.click('button:has-text("Todo listo")'); await kds.waitForTimeout(700);
  assert.equal((await kds.innerText('#pending-count')).trim(), '0');
  paso('KDS Cocina: «Todo listo» en un toque');

  await pos.bringToFront();
  // Chromium sin pantalla no tiene visor de PDF: se simula la impresora (la impresión real se prueba en la caja).
  await pos.evaluate(() => { LaderaFiscal.impresora.imprimir = async () => ({ altoMm: 120 }); });
  await pos.click('text=C1'); await pos.waitForTimeout(500);
  await pos.click('button:has-text("Registrar cobro · Saldo")'); await pos.waitForTimeout(400);
  const tabs=pos.locator('.payment-modes [data-payment-mode]');
  assert.equal(await tabs.count(),3);
  assert.equal(new Set(await tabs.evaluateAll(xs=>xs.map(x=>getComputedStyle(x).backgroundColor))).size,3);
  assert.equal(await pos.locator('.payment-modes [aria-pressed=true]').count(),1);
  await pos.selectOption('#pay-method', 'efectivo'); await pos.waitForTimeout(200);
  assert.ok(!(await pos.isVisible('#payment-save-emitir')), 'no debe existir emisión en un paso');
  await pos.click('#payment-save');
  // La ruta desde el menú debe permitir editar sin abrir una mesa ni usar prompt del navegador.
  await pos.click('#drawer-close');
  await pos.click('#menu-btn');
  await pos.click('#fiscal-btn');
  await pos.waitForSelector('#fiscal-panel-dialog[open] [data-cobro-medio]');
  assert.equal(await pos.locator('#menu-dialog').evaluate(d=>d.open),false);
  await pos.locator('[data-cobro-medio]').selectOption('getnet');
  await pos.fill('.fiscal-editor-medio [name=responsable]','Prueba');
  await pos.fill('.fiscal-editor-medio [name=motivo]','Error de terminal');
  await pos.click('.fiscal-editor-medio button[type=submit]');
  await pos.waitForFunction(()=>document.querySelector('[data-cobro-medio]')?.dataset.medioActual==='getnet');
  paso('editar medio directamente desde Cobros y boletas en el menú');
  await pos.locator('[data-cobro-conciliado]').check();
  await pos.waitForFunction(()=>document.querySelector('[data-cobro-conciliado]')?.checked);
  await pos.click('[data-panel=cerrar]');
  await pos.click('text=C1');
  await pos.locator('[data-fiscal-action=emitir]').first().click();
  await pos.waitForSelector('#fiscal-print-dialog[open]', { timeout: 15000 });
  await pos.waitForFunction(() => /impresa en/.test(document.querySelector('#fiscal-print-dialog')?.innerText || ''), null, { timeout: 15000 });
  paso('Cobrar, corregir y emitir boleta: ' + (await pos.innerText('#fiscal-print-dialog strong')));
  await pos.waitForTimeout(7500);
  const docs = (await (await fetch(BASE + '/api/fiscal/documentos', { headers: { 'X-Ladera-Caja': '1' } })).json()).documentos;
  assert.equal(docs.length, 1);
  assert.equal(docs[0].estado, 'emitida');
  assert.equal(docs[0].impresion.estado, 'confirmada');
  paso('impresión directa: boleta marcada impresa sola');

  await pos.click('#drawer-close').catch(() => {});
  await pos.click('text=C2'); await pos.click('text=Elegir productos →'); await pos.click('text=＋ Coca-Cola 350');
  await pos.click('button:has-text("Confirmar ·")'); await pos.waitForTimeout(700);
  await pos.click('text=C2'); await pos.waitForTimeout(500);
  await pos.click('button:has-text("Registrar cobro · Saldo")'); await pos.waitForTimeout(400);
  assert.equal(await pos.inputValue('#pay-method'), 'efectivo');
  paso('el cobro siguiente parte con el último medio (efectivo)');
  await pos.click('#payment-save');
  await pos.locator('[data-fiscal-action=emitir]').first().click();
  await pos.waitForSelector('#fiscal-print-dialog[open]', { timeout: 15000 }); await pos.waitForTimeout(7500);

  await caja.reload(); await caja.waitForTimeout(900);
  const esperado = (await caja.innerText('#content')).match(/Efectivo esperado\s*\$([\d.]+)/)[1].replace(/\./g, '');
  await caja.fill('#cash-counted', esperado); await caja.click('button:has-text("Cerrar caja y guardar cuadratura")'); await caja.waitForTimeout(700);
  await caja.click('#turno-cerrar'); await caja.waitForTimeout(1500);
  assert.match(await caja.innerText('#content'), /Turno cerrado/);
  paso(`caja cuadrada ($${esperado}) y turno cerrado`);
  assert.deepEqual(errores, []);
  paso('sin errores de página');
  await navegador.close();
  console.log(`\n${pasos} pasos OK`);
} catch (err) {
  console.error('FALLÓ:', err.message.split('\n')[0]);
  if (process.env.LADERA_CAPTURA) for (const [i, p] of (navegador?.contexts()[0]?.pages() ?? []).entries()) await p.screenshot({ path: `${process.env.LADERA_CAPTURA}-${i}.png` }).catch(() => {});
  for (const h of hijos) console.error(h.log().slice(-1500));
  process.exitCode = 1;
} finally {
  await navegador?.close().catch(() => {});
  for (const h of hijos) h.kill();
  await esperar(300);
  fs.rmSync(home, { recursive: true, force: true });
}
