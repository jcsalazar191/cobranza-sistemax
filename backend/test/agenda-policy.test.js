import test from 'node:test';
import assert from 'node:assert/strict';
import { textoAgenda, esConfirmacionAgenda, esInteresAgenda, extraerHorario, parsearComandoAgenda } from '../src/agendaPolicy.js';

// Martes en Lima. Todos los relojes son explícitos: ninguna prueba depende de hoy.
const ORIGEN = '2026-12-29T09:00:00-05:00';
const AHORA = Date.parse(ORIGEN);
const DIA = 86_400_000;
const horario = (s, origen = ORIGEN, ahora = AHORA) => extraerHorario(s, origen, ahora);

test('normaliza Unicode, acentos, mayúsculas y espacios sin convertir objetos', () => {
  assert.equal(textoAgenda('  MIÉRCOLES\n  Reunio\u0301n  MAÑANA '), 'miercoles reunion manana');
  for (const s of [null, undefined, {}, [], 123, true]) assert.equal(textoAgenda(s), '');
  assert.equal(textoAgenda(textoAgenda('ÁRBOL')), 'arbol');
});

for (const s of ['Agendado para mañana', 'Queda agendada para mañana', 'Quedamos mañana miércoles a las 10 a. m.', 'Confirmado', 'Sí, confirmado', 'SÍ confirmado', 'Quedamos en una demo del sistema']) {
  test(`confirmación explícita: ${s}`, () => assert.equal(esConfirmacionAgenda(s), true));
}

for (const s of ['', null, 'Necesito una demo', 'Voy a confirmar', 'Agendar para mañana', 'No quedó confirmado', 'Nunca quedamos', 'Sin confirmar', '¿Quedamos mañana?', 'Quedamos mañana?', 'Si quedamos mañana te aviso', 'Quedamos si tengo tiempo', 'Tal vez quedamos mañana', 'Quizás confirmado mañana', 'Podríamos decir confirmado', 'Podemos dejarlo confirmado', 'Estaría confirmado', 'Sería confirmado', 'Quedamos pendiente de confirmar', 'Agendado para mañana, por confirmar', 'Confirmado pero se canceló', 'Quedamos pero hay que reprogramar', 'Confirmado, posponer la cita', 'La cita confirmada ya se realizó']) {
  test(`no confirma: ${String(s)}`, () => assert.equal(esConfirmacionAgenda(s), false));
}

for (const s of ['Quiero una demo', '¿Podemos tener una demostración del software?', 'Necesito reunión comercial', 'Agendar cita con vendedor', 'Reunión sobre el sistema para farmacia']) {
  test(`interés comercial: ${s}`, () => assert.equal(esInteresAgenda(s), true));
}
for (const s of [null, '', 'Tengo una reunión', 'Cita médica', 'Reunión familiar del cliente', 'No quiero una demo', 'Demo de videojuego', 'Quiero comprar software', 'Anular la demo']) {
  test(`sin interés comercial de agenda: ${String(s)}`, () => assert.equal(esInteresAgenda(s), false));
}

