import test from 'node:test';
import assert from 'node:assert/strict';
import { crearAutorrespondedorSeguro } from '../src/autoResponseSafety.js';

function fixture({ categoria = 'sin_clasificar', triggerCuerpo = 'Quiero precio para mi botica' } = {}) {
  const now = Date.now();
  const fecha = new Date(now - 1000);
  const sent = [];
  const saved = [];
  let memoryCalls = 0;
  const lead = {
    id: 17,
    telefono: '51900000017',
    categoria,
    habilitado: 'true',
    superado: false,
    trigger_fecha: fecha,
    trigger_recepcion: fecha,
    trigger_cuerpo: triggerCuerpo,
    bot_pausado_hasta: null,
  };
  const client = {
    async query(sql) {
      if (sql.includes('pg_try_advisory_lock')) return { rows: [{ locked: true }] };
      if (sql.startsWith('SELECT l.*')) return { rows: [{ ...lead }] };
      if (sql.startsWith('SELECT direccion, cuerpo, fecha')) {
        return { rows: [{ direccion: 'in', cuerpo: triggerCuerpo, fecha }] };
      }
      return { rows: [] };
    },
    release() {},
  };
  const responder = crearAutorrespondedorSeguro({
    pool: { connect: async () => client },
    esperar: async () => {},
    enviarTexto: async (...args) => { sent.push(args); return { key: { id: 'sent-1' } }; },
    guardarMensaje: async (message) => { saved.push(message); },
    memoriaAlDia: async () => { memoryCalls++; return { private: 'prospect-only' }; },
    sugerirRespuesta: async ({ memoria }) => {
      assert.deepEqual(memoria, categoria === 'sin_clasificar' ? null : { private: 'prospect-only' });
      return 'Sysfarma cuesta S/69 al mes.';
    },
    mensajePrimerContacto: () => 'Hola.',
    now: () => now,
    random: () => 0,
  });
  return { responder, lead, sent, saved, get memoryCalls() { return memoryCalls; }, fecha };
}

const trigger = (fecha) => ({
  leadId: 17,
  telefono: '51900000017',
  waId: 'in-1',
  fechaEvento: fecha,
  fechaRecepcion: fecha,
});

test('un chat sin clasificar puede recibir una respuesta por palabra clave sin promover su categoría', async () => {
  const f = fixture();
  await f.responder(trigger(f.fecha), false, true);
  assert.equal(f.sent.length, 1);
  assert.equal(f.saved.length, 1);
  assert.equal(f.saved[0].automatico, true);
  assert.equal(f.memoryCalls, 0);
  assert.equal(f.lead.categoria, 'sin_clasificar');
});

test('un chat sin clasificar no responde si no se habilita explícitamente ese flujo', async () => {
  const f = fixture();
  await f.responder(trigger(f.fecha));
  assert.equal(f.sent.length, 0);
  assert.equal(f.saved.length, 0);
});

test('un chat sin clasificar no responde si el texto guardado no coincide con palabras clave', async () => {
  const f = fixture({ triggerCuerpo: 'Hola, buenas tardes' });
  await f.responder(trigger(f.fecha), false, true);
  assert.equal(f.sent.length, 0);
  assert.equal(f.saved.length, 0);
});

test('un prospecto confirmado mantiene su flujo actual de respuesta por palabra clave', async () => {
  const f = fixture({ categoria: 'posible' });
  await f.responder(trigger(f.fecha));
  assert.equal(f.sent.length, 1);
  assert.equal(f.saved.length, 1);
  assert.equal(f.memoryCalls, 1);
});
