// Logica de deuda. Trabaja a nivel de mes (ignora el dia).

const MESES = [
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
  'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre',
];

// Indice de mes absoluto (anio*12 + mes) a partir de un Date.
function indiceMes(d) {
  return d.getFullYear() * 12 + d.getMonth();
}

// Normaliza una fecha (Date o 'YYYY-MM-DD') al dia 1 de su mes, en hora local.
export function aPrimerDiaMes(fecha) {
  const d = fecha instanceof Date ? fecha : new Date(`${fecha}T00:00:00`);
  return new Date(d.getFullYear(), d.getMonth(), 1);
}

// Suma n meses a una fecha (devuelve dia 1 del mes resultante).
export function sumarMeses(fecha, n) {
  const d = aPrimerDiaMes(fecha);
  return new Date(d.getFullYear(), d.getMonth() + n, 1);
}

// 'YYYY-MM-DD' (dia 1) para guardar en la BD.
export function aISODia1(fecha) {
  const d = aPrimerDiaMes(fecha);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-01`;
}

// Convierte el primer mes del ciclo contratado en la base que usa el modelo
// de cobertura. La base representa el mes inmediatamente anterior al ciclo.
export function coberturaBaseDesdeInicioCiclo(inicioCiclo) {
  return aISODia1(sumarMeses(inicioCiclo, -1));
}

// Etiqueta legible: "junio 2026".
export function etiquetaMes(fecha) {
  const d = aPrimerDiaMes(fecha);
  return `${MESES[d.getMonth()]} ${d.getFullYear()}`;
}

// Diferencia en meses (hasta - desde). Positivo si `hasta` es posterior.
export function diffMeses(desde, hasta) {
  return indiceMes(aPrimerDiaMes(hasta)) - indiceMes(aPrimerDiaMes(desde));
}

// Se cobra POR ADELANTADO con plazo hasta un "dia de gracia" de cada mes.
// Hasta ese dia (inclusive) el mes en curso todavia esta "en plazo" (no vencido).
// Es CONFIGURABLE desde Perfil (se guarda en config y se sincroniza aca).
let diaGraciaActual = Number(process.env.DIA_GRACIA) > 0 ? Number(process.env.DIA_GRACIA) : 10;
export function getDiaGracia() { return diaGraciaActual; }
export function setDiaGracia(n) {
  const v = Number(n);
  if (Number.isInteger(v) && v >= 1 && v <= 28) diaGraciaActual = v;
}

// Meses que debe un cliente, usando SU dia de cobro (cada cliente tiene el suyo).
// - Adelantado (lo normal): en su dia de cobro el mes en curso YA vence; antes de
//   ese dia todavia no cuenta.
// - Vencido (paga al final del periodo): debe el periodo anterior (un mes atras).
export function mesesDebe(pagadoHasta, hoy = new Date(), diaCobro = 1, cobroVencido = false) {
  const ph = aPrimerDiaMes(pagadoHasta);
  const dia = Number(diaCobro) >= 1 && Number(diaCobro) <= 31 ? Number(diaCobro) : 1;
  const objetivo = new Date(hoy.getFullYear(), hoy.getMonth(), 1);
  const ultimoDia = new Date(hoy.getFullYear(), hoy.getMonth() + 1, 0).getDate();
  const diaEfectivo = Math.min(dia, ultimoDia);
  if (hoy.getDate() < diaEfectivo) objetivo.setMonth(objetivo.getMonth() - 1); // aun no llega su dia
  if (cobroVencido) objetivo.setMonth(objetivo.getMonth() - 1);        // paga al final
  const diff = indiceMes(objetivo) - indiceMes(ph);
  return diff > 0 ? diff : 0;
}

// Estado: 0 al dia, 1, 2, 3 (=3 o mas, critico).
export function estado(meses) {
  if (meses <= 0) return 0;
  if (meses >= 3) return 3;
  return meses;
}

// Meses de cobertura por delante: cuantos meses (>=0) le quedan cubiertos
// contando desde el mes actual. 0 = solo cubre el mes en curso (vence pronto).
export function mesesCobertura(pagadoHasta, hoy = new Date()) {
  const ph = aPrimerDiaMes(pagadoHasta);
  const actual = aPrimerDiaMes(hoy);
  const diff = indiceMes(ph) - indiceMes(actual);
  return diff > 0 ? diff : 0;
}

// Planes que se cobran por PERIODO completo con descuento (semestral/anual).
const PLAN_PERIODO = {
  SEMESTRAL: { meses: 6, descuento: 1 },
  ANUAL: { meses: 12, descuento: 2 },
};

// "Bloque" de cobertura que se compra de una: cuantos meses avanza y cuanto cuesta.
// Mensual/trimestral = mes a mes (1 mes = 1 cuota). Semestral/anual = el periodo
// completo con descuento (semestral: 5 cuotas por 6 meses; anual: 10 por 12).
export function bloquePlan(periodo, monto) {
  const m = Number(monto) || 0;
  const plan = PLAN_PERIODO[periodo];
  if (plan) return { meses: plan.meses, costo: Number(((plan.meses - plan.descuento) * m).toFixed(2)) };
  return { meses: 1, costo: Number(m.toFixed(2)) }; // MENSUAL / TRIMESTRAL
}

// Modelo "saldo a favor": el dinero total pagado se convierte en bloques completos
// de cobertura; lo que no alcanza un bloque queda como saldo (baja la deuda S/ por S/).
// Devuelve cuantos meses avanza la cobertura y el saldo restante.
export function convertirSaldo(periodo, monto, dinero) {
  const { meses, costo } = bloquePlan(periodo, monto);
  let rem = Number(dinero) || 0;
  if (costo <= 0) return { mesesAvance: 0, saldo: Number(rem.toFixed(2)) };
  let av = 0;
  while (rem >= costo) { rem -= costo; av += meses; }
  return { mesesAvance: av, saldo: Number(rem.toFixed(2)) };
}

// Recalcula cobertura (pagado_hasta) y saldo desde el dinero pagado, partiendo de
// la cobertura base. `dineroAplicado` = dinero ya "sellado" en cobertura_base a una
// tarifa anterior (al cambiar la cuota); solo se convierte el dinero NO aplicado a
// la tarifa actual, para no re-valorar lo ya pagado. Sigue siendo deterministico
// (registrar/anular pagos no descuadra).
// LEGADO: modelo de tarifa unica. El modelo por fechas usa avanzarCobertura.
export function recomputarCobertura(coberturaBase, periodo, monto, dineroTotal, dineroAplicado = 0) {
  const disponible = Math.max(0, Number(dineroTotal) - Number(dineroAplicado || 0));
  const { mesesAvance, saldo } = convertirSaldo(periodo, monto, disponible);
  return { pagado_hasta: aISODia1(sumarMeses(coberturaBase, mesesAvance)), saldo };
}

// ============================================================
//  Modelo por FECHAS: historial de tarifas ("desde X mes = S/Y")
// ============================================================
// `tarifas` = [{ monto, periodo, desde:'YYYY-MM-DD' }] (no requiere estar ordenado).
// Cada mes se cobra a la tarifa VIGENTE ese mes: la de mayor `desde` <= ese mes.
// La tarifa mas antigua se extiende hacia atras (cubre meses previos a la primera).

// Tarifa vigente en un mes dado. Si no hay tarifas, usa el fallback (monto/periodo del cliente).
export function rateEnMes(mes, tarifas, fallbackMonto, fallbackPeriodo = 'MENSUAL') {
  const lista = Array.isArray(tarifas) ? tarifas : [];
  if (lista.length === 0) return { monto: Number(fallbackMonto) || 0, periodo: fallbackPeriodo };
  const orden = [...lista].sort((a, b) => indiceMes(aPrimerDiaMes(a.desde)) - indiceMes(aPrimerDiaMes(b.desde)));
  const mIdx = indiceMes(aPrimerDiaMes(mes));
  let elegida = orden[0]; // la mas antigua cubre hacia atras
  for (const t of orden) {
    if (indiceMes(aPrimerDiaMes(t.desde)) <= mIdx) elegida = t;
  }
  return { monto: Number(elegida.monto) || 0, periodo: elegida.periodo || 'MENSUAL' };
}

// Avanza la cobertura desde el ultimo mes ya cubierto, consumiendo el dinero total.
// Cada bloque usa la tarifa vigente en su primer mes SIN cobertura (base + 1).
// Devuelve pagado_hasta y saldo.
// Deterministico (registrar/anular pagos recalcula desde cero sin descuadre).
export function avanzarCobertura(coberturaBase, dineroTotal, tarifas, fallbackMonto, fallbackPeriodo = 'MENSUAL') {
  let rem = Number(dineroTotal) || 0;
  let mes = aPrimerDiaMes(coberturaBase);
  let av = 0;
  for (let i = 0; i < 1200; i += 1) { // tope 100 anios: evita bucle infinito
    const primerMesSinCobertura = sumarMeses(mes, 1);
    const { monto } = rateEnMes(primerMesSinCobertura, tarifas, fallbackMonto, fallbackPeriodo);
    // El periodo habitual del cliente no debe anular la elección hecha al pagar:
    // 5 cuotas mensuales cubren 6 meses y 10 cubren 12, para cualquier plan.
    // Entre bloques promocionales se permiten pagos mensuales normales.
    const costoSemestral = Number((monto * 5).toFixed(2));
    const costoAnual = Number((monto * 10).toFixed(2));
    let meses = 1;
    let costo = Number(monto.toFixed(2));
    if (costoAnual > 0 && rem >= costoAnual) {
      meses = 12;
      costo = costoAnual;
    } else if (costoSemestral > 0 && rem >= costoSemestral) {
      meses = 6;
      costo = costoSemestral;
    }
    if (costo <= 0 || rem < costo) break; // tarifa 0 o no alcanza otro bloque
    rem -= costo;
    mes = sumarMeses(mes, meses);
    av += meses;
  }
  return { pagado_hasta: aISODia1(mes), saldo: Number(rem.toFixed(2)), mesesAvance: av };
}

// Recalcula desde los meses que quedaron registrados en cada pago. El dinero
// solo determina el saldo a favor; nunca vuelve a reinterpretar meses pasados.
// El orden por id representa el orden en que se fueron aplicando a cobertura.
export function recalcularCoberturaPagos(coberturaBase, pagos, tarifas, fallbackMonto, fallbackPeriodo = 'MENSUAL') {
  let mes = aPrimerDiaMes(coberturaBase);
  let saldo = 0;
  let mesesAvance = 0;

  for (const pago of pagos || []) {
    const meses = Math.max(0, Number(pago.meses) || 0);
    const monto = Number(pago.monto_total) || 0;
    if (meses === 0) {
      saldo = Number((saldo + monto).toFixed(2));
      continue;
    }

    const tarifa = rateEnMes(sumarMeses(mes, 1), tarifas, fallbackMonto, fallbackPeriodo);
    const cuotas = meses === 12 ? 10 : (meses === 6 ? 5 : meses);
    const costo = Number((cuotas * tarifa.monto).toFixed(2));
    saldo = Number(Math.max(0, saldo + monto - costo).toFixed(2));
    mes = sumarMeses(mes, meses);
    mesesAvance += meses;
  }

  return { pagado_hasta: aISODia1(mes), saldo, mesesAvance };
}

// Compatibilidad para integraciones antiguas que no envian `meses`.
// Solo clasifica el pago nuevo usando su monto y la tarifa del siguiente mes;
// los pagos historicos se leen siempre desde su columna `meses`.
export function inferirMesesPago(coberturaBase, montoPago, tarifas, fallbackMonto, fallbackPeriodo = 'MENSUAL') {
  const tarifa = rateEnMes(sumarMeses(coberturaBase, 1), tarifas, fallbackMonto, fallbackPeriodo).monto;
  const monto = Number(montoPago) || 0;
  if (tarifa <= 0 || monto < tarifa) return 0;
  if (monto >= tarifa * 10) return 12;
  if (monto >= tarifa * 5) return 6;
  return Math.floor(monto / tarifa);
}

// Deuda bruta y meses a pagar recorriendo cada mes vencido a su tarifa vigente.
// `debe` = meses vencidos (de mesesDebe). Empieza en pagado_hasta + 1.
function deudaPorFechas(pagadoHasta, debe, tarifas, fallbackMonto, fallbackPeriodo) {
  let bruta = 0; let mesesAPagar = 0;
  let mes = sumarMeses(pagadoHasta, 1); // primer mes vencido
  let restantes = debe;
  for (let i = 0; i < 1200 && restantes > 0; i += 1) {
    const { monto, periodo } = rateEnMes(mes, tarifas, fallbackMonto, fallbackPeriodo);
    const plan = PLAN_PERIODO[periodo];
    if (plan) {
      // Semestral/anual: al vencer se cobra el periodo completo con descuento.
      bruta += (plan.meses - plan.descuento) * monto;
      mesesAPagar += plan.meses;
      mes = sumarMeses(mes, plan.meses);
      restantes -= plan.meses;
    } else if (restantes >= 10) {
      // También se aplica el descuento cuando el cliente paga bloques desde un
      // plan mensual/trimestral: 10 cuotas cubren 12 meses.
      bruta += 10 * monto;
      mesesAPagar += 12;
      mes = sumarMeses(mes, 12);
      restantes -= 12;
    } else if (restantes >= 5) {
      // Cinco cuotas cubren seis meses; el sexto queda bonificado.
      bruta += 5 * monto;
      mesesAPagar += 6;
      mes = sumarMeses(mes, 6);
      restantes -= 6;
    } else {
      bruta += monto;
      mesesAPagar += 1;
      mes = sumarMeses(mes, 1);
      restantes -= 1;
    }
  }
  return { deudaBruta: Number(bruta.toFixed(2)), mesesAPagar };
}

// Enriquece una fila de cliente con deuda/estado calculados.
export function enriquecerCliente(c, hoy = new Date()) {
  if (c.modalidad === 'PAGO_UNICO') {
    const compraPrecio = Number(c.monto) || 0;
    const compraPagado = Math.max(0, Number(c.compra_pagado) || 0);
    const compraSaldo = Number(Math.max(0, compraPrecio - compraPagado).toFixed(2));
    const soporteHasta = c.soporte_hasta ? String(c.soporte_hasta).slice(0, 10) : null;
    const hoyIso = `${hoy.getFullYear()}-${String(hoy.getMonth() + 1).padStart(2, '0')}-${String(hoy.getDate()).padStart(2, '0')}`;
    const compraCompleta = compraSaldo === 0;
    const soporteActivo = Boolean(compraCompleta && soporteHasta && soporteHasta >= hoyIso);
    return {
      ...c,
      monto: Number(c.monto),
      compra_pagado: Number(compraPagado.toFixed(2)),
      compra_saldo: compraSaldo,
      compra_estado: compraCompleta ? 'COMPLETA' : compraPagado > 0 ? 'PARCIAL' : 'PENDIENTE',
      soporte_hasta: compraCompleta ? soporteHasta : null,
      precio_soporte: Number(c.precio_soporte ?? 250),
      saldo: 0,
      deuda: 0,
      deuda_bruta: 0,
      meses_debe: 0,
      meses_a_pagar: 0,
      meses_cobertura: 0,
      estado: 0,
      soporte_estado: !compraCompleta ? (compraPagado > 0 ? 'PAGO_PARCIAL' : 'SIN_COMPRA')
        : soporteActivo ? 'VIGENTE' : (soporteHasta ? 'VENCIDO' : 'SIN_COMPRA'),
      fecha_vencimiento: compraCompleta ? soporteHasta : null,
      fecha_vencimiento_label: compraCompleta ? (soporteHasta || 'sin compra registrada') : 'compra pendiente',
      pagado_hasta_label: compraCompleta ? (soporteHasta || 'sin compra registrada') : 'compra pendiente',
    };
  }
  const debe = mesesDebe(c.pagado_hasta, hoy, Number(c.dia_cobro) || 1, Boolean(c.cobro_vencido));
  const monto = Number(c.monto);
  const tarifas = Array.isArray(c.tarifas) ? c.tarifas : [];

  // Cada mes vencido se cobra a la tarifa vigente ese mes (modelo por fechas).
  // Sin tarifas cargadas, rateEnMes usa monto/periodo del cliente (= comportamiento previo).
  const { deudaBruta, mesesAPagar } = debe > 0
    ? deudaPorFechas(c.pagado_hasta, debe, tarifas, monto, c.periodo)
    : { deudaBruta: 0, mesesAPagar: 0 };

  // Modelo "saldo a favor": los pagos parciales bajan la deuda S/ por S/.
  const saldo = Number(c.saldo) || 0;
  const deuda = Number(Math.max(0, deudaBruta - saldo).toFixed(2));
  const diaCobro = Number(c.dia_cobro) || 1;
  // En cobro vencido, el periodo pendiente vence al cierre del mes siguiente
  // al ultimo mes cubierto (ej. cubierto hasta diciembre -> enero vence el 28 de febrero).
  const mesVencimiento = sumarMeses(c.pagado_hasta, c.cobro_vencido ? 2 : 1);
  const ultimoDiaDelMes = new Date(mesVencimiento.getFullYear(), mesVencimiento.getMonth() + 1, 0).getDate();
  const diaVencimiento = Math.min(diaCobro, ultimoDiaDelMes);
  const fechaVencimiento = `${aISODia1(mesVencimiento).slice(0, 7)}-${String(diaVencimiento).padStart(2, '0')}`;

  return {
    ...c,
    monto,
    saldo,                      // dinero pagado a cuenta (aun no completa un bloque)
    meses_debe: debe,           // meses vencidos reales (urgencia / color)
    meses_a_pagar: mesesAPagar, // meses que cubre la regularizacion (para listar en el mensaje)
    deuda_bruta: deudaBruta,    // deuda por cobertura, antes de descontar saldo
    deuda,                      // deuda neta (lo que realmente falta pagar)
    estado: estado(debe),
    meses_cobertura: mesesCobertura(c.pagado_hasta, hoy),
    fecha_vencimiento: fechaVencimiento,
    fecha_vencimiento_label: `${diaVencimiento} de ${MESES[mesVencimiento.getMonth()]} de ${mesVencimiento.getFullYear()}`,
    // Alias legado: representa la fecha de vencimiento, no el ultimo dia cubierto.
    pagado_hasta_label: `${diaVencimiento} de ${etiquetaMes(mesVencimiento)}`,
  };
}