const validos = [
  ['hoy a las 10 am', '2026-12-29T10:00:00-05:00'],
  ['mañana a las 10 am', '2026-12-30T10:00:00-05:00'],
  ['Quedamos mañana miércoles a las 10 a. m.', '2026-12-30T10:00:00-05:00'],
  ['pasado mañana a las 10:30 a. m.', '2026-12-31T10:30:00-05:00'],
  ['miércoles a las 3 p. m.', '2026-12-30T15:00:00-05:00'],
  ['martes a las 13:00', '2026-12-29T13:00:00-05:00'],
  ['lunes a las 14:30', '2027-01-04T14:30:00-05:00'],
  ['30/12 a las 10 am', '2026-12-30T10:00:00-05:00'],
  ['30/12/2026 15:45', '2026-12-30T15:45:00-05:00'],
  ['2026-12-30 23:59', '2026-12-30T23:59:00-05:00'],
  ['miércoles 30 de diciembre de 2026 a las 10 AM', '2026-12-30T10:00:00-05:00'],
  ['30 de diciembre a las 10 am', '2026-12-30T10:00:00-05:00'],
  ['30 de diciembre del 2026 a las 13 horas', '2026-12-30T13:00:00-05:00'],
  ['mañana a las 10 de la mañana', '2026-12-30T10:00:00-05:00'],
  ['mañana 10 de la mañana', '2026-12-30T10:00:00-05:00'],
  ['mañana 3 de la tarde', '2026-12-30T15:00:00-05:00'],
  ['mañana 8 noche', '2026-12-30T20:00:00-05:00'],
  ['mañana a las 3 de la tarde', '2026-12-30T15:00:00-05:00'],
  ['mañana a las 8 de la noche', '2026-12-30T20:00:00-05:00'],
  ['mañana por la mañana a las 10', '2026-12-30T10:00:00-05:00'],
  ['mañana a las 3 tarde', '2026-12-30T15:00:00-05:00'],
  ['mañana tarde a las 3', '2026-12-30T15:00:00-05:00'],
  ['mañana noche a las 8', '2026-12-30T20:00:00-05:00'],
  ['mañana 00:00', '2026-12-30T00:00:00-05:00'],
  ['mañana 12 am', '2026-12-30T00:00:00-05:00'],
  ['mañana 12 pm', '2026-12-30T12:00:00-05:00'],
  ['mañana 10h', '2026-12-30T10:00:00-05:00'],
];
for (const [s, expected] of validos) {
  test(`horario exacto: ${s}`, () => {
    const r = horario(s);
    assert.equal(r.fechaISO, expected, r.motivo);
    assert.equal(typeof r.motivo, 'string');
    assert.deepEqual(horario(s), r);
  });
}

