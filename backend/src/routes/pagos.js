import { Router } from 'express';
import { pool } from '../db.js';
import { enriquecerCliente, recalcularCoberturaPagos, inferirMesesPago } from '../logic.js';
import { reqInt, reqEnum, optStr, reqNum, reqFecha } from '../validate.js';

function sumarAnio(fecha) {
  const [y, m, d] = String(fecha).slice(0, 10).split('-').map(Number);
  const last = new Date(Date.UTC(y + 1, m, 0)).getUTCDate();
  return `${y + 1}-${String(m).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

async function recalcularSoporte(client, clienteId) {
  const { rows } = await client.query(
    `SELECT to_char(fecha, 'YYYY-MM-DD') AS fecha, concepto FROM pagos WHERE cliente_id=$1
     AND concepto IN ('PAGO_UNICO','RENOVACION_SOPORTE') ORDER BY fecha, id`,
    [clienteId],
  );
  let hasta = null;
  for (const p of rows) {
    const fecha = String(p.fecha).slice(0, 10);
    if (p.concepto === 'PAGO_UNICO' && !hasta) hasta = sumarAnio(fecha);
    else if (p.concepto === 'RENOVACION_SOPORTE' && hasta) hasta = sumarAnio(hasta > fecha ? hasta : fecha);
  }
  await client.query('UPDATE clientes SET soporte_hasta=$1 WHERE id=$2', [hasta, clienteId]);
  return hasta;
}

export const pagosRouter = Router();

pagosRouter.param('id', (req, res, next, val) => {
  if (!/^\d+$/.test(val)) return res.status(404).json({ error: 'Pago no encontrado.' });
  next();
});

// POST /api/pagos
// body: { cliente_id, monto_total, meses, medio, comprobante?, fecha? }
// `meses` es la cobertura elegida al registrar el pago y queda como fuente de
// verdad. El saldo solo refleja dinero sobrante/abonos; no recalcula meses viejos.
pagosRouter.post('/', async (req, res, next) => {
  const client = await pool.connect();
  try {
    const cliente_id = reqInt(req.body, 'cliente_id', { min: 1 });
    const medio = reqEnum(req.body, 'medio', ['EFECTIVO', 'BCP', 'BN', 'YAPE']);
    const comprobante = optStr(req.body, 'comprobante', { max: 200 });
    const fecha = req.body.fecha !== undefined && req.body.fecha !== ''
      ? reqFecha(req.body, 'fecha')
      : null;
    const monto_total = reqNum(req.body, 'monto_total', { min: 0.01, max: 1e7 });
    const conceptoSolicitado = req.body.concepto === undefined ? null
      : reqEnum(req.body, 'concepto', ['CUOTA', 'PAGO_UNICO', 'RENOVACION_SOPORTE']);
    const mesesSolicitados = req.body.meses === undefined
      ? null
      : reqInt(req.body, 'meses', { min: 0, max: 120 });

    await client.query('BEGIN');

    const { rows } = await client.query('SELECT * FROM clientes WHERE id = $1 FOR UPDATE', [cliente_id]);
    if (rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Cliente no encontrado.' });
    }
    const cli = rows[0];
    const modalidad = cli.modalidad || 'RECURRENTE';
    const concepto = conceptoSolicitado || (modalidad === 'PAGO_UNICO' ? (cli.soporte_hasta ? 'RENOVACION_SOPORTE' : 'PAGO_UNICO') : 'CUOTA');
    if ((modalidad === 'PAGO_UNICO' && concepto === 'CUOTA') || (modalidad !== 'PAGO_UNICO' && concepto !== 'CUOTA')) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'El concepto del pago no coincide con la modalidad del cliente.' });
    }
    if (modalidad === 'PAGO_UNICO' && concepto === 'RENOVACION_SOPORTE' && !cli.soporte_hasta) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Registra primero el pago único para iniciar el soporte.' });
    }
    if (modalidad === 'PAGO_UNICO' && concepto === 'RENOVACION_SOPORTE') {
      const { rows: vigenciaRows } = await client.query(
        'SELECT soporte_hasta > CURRENT_DATE AS vigente FROM clientes WHERE id=$1', [cliente_id],
      );
      if (vigenciaRows[0].vigente) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'El soporte está incluido y vigente. La renovación opcional estará disponible cuando venza.' });
      }
    }
    if (modalidad === 'PAGO_UNICO' && concepto === 'PAGO_UNICO') {
      const { rows: yaComprado } = await client.query("SELECT 1 FROM pagos WHERE cliente_id=$1 AND concepto='PAGO_UNICO' LIMIT 1", [cliente_id]);
      if (yaComprado.length) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'El pago único ya está registrado; usa Renovar soporte.' });
      }
    }
    const monto = Number(cli.monto);
    const base = cli.cobertura_base || cli.pagado_hasta;

    const { rows: tarifas } = await client.query(
      "SELECT monto, periodo, to_char(desde, 'YYYY-MM-DD') AS desde FROM tarifas WHERE cliente_id = $1 ORDER BY desde, id", [cliente_id],
    );
    const { rows: pagosPrevios } = await client.query(
      'SELECT meses, monto_total FROM pagos WHERE cliente_id = $1 ORDER BY id', [cliente_id],
    );
    const coberturaActual = modalidad === 'RECURRENTE'
      ? recalcularCoberturaPagos(base, pagosPrevios, tarifas, monto, cli.periodo).pagado_hasta
      : null;
    const pagoMeses = modalidad === 'PAGO_UNICO' ? 0
      : (mesesSolicitados ?? inferirMesesPago(coberturaActual, monto_total, tarifas, monto, cli.periodo));

    const { rows: pagoRows } = await client.query(
      `INSERT INTO pagos (cliente_id, fecha, meses, monto_total, medio, comprobante, concepto)
       VALUES ($1, COALESCE($2::date, CURRENT_DATE), $3, $4, $5, $6, $7) RETURNING *`,
      [cliente_id, fecha, pagoMeses, monto_total, medio, comprobante, concepto],
    );

    if (modalidad === 'PAGO_UNICO') {
      await recalcularSoporte(client, cliente_id);
      if (concepto === 'PAGO_UNICO') {
        await client.query('UPDATE clientes SET monto=$1 WHERE id=$2', [monto_total, cliente_id]);
      }
      const { rows: actualizados } = await client.query('SELECT * FROM clientes WHERE id=$1', [cliente_id]);
      await client.query('COMMIT');
      return res.status(201).json({ pago: pagoRows[0], cliente: enriquecerCliente(actualizados[0]) });
    }

    const { rows: pagos } = await client.query(
      'SELECT meses, monto_total FROM pagos WHERE cliente_id = $1 ORDER BY id', [cliente_id],
    );
    const { pagado_hasta, saldo } = recalcularCoberturaPagos(base, pagos, tarifas, monto, cli.periodo);
    const { rows: cliRows } = await client.query(
      'UPDATE clientes SET pagado_hasta = $1, saldo = $2, cobertura_base = $3 WHERE id = $4 RETURNING *',
      [pagado_hasta, saldo, base, cliente_id],
    );

    await client.query('COMMIT');
    res.status(201).json({ pago: pagoRows[0], cliente: enriquecerCliente(cliRows[0]) });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    next(err);
  } finally {
    client.release();
  }
});

// DELETE /api/pagos/:id -> anula un pago y RECALCULA la cobertura desde
// cobertura_base + el total restante (deterministico, sin descuadres).
pagosRouter.delete('/:id', async (req, res, next) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const { rows } = await client.query('SELECT * FROM pagos WHERE id = $1 FOR UPDATE', [req.params.id]);
    if (rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Pago no encontrado.' });
    }
    const pago = rows[0];

    const { rows: cliRows } = await client.query('SELECT * FROM clientes WHERE id = $1 FOR UPDATE', [pago.cliente_id]);
    await client.query('DELETE FROM pagos WHERE id = $1', [req.params.id]);

    if (cliRows.length > 0) {
      const cli = cliRows[0];
      if (cli.modalidad === 'PAGO_UNICO') {
        await recalcularSoporte(client, cli.id);
        await client.query('COMMIT');
        return res.status(204).end();
      }
      const base = cli.cobertura_base || cli.pagado_hasta;
      const { rows: tarifas } = await client.query(
        "SELECT monto, periodo, to_char(desde, 'YYYY-MM-DD') AS desde FROM tarifas WHERE cliente_id = $1 ORDER BY desde, id", [pago.cliente_id],
      );
      const { rows: pagos } = await client.query(
        'SELECT meses, monto_total FROM pagos WHERE cliente_id = $1 ORDER BY id', [pago.cliente_id],
      );
      const { pagado_hasta, saldo } = recalcularCoberturaPagos(base, pagos, tarifas, Number(cli.monto), cli.periodo);
      await client.query('UPDATE clientes SET pagado_hasta = $1, saldo = $2, cobertura_base = $3 WHERE id = $4', [pagado_hasta, saldo, base, pago.cliente_id]);
    }

    await client.query('COMMIT');
    res.status(204).end();
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    next(err);
  } finally {
    client.release();
  }
});
