import { Router } from 'express';
import { query, pool } from '../db.js';
import {
  enriquecerCliente, aISODia1, sumarMeses, coberturaBaseDesdeInicioCiclo, recalcularCoberturaPagos, diffMeses,
} from '../logic.js';
import { tarifasDe, tarifasMap } from '../tarifas.js';
import {
  reqStr, optStr, reqWhatsapp, reqNum, reqInt, reqFecha, reqBool, reqEnum, optEnum, ValidationError,
} from '../validate.js';

const PERIODOS = ['MENSUAL', 'TRIMESTRAL', 'SEMESTRAL', 'ANUAL'];

export const clientesRouter = Router();

// :id debe ser numerico (evita 500 por error de tipo en Postgres).
clientesRouter.param('id', (req, res, next, val) => {
  if (!/^\d+$/.test(val)) return res.status(404).json({ error: 'Cliente no encontrado.' });
  next();
});

// GET /api/clientes  -> lista enriquecida, ordenada por deuda desc.
// Incluye el ultimo recordatorio y la fecha del ultimo pago registrado.
clientesRouter.get('/', async (req, res, next) => {
  try {
    const { rows } = await query(
      `SELECT c.*,
              COALESCE((SELECT SUM(p.monto_total) FROM pagos p WHERE p.cliente_id = c.id AND p.concepto = 'PAGO_UNICO'), 0)::numeric AS compra_pagado,
              (SELECT MAX(r.fecha) FROM recordatorios r WHERE r.cliente_id = c.id) AS ultimo_recordatorio,
              (SELECT MAX(p.fecha) FROM pagos p WHERE p.cliente_id = c.id) AS ultimo_pago_fecha
       FROM clientes c
       ORDER BY c.nombre`,
    );
    const tmap = await tarifasMap();
    const data = rows.map((c) => enriquecerCliente({ ...c, tarifas: tmap.get(c.id) || [] }));
    data.sort((a, b) => b.deuda - a.deuda || a.nombre.localeCompare(b.nombre));
    res.json(data);
  } catch (err) { next(err); }
});

// GET /api/clientes/resumen -> totales para el panel de arriba.
clientesRouter.get('/resumen', async (req, res, next) => {
  try {
    const { rows } = await query('SELECT * FROM clientes');
    const tmap = await tarifasMap();
    const activos = rows.filter((c) => c.activo).map((c) => enriquecerCliente({ ...c, tarifas: tmap.get(c.id) || [] }));
    const deuda_total = activos.reduce((s, c) => s + c.deuda, 0);
    const morosos = activos.filter((c) => c.meses_debe >= 1).length;
    const criticos = activos.filter((c) => c.estado === 3).length;
    // Por vencer: al dia pero solo cubiertos hasta el mes en curso (vence pronto).
    const por_vencer = activos.filter((c) => c.modalidad !== 'PAGO_UNICO' && c.deuda === 0 && c.meses_cobertura === 0).length;

    // Cobrado REAL del mes calendario actual (desde pagos).
    const { rows: cob } = await query(
      `SELECT COALESCE(SUM(monto_total), 0)::float AS total, COUNT(*)::int AS n
       FROM pagos
       WHERE date_trunc('month', fecha) = date_trunc('month', CURRENT_DATE)`,
    );

    res.json({
      deuda_total: Number(deuda_total.toFixed(2)),
      morosos,
      criticos,
      por_vencer,
      ingreso_mensual: Number(activos.filter((c) => c.modalidad !== 'PAGO_UNICO').reduce((s, c) => s + c.monto, 0).toFixed(2)), // esperado, solo clientes recurrentes
      cobrado_mes_actual: Number(cob[0].total.toFixed(2)),
      pagos_mes_actual: cob[0].n,
      total_activos: activos.length,
    });
  } catch (err) { next(err); }
});