const invalidos = [
  ['', /vacío/], [null, /inválido/], ['Quedamos mañana', /hora/], ['a las 10 am', /fecha/],
  ['mañana a las 10', /ambigua/], ['mañana 10:30', /ambigua/], ['mañana a las 12', /ambigua/],
  ['mañana por la tarde', /hora/], ['mañana temprano', /expresión/], ['mañana al mediodía', /expresión/],
  ['mañana jueves a las 10 am', /contradictorio/], ['martes 30/12/2026 a las 10 am', /contradictorio/],
  ['hoy o mañana a las 10 am', /Múltiples fechas/], ['30/12 y 31/12 a las 10 am', /Múltiples fechas/],
  ['30/12/2026 y 2026-12-30 14:00', /Múltiples fechas/], ['mañana lunes o miércoles 14:00', /Múltiples días/],
  ['mañana a las 10 am o 11 am', /Múltiples horas/], ['mañana 14:00 o 15:00', /Múltiples horas/],
  ['mañana a las 10 am y a las 10 am', /Múltiples horas/], ['mañana de 14:00 a 15:00', /Múltiples horas/],
  ['mañana 14-16h', /Rango/], ['mañana entre las 10 y 11 am', /Rango/],
  ['31/02/2027 14:00', /imposible/], ['29/02/2027 14:00', /imposible/], ['00/12/2026 14:00', /imposible/],
  ['30/13/2026 14:00', /imposible/], ['2026-02-30 14:00', /imposible/], ['31 de abril de 2027 14:00', /imposible/],
  ['mañana a las 25:00', /imposible/], ['mañana 13 am', /imposible/], ['mañana 00 pm', /imposible/],
  ['mañana 14:60', /imposible/], ['mañana 10:3 am', /incompleta/], ['mañana 10:30:15', /incompleta/],
  ['mañana a las 10 y media', /expresión/], ['mañana a las 10 y 20 am', /incompleta/],
  ['mañana a las 10 pm de la mañana', /contradictoria/], ['mañana 15:00 de la noche', /contradictoria/],
  ['mañana a las 10 de la mañana o de la tarde', /Múltiples períodos/],
  ['mañana 2 de enero 14:00', /Múltiples fechas/], ['mañana 10 am 2027', /incompletos/],
  ['1/1/27 14:00', /incompletos/], ['2027-1-2 14:00', /fecha/],
  ['hoy a las 8 am', /pasaron/], ['hoy a las 9 am', /pasaron/], ['01/01 14:00', /pasaron/],
  ['30/12/2028 14:00', /366/], ['2026-12-30T10:00:00-05:00', /Zona/],
  ['mañana 14:00 UTC', /Zona/], ['mañana 14:00 hora de Madrid', /Zona/],
  ['cada miércoles 14:00', /recurrencia/], ['miércoles de la próxima semana 14:00', /expresión/],
  ['mañana a las 10 am?', /interrogativo/], ['Si quedamos mañana a las 10 am', /condicional/],
  ['Cancelado mañana a las 10 am', /cancelado/], ['No quedamos mañana a las 10 am', /negado/],
  ['mañana a las 12 de la mañana', /ambigua/], ['mañana a las 12 de la noche', /contradictoria/],
  ['mañana a las 10 amigo', /incompleta/], ['mañana 14:00hola', /incompleta/],
  ['mañana 14:00 o las tres', /Alternativas/], ['mañana 14:00 hasta la tarde', /Rango/],
  ['mañana aproximadamente 14:00', /expresión/], ['mañana 14:00 más tarde', /expresión/],
  ['mañana 14:00 y treinta', /incompleta/], ['mañana 10 de la mañana y de la tarde', /Múltiples períodos/],
  ['Confirmado mañana 14:00 siempre que termine', /condicional/], ['Confirmado mañana 14:00 salvo que llueva', /condicional/],
  ['Quedamos mañana 14:00 sujeto a disponibilidad', /condicional/], ['Quedamos mañana 14:00 por definir', /sin confirmar/],
];
for (const [s, motivo] of invalidos) {
  test(`rechazo explicable: ${String(s)}`, () => {
    const r = horario(s);
    assert.equal(r.fechaISO, null, JSON.stringify(r));
    assert.match(r.motivo, motivo);
    assert.deepEqual(Object.keys(r).sort(), ['fechaISO', 'motivo']);
  });
}

test('captura del martes: reenviar el miércoles no recalcula mañana', () => {
  const texto = 'Quedamos mañana miércoles a las 10 a. m.';
  assert.equal(horario(texto, ORIGEN, Date.parse('2026-12-30T09:30:00-05:00')).fechaISO, '2026-12-30T10:00:00-05:00');
  assert.match(horario(texto, ORIGEN, Date.parse('2026-12-31T09:30:00-05:00')).motivo, /pasaron/);
  assert.equal(horario(texto, '2026-12-30T09:00:00-05:00', AHORA).fechaISO, null);
});

test('resuelve el sábado 2 según el timestamp del mensaje para instalación confirmada', () => {
  const texto = 'Agendado para el sábado 2 la instalación del sistema 10 am';
  const origen = '2026-12-31T09:00:00-05:00';
  assert.equal(esConfirmacionAgenda(texto), true);
  assert.equal(esInteresAgenda(texto), true);
  assert.equal(horario(texto, origen, Date.parse(origen)).fechaISO, '2027-01-02T10:00:00-05:00');
});

test('origen usa Lima aun cuando UTC ya pasó al miércoles; no muta Date', () => {
  const origen = new Date('2026-12-30T02:00:00Z'); // martes 21h en Lima
  const ms = origen.getTime();
  for (const valor of [origen, ms, origen.toISOString()]) {
    assert.equal(horario('mañana miércoles 10 am', valor, ms).fechaISO, '2026-12-30T10:00:00-05:00');
  }
  assert.equal(origen.getTime(), ms);
});

