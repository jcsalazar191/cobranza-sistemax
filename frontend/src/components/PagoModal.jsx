import { useState, useEffect } from 'react';
import Modal from './Modal.jsx';
import { soles, MEDIOS, MESES_OPCIONES, periodoMeta, montoSugerido, mesesCobrados, DESCUENTO_MESES } from '../lib/ui.js';

const MESES_NOMBRE = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

function sumarMeses(iso, cantidad) {
  const [anio, mes] = String(iso || '').slice(0, 7).split('-').map(Number);
  if (!anio || !mes) return null;
  const d = new Date(anio, mes - 1 + cantidad, 1);
  return { anio: d.getFullYear(), mes: d.getMonth() };
}

function tarifaSiguiente(cliente) {
  const siguiente = sumarMeses(cliente.pagado_hasta, 1);
  if (!siguiente) return Number(cliente.monto) || 0;
  const clave = `${siguiente.anio}-${String(siguiente.mes + 1).padStart(2, '0')}`;
  let monto = Number(cliente.monto) || 0;
  const tarifas = [...(cliente.tarifas || [])].sort((a, b) => String(a.desde).localeCompare(String(b.desde)));
  for (const tarifa of tarifas) {
    if (String(tarifa.desde).slice(0, 7) <= clave) monto = Number(tarifa.monto) || monto;
  }
  return monto;
}

function mesLegible(ym) {
  return ym ? `${MESES_NOMBRE[ym.mes]} ${ym.anio}` : 'sin fecha';
}

function proximoCobro(ultimoMesCubierto, diaCobro, cobroVencido) {
  const ym = sumarMeses(ultimoMesCubierto, cobroVencido ? 2 : 1);
  if (!ym) return null;
  const ultimoDia = new Date(ym.anio, ym.mes + 1, 0).getDate();
  const dia = Math.min(Math.max(Number(diaCobro) || 1, 1), ultimoDia);
  return `${dia} de ${MESES_NOMBRE[ym.mes]} de ${ym.anio}`;
}

function fechaCorta(iso) {
  if (!iso) return 'sin fecha';
  const [anio, mes, dia] = String(iso).slice(0, 10).split('-').map(Number);
  return `${dia} ${MESES_NOMBRE[mes - 1]?.slice(0, 3) || ''} ${anio}`;
}