// GET /api/clientes/:id  -> cliente + historial de pagos.
clientesRouter.get('/:id', async (req, res, next) => {
  try {
    const { rows } = await query(
      `SELECT c.*, COALESCE((SELECT SUM(p.monto_total) FROM pagos p WHERE p.cliente_id=c.id AND p.concepto='PAGO_UNICO'),0)::numeric AS compra_pagado
       FROM clientes c WHERE c.id=$1`, [req.params.id],
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Cliente no encontrado.' });
    const { rows: pagos } = await query(
      'SELECT * FROM pagos WHERE cliente_id = $1 ORDER BY fecha DESC, id DESC',
      [req.params.id],
    );
    const tarifas = await tarifasDe(req.params.id);
    res.json({ ...enriquecerCliente({ ...rows[0], tarifas }), pagos, tarifas });
  } catch (err) { next(err); }
});

function parseClienteBody(body) {
  return {
    nombre: reqStr(body, 'nombre', { max: 200 }),
    whatsapp: reqWhatsapp(body),
    monto: reqNum(body, 'monto', { min: 0, max: 1e7 }),
    dia_cobro: reqInt(body, 'dia_cobro', { min: 1, max: 31 }),
    pagado_hasta: aISODia1(reqFecha(body, 'pagado_hasta')),
    activo: reqBool(body, 'activo', true),
    periodo: optEnum(body, 'periodo', PERIODOS, 'MENSUAL'),
    inicio_ciclo: body.inicio_ciclo === undefined || body.inicio_ciclo === null || body.inicio_ciclo === ''
      ? undefined : aISODia1(reqFecha(body, 'inicio_ciclo')),
    mes_prueba: reqBool(body, 'mes_prueba', false),
    modalidad: optEnum(body, 'modalidad', ['RECURRENTE', 'PAGO_UNICO'], 'RECURRENTE'),
    precio_soporte: reqNum({ precio_soporte: body.precio_soporte ?? 250 }, 'precio_soporte', { min: 0, max: 1e7 }),
    notas: optStr(body, 'notas', { max: 2000 }),
    cobro_vencido: reqBool(body, 'cobro_vencido', false), // paga al final del periodo
  };
}

// Tarifa base "desde siempre" (cubre todos los meses previos a cualquier cambio).
const TARIFA_BASE_DESDE = '2000-01-01';

// POST /api/clientes  -> crea cliente. Sin pagos: cobertura_base = pagado_hasta, saldo 0.
// Crea tambien la tarifa base (monto actual desde siempre) para el modelo por fechas.
clientesRouter.post('/', async (req, res, next) => {
  const client = await pool.connect();
  try {
    const c = parseClienteBody(req.body);
    if (c.modalidad === 'PAGO_UNICO') c.periodo = 'MENSUAL';
    const pagoInicial = req.body.pago_inicial ?? null;
    if (pagoInicial && c.modalidad !== 'PAGO_UNICO') {
      throw new ValidationError('El pago inicial integrado solo aplica a clientes de pago único.');
    }
    const pagoInicialData = pagoInicial ? {
      monto_total: reqNum(pagoInicial, 'monto_total', { min: 0.01, max: 1e7 }),
      medio: reqEnum(pagoInicial, 'medio', ['EFECTIVO', 'BCP', 'BN', 'YAPE']),
    } : null;
    if (pagoInicialData && (c.modalidad !== 'PAGO_UNICO' || pagoInicialData.monto_total > c.monto)) {
      throw new ValidationError('El abono inicial no puede superar el precio de compra.');
    }
    await client.query('BEGIN');
    const { rows } = await client.query(
      `INSERT INTO clientes (nombre, whatsapp, monto, dia_cobro, pagado_hasta, cobertura_base, saldo, activo, periodo, inicio_ciclo, mes_prueba, notas, cobro_vencido, modalidad, precio_soporte)
       VALUES ($1,$2,$3,$4,$5::date,COALESCE($6::date,$5::date),0,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
      [c.nombre, c.whatsapp, c.monto, c.dia_cobro, c.pagado_hasta,
        c.inicio_ciclo ? coberturaBaseDesdeInicioCiclo(c.inicio_ciclo) : null,
        c.activo, c.periodo, c.inicio_ciclo ?? null, c.mes_prueba, c.notas, c.cobro_vencido, c.modalidad, c.precio_soporte],
    );
    const nuevo = rows[0];
    if (c.modalidad === 'RECURRENTE') {
      await client.query(
        'INSERT INTO tarifas (cliente_id, monto, periodo, desde) VALUES ($1,$2,$3,$4)',
        [nuevo.id, nuevo.monto, nuevo.periodo, TARIFA_BASE_DESDE],
      );
    }
    if (pagoInicialData) {
      await client.query(
        `INSERT INTO pagos (cliente_id, fecha, meses, monto_total, medio, concepto)
         VALUES ($1, CURRENT_DATE, 0, $2, $3, 'PAGO_UNICO')`,
        [nuevo.id, pagoInicialData.monto_total, pagoInicialData.medio],
      );
      await client.query(
        `UPDATE clientes SET monto=$1,
          soporte_hasta=CASE WHEN $2 >= $1 THEN (CURRENT_DATE + INTERVAL '1 year')::date ELSE NULL END
         WHERE id=$3`,
        [c.monto, pagoInicialData.monto_total, nuevo.id],
      );
      nuevo.compra_pagado = pagoInicialData.monto_total;
      const { rows: soporteRows } = await client.query(
        "SELECT to_char(soporte_hasta, 'YYYY-MM-DD') AS soporte_hasta FROM clientes WHERE id=$1",
        [nuevo.id],
      );
      nuevo.soporte_hasta = soporteRows[0].soporte_hasta;
    }
    await client.query('COMMIT');
    const tarifas = c.modalidad === 'RECURRENTE' ? [{ monto: nuevo.monto, periodo: nuevo.periodo, desde: TARIFA_BASE_DESDE }] : [];
    res.status(201).json(enriquecerCliente({ ...nuevo, tarifas }));
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    next(err);
  } finally {
    client.release();
  }
});

// PUT /api/clientes/:id  -> edita cliente (modelo por FECHAS).
// - Si cambia la cuota/periodo: se agrega una tarifa "desde <mes>" al historial
//   (default: mes actual; opcional body.tarifa_desde). Los meses previos conservan
//   su tarifa; la nueva rige desde esa fecha.
// - El pagado_hasta enviado es la cobertura deseada: si el usuario la mueve
//   manualmente, se desplaza la cobertura_base igual; luego se recalcula con el
//   dinero pagado y el historial de tarifas (deterministico).
clientesRouter.put('/:id', async (req, res, next) => {
  const client = await pool.connect();
  try {
    const c = parseClienteBody(req.body);
    const tarifaDesde = req.body.tarifa_desde !== undefined && req.body.tarifa_desde !== ''
      ? aISODia1(reqFecha(req.body, 'tarifa_desde'))
      : null;
    await client.query('BEGIN');
    const { rows: cur } = await client.query(
      'SELECT monto, periodo, modalidad, pagado_hasta, cobertura_base, inicio_ciclo, mes_prueba FROM clientes WHERE id = $1 FOR UPDATE', [req.params.id],
    );
    if (cur.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Cliente no encontrado.' });
    }
    const prev = cur[0];
    if ((prev.modalidad || 'RECURRENTE') !== c.modalidad) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'La modalidad de pago no se puede cambiar después de crear el cliente.' });
    }
    if (c.modalidad === 'PAGO_UNICO') {
      const { rows } = await client.query(
        `UPDATE clientes SET nombre=$1, whatsapp=$2, monto=$3, modalidad=$4,
                precio_soporte=$5, activo=$6, notas=$7
         WHERE id=$8 RETURNING *`,
        [c.nombre, c.whatsapp, c.monto, c.modalidad, c.precio_soporte, c.activo, c.notas, req.params.id],
      );
      await client.query(req.query.dry ? 'ROLLBACK' : 'COMMIT');
      return res.json(enriquecerCliente({ ...rows[0], tarifas: [] }));
    }
    const { rows: pagos } = await client.query(
      'SELECT meses, monto_total FROM pagos WHERE cliente_id = $1 ORDER BY id', [req.params.id],
    );

    const cambioTarifa = Number(prev.monto) !== Number(c.monto) || prev.periodo !== c.periodo;
    // Por defecto rige desde el primer mes SIN cobertura (pagado_hasta + 1): con atraso
    // el anual/semestral cubre los meses impagos; con cobertura adelantada espera a que termine.
    const desde = tarifaDesde || aISODia1(sumarMeses(c.pagado_hasta, 1));

    // Historial de tarifas vigente (incluida la nueva si cambia la cuota).
    const { rows: tRows } = await client.query(
      "SELECT monto, periodo, to_char(desde, 'YYYY-MM-DD') AS desde FROM tarifas WHERE cliente_id = $1 ORDER BY desde, id", [req.params.id],
    );
    const tarifas = cambioTarifa
      ? [...tRows, { monto: c.monto, periodo: c.periodo, desde }]
      : tRows;

    // Desplaza la cobertura_base si el usuario movio manualmente el pagado_hasta.
    const inicioCiclo = c.inicio_ciclo === undefined ? prev.inicio_ciclo : c.inicio_ciclo;
    const base0 = prev.cobertura_base || prev.pagado_hasta;
    const delta = diffMeses(prev.pagado_hasta, c.pagado_hasta);
    const cobertura_base = inicioCiclo
      ? coberturaBaseDesdeInicioCiclo(inicioCiclo)
      : aISODia1(sumarMeses(base0, delta));

    const { pagado_hasta, saldo } = recalcularCoberturaPagos(cobertura_base, pagos, tarifas, c.monto, c.periodo);

    if (cambioTarifa) {
      await client.query(
        'INSERT INTO tarifas (cliente_id, monto, periodo, desde) VALUES ($1,$2,$3,$4)',
        [req.params.id, c.monto, c.periodo, desde],
      );
    }
    const { rows } = await client.query(
      `UPDATE clientes SET nombre=$1, whatsapp=$2, monto=$3, dia_cobro=$4,
              pagado_hasta=$5, cobertura_base=$6, saldo=$7, activo=$8, periodo=$9, inicio_ciclo=$10, mes_prueba=$11, notas=$12, cobro_vencido=$13, modalidad=$14, precio_soporte=$15, dinero_aplicado=0
       WHERE id=$16 RETURNING *`,
      [c.nombre, c.whatsapp, c.monto, c.dia_cobro, pagado_hasta, cobertura_base, saldo, c.activo, c.periodo, inicioCiclo, c.mes_prueba,
        c.notas, c.cobro_vencido, c.modalidad, c.precio_soporte, req.params.id],
    );
    // ?dry=1 = simulacion: devuelve el resultado (deuda, cobertura) sin guardar nada.
    await client.query(req.query.dry ? 'ROLLBACK' : 'COMMIT');
    res.json(enriquecerCliente({ ...rows[0], tarifas }));
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    next(err);
  } finally {
    client.release();
  }
});

// DELETE /api/clientes/:id  -> elimina cliente SOLO si no tiene pagos.
// Si ya tiene historial, no se borra: hay que darlo de baja (activo=false).
clientesRouter.delete('/:id', async (req, res, next) => {
  try {
    const { rows } = await query(
      'SELECT COUNT(*)::int AS n FROM pagos WHERE cliente_id = $1',
      [req.params.id],
    );
    if (rows[0].n > 0) {
      return res.status(409).json({
        error: 'No se puede eliminar: el cliente tiene pagos registrados. Usa "Dar de baja".',
      });
    }
    const { rowCount } = await query('DELETE FROM clientes WHERE id=$1', [req.params.id]);
    if (rowCount === 0) return res.status(404).json({ error: 'Cliente no encontrado.' });
    res.status(204).end();
  } catch (err) { next(err); }
});