test('bisiesto, fin de mes/año, setiembre y no saltar año al ver fecha pasada', () => {
  const origen = '2028-02-28T09:00:00-05:00';
  assert.equal(horario('mañana martes 10 am', origen, Date.parse(origen)).fechaISO, '2028-02-29T10:00:00-05:00');
  assert.equal(horario('29/02/2028 14:00', origen, Date.parse(origen)).fechaISO, '2028-02-29T14:00:00-05:00');
  assert.equal(horario('pasado mañana 14:00', origen, Date.parse(origen)).fechaISO, '2028-03-01T14:00:00-05:00');
  const fin = '2026-12-31T09:00:00-05:00';
  assert.equal(horario('mañana 14:00', fin, Date.parse(fin)).fechaISO, '2027-01-01T14:00:00-05:00');
  assert.equal(horario('1/1 14:00', fin, Date.parse(fin)).fechaISO, null);
  const septiembre = '2026-09-01T09:00:00-05:00';
  assert.equal(horario('2 de setiembre 14:00', septiembre, Date.parse(septiembre)).fechaISO, '2026-09-02T14:00:00-05:00');
});

test('fronteras exactas del máximo de 366 días', () => {
  const tope = new Date(AHORA + 366 * DIA);
  const fecha = tope.toISOString().slice(0, 10);
  assert.equal(horario(`${fecha} 9 am`).fechaISO, `${fecha}T09:00:00-05:00`);
  assert.match(horario(`${fecha} 9:01 am`).motivo, /366/);
  assert.equal(horario('mañana 10 am', ORIGEN, AHORA - 400 * DIA).fechaISO, null);
});

test('timestamps inválidos o sin offset no dependen del timezone del proceso', () => {
  for (const origen of [null, undefined, '', {}, true, NaN, Infinity, new Date(NaN), '2026-12-29', '2026-12-29T09:00:00', '2026-02-30T09:00:00Z', '2026-12-29T25:00:00Z', '2026-12-29T09:99:00Z', '2026-12-29T09:00:00+25:00']) {
    assert.equal(extraerHorario('mañana 10 am', origen, AHORA).fechaISO, null, String(origen));
  }
  for (const ahora of [NaN, Infinity, null, '2026-12-29', 1e20]) assert.equal(extraerHorario('mañana 10 am', ORIGEN, ahora).fechaISO, null);
});

test('comandos exactos: códigos hex mayúsculos, calendario real y 24h', () => {
  assert.deepEqual(parsearComandoAgenda('AGENDAR ABCD0123 30/12/2026 10:30'), { codigo: 'ABCD0123', accion: 'agendar', horario: '30/12/2026 a las 10:30 h' });
  assert.deepEqual(parsearComandoAgenda('DESCARTAR 0123ABCD'), { codigo: '0123ABCD', accion: 'descartar' });
  assert.equal(parsearComandoAgenda('AGENDAR AAAAAAAA 29/02/2028 00:00').horario, '29/02/2028 a las 00:00 h');
  // No usa Date.now(): la vigencia corresponde al consumidor, no a la gramática.
  assert.equal(parsearComandoAgenda('AGENDAR AAAAAAAA 01/01/2000 23:59').horario, '01/01/2000 a las 23:59 h');
});

test('contrato agenda.js: comando manual 24h se puede resolver con timestamp SQL Date', () => {
  for (const hhmm of ['00:00', '01:30', '09:00', '10:00', '10:30', '12:00', '13:00', '23:59']) {
    const comando = parsearComandoAgenda(`AGENDAR ABCD0123 30/12/2026 ${hhmm}`);
    assert.equal(comando.horario, `30/12/2026 a las ${hhmm} h`);
    assert.equal(extraerHorario(comando.horario, new Date(ORIGEN), AHORA).fechaISO, `2026-12-30T${hhmm}:00-05:00`);
  }
  assert.equal(horario('30/12/2026 a las 10:00').fechaISO, null);
  assert.equal(horario('30/12/2026 a las 10:00 h').fechaISO, '2026-12-30T10:00:00-05:00');
});