// `inicial` (opcional) pre-llena el formulario, p.ej. desde el chat de voz.
//   { meses, medio, fecha, comprobante, montoTotal, abono }
export default function PagoModal({ cliente, onClose, onGuardar, inicial = {} }) {
  const pagoUnico = cliente.modalidad === 'PAGO_UNICO';
  const compraSaldo = Math.max(0, Number(cliente.compra_saldo ?? (Number(cliente.monto) - Number(cliente.compra_pagado || 0))));
  const compraPagado = Number(cliente.compra_pagado || 0);
  const esCompra = pagoUnico && compraSaldo > 0;
  const tituloPago = esCompra ? (compraPagado > 0 ? 'Abono a compra' : 'Pago de compra') : pagoUnico ? 'Renovación anual de soporte' : 'Pago';
  const montoDefault = pagoUnico ? (esCompra ? compraSaldo : Number(cliente.precio_soporte || 250)) : Number(cliente.monto);
  const [meses, setMeses] = useState(inicial.meses ?? periodoMeta(cliente.periodo).meses);
  const [medio, setMedio] = useState(inicial.medio ?? 'EFECTIVO');
  const [fecha, setFecha] = useState(inicial.fecha ?? (() => {
    const d = new Date(); // fecha LOCAL (no UTC) para no correr el dia de noche en Peru
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  })());
  const [comprobante, setComprobante] = useState(inicial.comprobante ?? '');
  const [montoTotal, setMontoTotal] = useState(inicial.montoTotal ?? montoDefault);
  // Si el chat ya trajo un monto, lo marcamos como "editado" para no pisarlo con la sugerencia.
  const [montoEditado, setMontoEditado] = useState(inicial.montoTotal != null);
  const [abono, setAbono] = useState(inicial.abono ?? false); // abono parcial: no avanza pagado_hasta
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState('');
  const tarifaAplicable = tarifaSiguiente(cliente);

  // Sugerencia automatica (con descuento semestral/anual), salvo abono o edicion manual.
  useEffect(() => {
    if (!pagoUnico && !montoEditado && !abono) setMontoTotal(montoSugerido(meses, tarifaAplicable));
  }, [meses, tarifaAplicable, montoEditado, abono, pagoUnico]);

  const descuento = DESCUENTO_MESES[meses] || 0; // meses gratis para 6/12
  const costoSeleccion = montoSugerido(meses, tarifaAplicable);
  const cubreSeleccion = pagoUnico || abono
    || Number(cliente.saldo || 0) + Number(montoTotal || 0) >= costoSeleccion;
  const cubiertoHasta = sumarMeses(cliente.pagado_hasta, pagoUnico || abono ? 0 : meses);
  const cubiertoHastaIso = cubiertoHasta
    ? `${cubiertoHasta.anio}-${String(cubiertoHasta.mes + 1).padStart(2, '0')}-01`
    : null;
  const cobroSiguiente = !pagoUnico && !abono
    ? proximoCobro(cubiertoHastaIso, cliente.dia_cobro, Boolean(cliente.cobro_vencido))
    : null;

  async function submit(e) {
    e.preventDefault();
    setError('');
    const total = Number(montoTotal);
    if (!Number.isFinite(total) || total <= 0) {
      setError('El monto debe ser mayor a 0.');
      return;
    }
    setGuardando(true);
    try {
      await onGuardar({
        cliente_id: cliente.id,
        meses: pagoUnico || abono ? 0 : meses, // pago unico/soporte no altera cobertura mensual
        ...(pagoUnico ? { concepto: esCompra ? 'PAGO_UNICO' : 'RENOVACION_SOPORTE' } : {}),
        medio,
        fecha,
        comprobante: comprobante.trim() || undefined,
        monto_total: total,
      });
    } catch (err) {
      setError(err.message);
      setGuardando(false);
    }
  }

  return (
    <Modal
      titulo={`${pagoUnico ? tituloPago : 'Registrar pago'} - ${cliente.nombre}`}
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            className="flex-1 h-12 rounded-xl bg-slate-800 text-slate-200 font-medium hover:bg-slate-700 transition-colors cursor-pointer"
          >
            Cancelar
          </button>
          <button
            type="submit"
            form="form-pago"
            disabled={guardando}
            className="flex-1 h-12 rounded-xl bg-emerald-500 text-slate-950 font-semibold hover:bg-emerald-400 transition-colors cursor-pointer disabled:opacity-60"
          >
            {guardando ? 'Guardando...' : (pagoUnico ? tituloPago : abono ? 'Guardar abono' : 'Guardar pago')}
          </button>
        </>
      }
    >
      <form id="form-pago" onSubmit={submit} className="space-y-5">
        {pagoUnico ? (
          <div className="rounded-xl bg-sky-500/10 border border-sky-500/30 px-4 py-3">
            <p className="text-sm font-medium text-sky-100">{tituloPago}</p>
            <p className="mt-1 text-xs text-sky-200/80">{esCompra
              ? `Precio ${soles(cliente.monto)} · abonado ${soles(compraPagado)} · saldo ${soles(compraSaldo)}. El año de soporte incluido comienza al completar el pago.`
              : `La compra está completa. El soporte venció y puedes renovarlo por un año; precio sugerido: ${soles(cliente.precio_soporte || 250)}.`}</p>
          </div>
        ) : <div className="flex items-center justify-between rounded-xl bg-slate-800/60 border border-slate-700/60 px-4 py-3">
          <div>
            <p className="text-sm font-medium text-slate-200">Abono parcial</p>
            <p className="text-xs text-slate-500">Registra el dinero; no cambia la cobertura.</p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={abono}
            aria-label="Abono parcial"
            onClick={() => { setAbono((v) => !v); setMontoEditado(true); setMontoTotal(''); }}
            className={`relative w-12 h-7 rounded-full transition-colors cursor-pointer shrink-0 ${abono ? 'bg-amber-500' : 'bg-slate-600'}`}
          >
            <span className={`absolute top-1 left-1 w-5 h-5 rounded-full bg-white transition-transform ${abono ? 'translate-x-5' : ''}`} />
          </button>
        </div>}

        {!pagoUnico && !abono && (
          <fieldset>
            <legend className="text-sm font-medium text-slate-300 mb-2">Cobertura</legend>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {MESES_OPCIONES.map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMeses(m)}
                  aria-pressed={meses === m}
                  className={`min-h-12 px-2 rounded-xl text-xs sm:text-sm font-semibold tabular border transition-colors cursor-pointer
                    ${meses === m
                      ? 'bg-emerald-500 text-slate-950 border-emerald-500'
                      : 'bg-slate-800 text-slate-200 border-slate-700 hover:bg-slate-700'}`}
                >
                  {m === 6 ? '6 meses · pagas 5' : m === 12 ? '12 meses · pagas 10' : `${m} ${m === 1 ? 'mes' : 'meses'}`}
                </button>
              ))}
            </div>
          </fieldset>
        )}

        <fieldset>
          <legend className="text-sm font-medium text-slate-300 mb-2">Medio de pago</legend>
          <div className="grid grid-cols-4 gap-2">
            {MEDIOS.map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMedio(m)}
                aria-pressed={medio === m}
                className={`h-11 rounded-xl text-xs font-semibold border transition-colors cursor-pointer
                  ${medio === m
                    ? 'bg-slate-100 text-slate-900 border-slate-100'
                    : 'bg-slate-800 text-slate-200 border-slate-700 hover:bg-slate-700'}`}
              >
                {m}
              </button>
            ))}
          </div>
        </fieldset>

        <div>
          <label htmlFor="fecha_pago" className="block text-sm font-medium text-slate-300 mb-2">
            Fecha de recepción
          </label>
          <input
            id="fecha_pago"
            type="date"
            value={fecha}
            onChange={(e) => setFecha(e.target.value)}
            className="w-full h-12 px-4 rounded-xl bg-slate-800 border border-slate-700 text-slate-100 tabular focus:outline-none focus:ring-2 focus:ring-emerald-500/60"
          />
          <p className="mt-1 text-xs text-slate-500">La fecha del recibo no cambia los meses cubiertos.</p>
        </div>

        <div>
          <label htmlFor="comprobante" className="block text-sm font-medium text-slate-300 mb-2">
            Comprobante <span className="text-slate-500">(opcional)</span>
          </label>
          <input
            id="comprobante"
            type="text"
            value={comprobante}
            onChange={(e) => setComprobante(e.target.value)}
            placeholder="N de operacion, nota..."
            className="w-full h-12 px-4 rounded-xl bg-slate-800 border border-slate-700 text-slate-100 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/60"
          />
        </div>

        <div>
          <label htmlFor="monto_total" className="block text-sm font-medium text-slate-300 mb-2">
            {pagoUnico ? `${esCompra ? 'Monto a abonar' : tituloPago} (S/)` : abono ? 'Monto del abono (S/)' : 'Total a registrar (S/)'}
          </label>
          <div className="relative">
            <span className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-500 tabular">S/</span>
            <input
              id="monto_total"
              type="number"
              min="0.01"
              max={esCompra ? compraSaldo : undefined}
              step="0.01"
              value={montoTotal}
              onChange={(e) => { setMontoEditado(true); setMontoTotal(e.target.value); }}
              className="w-full h-12 pl-11 pr-4 rounded-xl bg-slate-800 border border-slate-700 text-emerald-300 font-bold tabular text-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/60"
            />
          </div>
          <p className="mt-1 text-xs text-slate-500">
            {pagoUnico
              ? (esCompra ? `No puedes abonar más que el saldo de ${soles(compraSaldo)}. El soporte empieza cuando la compra quede pagada.` : 'Al registrar la renovación, el soporte se extenderá por un año.')
              : abono
              ? 'Abono registrado. No cambia la cobertura.'
              : `Sugerido ${soles(montoSugerido(meses, tarifaAplicable))} (${mesesCobrados(meses)} × ${soles(tarifaAplicable)}${descuento ? ` · ${descuento} mes${descuento > 1 ? 'es' : ''} gratis` : ''}).`}
          </p>
        </div>

        {!pagoUnico && (
          <div aria-live="polite" className="rounded-xl border border-slate-700 bg-slate-800/50 px-3 py-2.5 text-xs sm:text-sm text-slate-300">
            <p><span className="text-slate-500">Recibido:</span> {fechaCorta(fecha)}</p>
            {abono ? (
              <p className="mt-1 text-amber-300">No cambia la cobertura ni el próximo cobro.</p>
            ) : !cubreSeleccion ? (
              <p className="mt-1 text-amber-300">Monto insuficiente. Falta {soles(Math.max(0, costoSeleccion - Number(cliente.saldo || 0) - Number(montoTotal || 0)))} para cubrir {meses} {meses === 1 ? 'mes' : 'meses'}; regístralo como abono o aumenta el monto.</p>
            ) : (
              <>
                <p className="mt-1"><span className="text-slate-500">Cubre hasta:</span> {mesLegible(cubiertoHasta)}</p>
                <p className="mt-1"><span className="text-slate-500">Próximo cobro:</span> {cobroSiguiente || 'sin fecha'}</p>
              </>
            )}
          </div>
        )}

        {error && <p className="text-sm text-red-400">{error}</p>}
      </form>
    </Modal>
  );
}
