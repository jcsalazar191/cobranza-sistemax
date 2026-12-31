import { soles, estadoMeta, linkRecordatorio, periodoMeta, haceDias, fechaLegible, resumenEstadoPago } from '../lib/ui.js';
import { IconWhatsapp, IconCheck, IconClock } from './Icons.jsx';

export default function ClienteCard({ cliente, onAbrir, onPago, onRecordar, plantillaDeuda, plantillaAldia }) {
  const meta = estadoMeta(cliente.estado);
  const inactivo = !cliente.activo;
  const pagoUnico = cliente.modalidad === 'PAGO_UNICO';
  const cicloAnual = !pagoUnico && cliente.periodo === 'ANUAL' && cliente.inicio_ciclo;
  const link = linkRecordatorio(cliente, plantillaDeuda, plantillaAldia);
  const aviso = haceDias(cliente.ultimo_recordatorio);
  // Por vencer: al dia pero solo cubierto hasta este mes.
  const porVencer = !pagoUnico && cliente.activo && cliente.deuda === 0 && cliente.meses_cobertura === 0;
  // Recordar solo si DEBE (cobro). Si esta al dia o por vencer, no se muestra.
  const mostrarRecordar = !pagoUnico && Number(cliente.deuda) > 0;

  // Semestral/anual con deuda: se cobra el periodo completo -> badge del plan en color fuerte
  // (no el "1 MES" amarillo, que se veia leve aunque deba todo el periodo).
  const periodoDebt = cliente.activo && cliente.deuda > 0 && (cliente.periodo === 'SEMESTRAL' || cliente.periodo === 'ANUAL');
  const fuerte = cliente.estado >= 3;
  const chipCls = pagoUnico
    ? cliente.soporte_estado === 'VIGENTE' ? 'bg-sky-500/15 text-sky-300' : 'bg-amber-500/15 text-amber-300'
    : porVencer
    ? 'bg-amber-500/15 text-amber-300'
    : periodoDebt
      ? (fuerte ? 'bg-red-500/15 text-red-300' : 'bg-orange-500/15 text-orange-300')
      : meta.chip;
  const badgeLabel = pagoUnico
    ? (cliente.soporte_estado === 'VIGENTE' ? 'SOPORTE VIGENTE' : cliente.soporte_estado === 'PAGO_PARCIAL' ? 'COMPRA PARCIAL' : cliente.soporte_estado === 'VENCIDO' ? 'SOPORTE VENCIDO' : 'COMPRA PENDIENTE')
    : porVencer
    ? 'POR VENCER'
    : periodoDebt
      ? `${periodoMeta(cliente.periodo).label.toUpperCase()} VENC.`
      : meta.label;
  const deudaCls = cliente.deuda > 0
    ? (periodoDebt ? (fuerte ? 'text-red-300' : 'text-orange-300') : meta.text)
    : 'text-slate-500';
  const dotCls = pagoUnico ? (cliente.soporte_estado === 'VIGENTE' ? 'bg-sky-400' : 'bg-amber-400') : periodoDebt ? (fuerte ? 'bg-red-500' : 'bg-orange-400') : meta.dot;
  const ringCls = pagoUnico ? (cliente.soporte_estado === 'VIGENTE' ? 'border-sky-500/30' : 'border-amber-500/30') : periodoDebt ? (fuerte ? 'border-red-500/50' : 'border-orange-500/40') : meta.ring;

  return (
    <article
      onClick={() => onAbrir(cliente)}
      className={`rounded-2xl bg-slate-900 border ${ringCls} p-4 cursor-pointer transition-colors hover:bg-slate-800/70
        ${inactivo ? 'opacity-60' : ''}`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className={`w-2.5 h-2.5 rounded-full ${dotCls}`} aria-hidden="true" />
            <h3 className="font-semibold text-slate-100 truncate">{cliente.nombre}</h3>
          </div>
          <p className="mt-1 text-sm text-slate-400">
            <span className="tabular">{soles(cliente.monto)}</span>
            <span className="text-slate-600">{pagoUnico ? ' · pago único' : ' / mes'}</span>
            {cliente.periodo && cliente.periodo !== 'MENSUAL' && !periodoDebt && !pagoUnico && (
              <span className="ml-2 text-[11px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-400">
                {periodoMeta(cliente.periodo).label}
              </span>
            )}
            {inactivo && <span className="ml-2 text-[11px] uppercase text-slate-500">inactivo</span>}
          </p>
        </div>

        <div className="text-right shrink-0">
          <span className={`inline-block text-[11px] font-semibold px-2 py-0.5 rounded-full ${chipCls}`}>
            {badgeLabel}
          </span>
          {!pagoUnico && <p className={`mt-1 tabular text-lg font-bold ${deudaCls}`}>{soles(cliente.deuda)}</p>}
        </div>
      </div>

      <p className="mt-2 text-xs text-slate-500 flex items-center justify-between gap-2">
        <span>
          {cliente.ultimo_pago_fecha && (
            <span className="block">Último pago: <span className="text-slate-300">{fechaLegible(cliente.ultimo_pago_fecha)}</span></span>
          )}
          {pagoUnico ? (
            <span className={cliente.soporte_estado === 'VIGENTE' ? 'text-sky-300' : 'text-amber-300'}>
              {cliente.soporte_estado === 'VIGENTE'
                ? `1 año de soporte incluido hasta ${fechaLegible(cliente.soporte_hasta)} · después, renovación opcional ${soles(cliente.precio_soporte)}/año`
                : cliente.soporte_estado === 'PAGO_PARCIAL'
                  ? `Abonado ${soles(cliente.compra_pagado)} de ${soles(cliente.monto)} · saldo ${soles(cliente.compra_saldo)}; el soporte empieza al completar la compra`
                  : cliente.soporte_estado === 'VENCIDO' ? `Soporte venció ${fechaLegible(cliente.soporte_hasta)}` : `Compra pendiente · ${soles(cliente.monto)}`}
            </span>
          ) : (
            <span className={Number(cliente.deuda) > 0 ? 'text-amber-300' : 'text-slate-400'}>{resumenEstadoPago(cliente)}</span>
          )}
          {cicloAnual && (
            <span className="block text-sky-300">
              {cliente.mes_prueba ? 'Prueba previa · ' : 'Ciclo anual · '}
              inicia {fechaLegible(cliente.inicio_ciclo)}
            </span>
          )}
          {!pagoUnico && cliente.meses_cobertura > 0 && (
            <span className="block text-slate-600">{cliente.meses_cobertura} meses de cobertura por delante</span>
          )}
          {Number(cliente.saldo) > 0 && (
            <span className="text-emerald-400/80"> · a cuenta {soles(cliente.saldo)}</span>
          )}
        </span>
        {aviso && (
          <span className="inline-flex items-center gap-1 text-slate-500 shrink-0">
            <IconClock width={12} height={12} /> {aviso}
          </span>
        )}
      </p>

      <div className={`mt-3 grid gap-2 ${mostrarRecordar ? 'grid-cols-2' : 'grid-cols-1'}`} onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          disabled={pagoUnico && cliente.soporte_estado === 'VIGENTE'}
          onClick={() => onPago(cliente)}
          className="h-11 inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-500 text-slate-950 font-semibold text-sm hover:bg-emerald-400 transition-colors cursor-pointer disabled:bg-slate-800 disabled:text-slate-400 disabled:cursor-not-allowed"
        >
          <IconCheck width={18} height={18} /> {pagoUnico ? (cliente.soporte_estado === 'VIGENTE' ? 'Soporte incluido' : cliente.soporte_estado === 'PAGO_PARCIAL' ? 'Abonar compra' : cliente.soporte_estado === 'VENCIDO' ? 'Renovar soporte' : 'Registrar compra') : 'Registre pago'}
        </button>
        {mostrarRecordar && (link ? (
          <a
            href={link}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => onRecordar?.(cliente)}
            className="h-11 inline-flex items-center justify-center gap-1.5 rounded-xl bg-slate-800 text-slate-100 font-semibold text-sm border border-slate-700 hover:bg-slate-700 transition-colors cursor-pointer"
          >
            <IconWhatsapp width={18} height={18} /> Recordar
          </a>
        ) : (
          <button
            type="button"
            disabled
            title="WhatsApp no valido (9 digitos)"
            className="h-11 inline-flex items-center justify-center gap-1.5 rounded-xl bg-slate-800/50 text-slate-600 font-semibold text-sm border border-slate-800 cursor-not-allowed"
          >
            <IconWhatsapp width={18} height={18} /> Sin WhatsApp
          </button>
        ))}
      </div>
    </article>
  );
}