test('los 1440 minutos del día conservan exactamente la hora del comando', () => {
  for (let h = 0; h < 24; h++) {
    for (let m = 0; m < 60; m++) {
      const hhmm = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
      const orden = parsearComandoAgenda(`AGENDAR DEADBEEF 30/12/2026 ${hhmm}`);
      assert.equal(horario(orden.horario).fechaISO, `2026-12-30T${hhmm}:00-05:00`, hhmm);
    }
  }
});

test('las 12 horas naturales ambiguas requieren aclaración aun con minutos', () => {
  for (let h = 1; h <= 12; h++) {
    for (const sufijo of ['', ':00', ':30', ':59']) {
      assert.equal(horario(`mañana a las ${h}${sufijo}`).fechaISO, null);
    }
  }
});

test('cada día semanal se calcula desde el mensaje, no desde el día del reenvío', () => {
  const dias = [['martes', '2026-12-29'], ['miércoles', '2026-12-30'], ['jueves', '2026-12-31'], ['viernes', '2027-01-01'], ['sábado', '2027-01-02'], ['domingo', '2027-01-03'], ['lunes', '2027-01-04']];
  for (const [dia, fecha] of dias) assert.equal(horario(`${dia} 14:00`).fechaISO, `${fecha}T14:00:00-05:00`);
  assert.equal(horario('martes 8 am').fechaISO, null); // no saltar al martes siguiente
});

test('también rechaza confirmaciones sociales, tentativas y condicionales sin signo de pregunta', () => {
  for (const s of ['Quedamos atentos', 'Quedamos en contacto', 'Quedamos a la espera', 'Confirmado por definir', 'Confirmado tentativo', 'Confirmado en caso tenga tiempo', 'Confirmado siempre y cuando termine', 'Confirmado para confirmar', 'Quedamos salvo que llueva']) {
    assert.equal(esConfirmacionAgenda(s), false, s);
  }
  assert.equal(esConfirmacionAgenda('Si\u0301, confirmado'), true);
});

const condicionesPendientes = [
  'falta confirmar',
  'falta confirmarlo',
  'falta confirmártelo',
  'falta tu confirmación',
  'falta todavía confirmar',
  'faltan confirmaciones',
  'faltaba confirmar',
  'faltó confirmar',
  'faltará confirmar',
  'faltaría confirmar',
  'faltaría que confirmes',
  'falta que confirme',
  'falta que confirmes',
  'falta que confirmemos',
  'falta que confirmen',
  'excepto que te avise',
  'si no termino te aviso',
  'solo si termino',
  'sólo si termino',
  'siempre cuando tenga tiempo',
  'cuando confirme te aviso',
  'cuando me confirmes',
  'cuando confirmemos',
  'cuando confirmen',
  'hasta que confirme',
  'en cuanto me confirme',
];
for (const condicion of condicionesPendientes) {
  test(`no confirma ni extrae horario con condición pendiente: ${condicion}`, () => {
    for (const apertura of ['Demo confirmada', 'Demo confirmada'.toUpperCase(), 'Confirmado', 'Agendado para', 'Agendada para', 'Quedamos']) {
      const s = `${apertura} 30/12/2026 a las 10 am, ${condicion}`;
      assert.equal(esConfirmacionAgenda(s), false, s);
      const r = horario(s);
      assert.equal(r.fechaISO, null, s);
      assert.match(r.motivo, /condicional|sin confirmar/, s);
    }
  });
}

