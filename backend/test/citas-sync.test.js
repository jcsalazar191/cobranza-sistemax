import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { extraerHorario } = await import('../src/agendaPolicy.js');

const now = new Date('2026-12-30T12:00:00-05:00');

test('interpreta sabado 2 de enero a las 10 am desde la hora del mensaje en Lima', () => {
  const fechaMensaje = new Date('2026-12-30T14:00:00-05:00');
  const cita = extraerHorario('Queda agendado el sábado 2 a las 10 am', fechaMensaje, now.getTime());
  assert.equal(new Date(cita.fechaISO).toISOString(), '2027-01-02T15:00:00.000Z');
});

test('resuelve dia y dia de semana sin mes al siguiente que coincide', () => {
  const fechaMensaje = new Date('2026-12-30T14:00:00-05:00');
  const cita = extraerHorario('Quedamos este sábado 2 a las 10 am', fechaMensaje, now.getTime());
  assert.equal(new Date(cita.fechaISO).toISOString(), '2027-01-02T15:00:00.000Z');
});

test('parser exige hora explícita y rechaza fechas pasadas; confirmación se valida aparte', () => {
  const fechaMensaje = new Date('2026-12-30T14:00:00-05:00');
  assert.equal(extraerHorario('Confirmado el sábado 2', fechaMensaje, now.getTime()).fechaISO, null);
  assert.equal(extraerHorario('Confirmado el sábado 26 de diciembre de 2026 a las 10 am', new Date('2026-12-30T14:00:00-05:00'), now.getTime()).fechaISO, null);
});

test('migracion permite lead con LID estable aunque WhatsApp no exponga telefono', () => {
  const sql = readFileSync(new URL('../migrations/010_citas_contacto_sin_telefono.sql', import.meta.url), 'utf8');
  assert.match(sql, /ALTER TABLE leads ALTER COLUMN telefono DROP NOT NULL/i);
  assert.match(sql, /CHECK \(telefono IS NOT NULL OR lid IS NOT NULL\)/i);
});