test('condiciones explícitas se rechazan también al principio, con espacios y acentos normalizados', () => {
  for (const condicion of ['FALTA\n CONFIRMAR', 'EXCEPTO\t QUE te avise', 'SI\n NO termino', 'SÓLO\t SI termino', 'SIEMPRE\n CUANDO termine', 'Falta tu confirmacio\u0301n']) {
    const s = `${condicion}: demo confirmada 30/12/2026 a las 10 am`;
    assert.equal(esConfirmacionAgenda(s), false, s);
    assert.equal(horario(s).fechaISO, null, s);
  }
});

test('una confirmación firme no se rechaza por palabras aisladas fuera de las condiciones', () => {
  for (const s of [
    'Demo confirmada 30/12/2026 a las 10 am',
    'Sí, demo confirmada 30/12/2026 a las 10 am',
    'Demo confirmada 30/12/2026 a las 10 am, te envío lo que falta',
    'Demo confirmada 30/12/2026 a las 10 am, te aviso al entrar',
    'Demo confirmada 30/12/2026 a las 10 am, voy solo',
  ]) {
    assert.equal(esConfirmacionAgenda(s), true, s);
    assert.equal(horario(s).fechaISO, '2026-12-30T10:00:00-05:00', s);
  }
});

test('CANCELAR expresa cancelación de cita y DESCARTAR solo descarta propuesta', () => {
  assert.deepEqual(parsearComandoAgenda('CANCELAR ABCD0123'), { codigo: 'ABCD0123', accion: 'cancelar' });
  assert.deepEqual(parsearComandoAgenda('CANCELAR DEADBEEF'), { codigo: 'DEADBEEF', accion: 'cancelar' });
  assert.deepEqual(parsearComandoAgenda('DESCARTAR ABCD0123'), { codigo: 'ABCD0123', accion: 'descartar' });
  const texto = 'Cancelar demo confirmada 30/12/2026 a las 10 am';
  assert.equal(parsearComandoAgenda(texto), null);
  assert.equal(esConfirmacionAgenda(texto), false);
  assert.equal(horario(texto).fechaISO, null);
});

for (const s of ['cancelar ABCD0123', 'CANCELAR abcd0123', 'CANCELAR ABCG0123', 'CANCELAR ABC0123', 'CANCELAR ABCD01234', ' CANCELAR ABCD0123', 'CANCELAR ABCD0123 ', 'CANCELAR  ABCD0123', 'CANCELAR\tABCD0123', 'CANCELAR ABCD0123\n', 'CANCELAR ABCD0123\r\n', 'CANCELAR ABCD0123 extra', 'CANCELAR ABCD0123 30/12/2026 10:00', 'CANCELAR ABCD0123\nDESCARTAR ABCD0123']) {
  test(`cancelación manual inválida: ${s}`, () => assert.equal(parsearComandoAgenda(s), null));
}

for (const s of [null, {}, '', 'agendar ABCD0123 30/12/2026 10:30', 'AGENDAR abcd0123 30/12/2026 10:30', 'AGENDAR ABCG0123 30/12/2026 10:30', 'AGENDAR ABC0123 30/12/2026 10:30', 'AGENDAR ABCD01234 30/12/2026 10:30', 'AGENDAR ABCD0123 3/12/2026 10:30', 'AGENDAR ABCD0123 30/12/26 10:30', 'AGENDAR ABCD0123 30/12/2026 1:30', 'AGENDAR ABCD0123 31/02/2027 10:30', 'AGENDAR ABCD0123 29/02/2027 10:30', 'AGENDAR ABCD0123 30/12/2026 24:00', 'AGENDAR ABCD0123 30/12/2026 10:60', 'AGENDAR ABCD0123 30/12/2026 10:30 pm', ' AGENDAR ABCD0123 30/12/2026 10:30', 'AGENDAR ABCD0123 30/12/2026 10:30\n', 'DESCARTAR ABCD0123\n', 'DESCARTAR ABCD0123 extra', 'DESCARTAR  ABCD0123', 'DESCARTAR abcd0123']) {
  test(`comando inválido: ${String(s)}`, () => assert.equal(parsearComandoAgenda(s), null));
}
