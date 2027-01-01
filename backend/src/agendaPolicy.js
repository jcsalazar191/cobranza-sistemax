// Política pura: sin BD, red, LLM, locale ni zona horaria del proceso.
const DIA_MS = 86_400_000;
const LIMA_MS = -5 * 3_600_000;
const DIAS = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado'];
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

export function textoAgenda(s) {
  return typeof s === 'string' ? s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim() : '';
}

function esTentativo(s) {
  // Un «sí» afirmativo no es el «si» condicional, aun tras normalizar acentos.
  const t = textoAgenda(typeof s === 'string' ? s.normalize('NFC').replace(/(?<!\p{L})sí(?!\p{L})/giu, 'afirmativo') : s);
  // Una apertura «confirmada» no anula una condición posterior. Detectar
  // expresiones explícitas, no palabras sueltas como «falta» o «avise».
  const faltaConfirmacion = /\bfalt(?:a|an|aba|aban|o|aron|ara|aran|aria|arian|e|en|ase|asen)\s+(?:(?:aun|todavia|por|la|tu|su|una|nuestra)\s+)*(?:confirmar(?:(?:me|te|se|nos|os|le|les)?(?:lo|la|los|las)?)?|confirmacion(?:es)?|que)\b/.test(t);
  const condicionExplicita = /\b(?:excepto que|si no|solo si|siempre cuando)\b/.test(t);
  const confirmacionFutura = /\b(?:cuando|hasta que|en cuanto)\s+(?:(?:yo|tu|usted|ustedes|el|ella|nosotros|ellos|ellas|me|te|le|nos|lo|la|se)\s+)*confirm(?:e|es|emos|en|ara|aras|aramos|aran|ase|ases|asemos|asen)\b/.test(t);
  if (faltaConfirmacion || condicionExplicita || confirmacionFutura) return true;
  return /[?¿]|\b(no|nunca|jamas|ni|tampoco|sin|si|quizas|quiza|tal vez|ojala|depende|pendiente|posible|posiblemente|probablemente|tentativ[oa])\b|\b(podri\w*|podemos|podras|puedes|puede|seria\w*|estaria\w*|habria\w*|tendria\w*|deberia\w*|quisiera\w*|hubiera\w*|gustaria\w*|confirmari\w*|agendari\w*|quedari\w*|cancel\w*|anul\w*|reprogram\w*|pospon\w*|posterg\w*|suspend\w*)\b|\b(por confirmar|a confirmar|para confirmar|por favor confirmar|por definir|por coordinar|sujeto a|en caso|siempre que|salvo que|a menos que|siempre y cuando|ya paso|ya fue|se realizo)\b/.test(t);
}

export function esConfirmacionAgenda(s) {
  const t = textoAgenda(s);
  return !esTentativo(s) && !/\bquedamos\s+(atentos|pendientes|en contacto|a la espera)\b/.test(t) && /\b(agendad[oa]\s+para|quedamos|confirmad[oa])\b/.test(t);
}

export function esInteresAgenda(s) {
  const t = textoAgenda(s);
  if (/\b(medic[oa]|medica|medico|dentista|odontolog\w*|hospital|paciente|romantica|familiar|cumpleanos|videojuego)\b/.test(t)) return false;
  const evento = /\b(demo|demostracion|reunion|cita|instalacion)\b/.test(t);
  const comercial = /\b(demo|demostracion|comercial|ventas|vendedor|negocio|cliente|cotizacion|sistema|software|sysfarma|producto|servicio|proveedor|licencia)\b/.test(t);
  return evento && comercial && !/\b(no|nunca|tampoco)\b|\b(cancel\w*|anul\w*)\b/.test(t);
}

function fechaValida(y, m, d) {
  if (!Number.isInteger(y) || y < 1000 || y > 9999 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const ms = Date.UTC(y, m - 1, d);
  const f = new Date(ms);
  return f.getUTCFullYear() === y && f.getUTCMonth() === m - 1 && f.getUTCDate() === d ? ms : null;
}

function fechaLocal(ms) {
  const d = new Date(ms + LIMA_MS);
  return fechaValida(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

function isoLocal(dia, h, m) {
  return `${new Date(dia).toISOString().slice(0, 10)}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00-05:00`;
}

function timestampMensaje(valor) {
  if (valor instanceof Date) return Number.isFinite(valor.getTime()) ? valor.getTime() : null;
  // Números en milisegundos Unix. No adivinar unidades de timestamps.
  if (typeof valor === 'number') return Number.isFinite(valor) && Number.isFinite(new Date(valor).getTime()) ? valor : null;
  if (typeof valor !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.exec(valor);
  if (!m || fechaValida(+m[1], +m[2], +m[3]) === null || +m[4] > 23 || +m[5] > 59 || +(m[6] || 0) > 59) return null;
  if (m[7] !== 'Z' && (+m[7].slice(1, 3) > 23 || +m[7].slice(4) > 59)) return null;
  const ms = Date.parse(valor);
  return Number.isFinite(ms) ? ms : null;
}

const fallo = (motivo) => ({ fechaISO: null, motivo });

/**
 * fechaMensaje: Date, milisegundos Unix o ISO con offset explícito.
 * Sin año se usa el año del mensaje; un día semanal solo usa la próxima
 * ocurrencia (incluido hoy). Nunca se desplaza al próximo año/semana para
 * rescatar una hora pasada. Duplicados y alternativas requieren comando manual.
 */
export function extraerHorario(s, fechaMensaje, ahoraMs = Date.now()) {
  const t = textoAgenda(s);
  if (!t) return fallo('Texto vacío o inválido.');
  const origen = timestampMensaje(fechaMensaje);
  if (origen === null || typeof ahoraMs !== 'number' || !Number.isFinite(ahoraMs) || fechaLocal(ahoraMs) === null || fechaLocal(origen) === null) {
    return fallo('Timestamp del mensaje o reloj inválido; se requiere zona horaria explícita.');
  }
  if (esTentativo(s)) return fallo('Texto negado, interrogativo, condicional, cancelado o sin confirmar.');
  if (/\b(utc|gmt|zona horaria|hora de|horario de)\b|[+-]\d{2}:\d{2}|\b\d{4}-\d{2}-\d{2}t/.test(t)) {
    return fallo('Zona horaria o timestamp dentro del texto no admitido; usar horario de Lima.');
  }
  // No interpretar parcialmente rangos, recurrencias ni unidades que no soportamos.
  if (/\b(cada|todos los|todas las|proxima semana|semana que viene|proximo mes|mes que viene|dentro de|en \d+ dias|mediodia|medianoche|temprano|madrugada|aproximadamente|alrededor|mas tarde|mas o menos|a partir|antes de|despues de|hasta)\b|\b(entre|desde)\s+(?:las?\s+)?\d|\b\d+\s*(?:y media|y cuarto|menos cuarto)\b/.test(t)) {
    return fallo('Rango, recurrencia o expresión incompleta no admitida; indicar fecha y hora exactas.');
  }

  const base = fechaLocal(origen);
  const anio = new Date(base).getUTCFullYear();
  let resto = t;
  const fechas = [];
  let fechaInvalida = false;
  const recoger = (regex, convertir) => {
    resto = resto.replace(regex, (...args) => {
      const valor = convertir(args);
      if (valor === undefined) return args[0];
      if (valor === null) fechaInvalida = true;
      fechas.push(valor);
      return ' '.repeat(args[0].length);
    });
  };
  recoger(/\b(\d{4})-(\d{2})-(\d{2})\b/g, (m) => fechaValida(+m[1], +m[2], +m[3]));
  recoger(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?\b/g, (m) => fechaValida(m[3] ? +m[3] : anio, +m[2], +m[1]));
  const mesesPatron = [...MESES, 'setiembre'].join('|');
  recoger(new RegExp(`\\b(\\d{1,2})\\s+de\\s+(${mesesPatron})(?:\\s+(?:de[l]?\\s+)?(\\d{4}))?\\b`, 'g'), (m) => fechaValida(m[3] ? +m[3] : anio, m[2] === 'setiembre' ? 9 : MESES.indexOf(m[2]) + 1, +m[1]));
  recoger(/\b(pasado manana|hoy|manana)\b/g, (m) => {
    const indice = m[m.length - 2];
    const antes = resto.slice(0, indice);
    // «10 de la mañana» es período del reloj, no fecha relativa.
    if (m[1] === 'manana' && /(?:de|por|en)\s+la\s+$/.test(antes)) {
      return undefined;
    }
    return base + (m[1] === 'hoy' ? 0 : m[1] === 'manana' ? 1 : 2) * DIA_MS;
  });
  if (fechaInvalida) return fallo('Fecha imposible.');
  if (fechas.length > 1) return fallo('Múltiples fechas; confirmar una sola con AGENDAR.');
  const dias = [...resto.matchAll(/\b(domingo|lunes|martes|miercoles|jueves|viernes|sabado)\b/g)];
  if (dias.length > 1) return fallo('Múltiples días de semana; confirmar una sola fecha.');
  let dia = fechas[0];
  // A day number paired with a weekday ("sábado 2") is precise enough to
  // resolve the next matching date from the message timestamp. Never infer a
  // date from a bare number or from the current server date.
  let diaAnclado = null;
  if (dia === undefined && dias.length) {
    const ancla = new RegExp(`\\b${dias[0][1]}\\s+(\\d{1,2})\\b(?!\\s*(?::\\d{2}|a\\.?\\s*m\\.?|p\\.?\\s*m\\.?|horas?\\b|h\\b))`).exec(resto);
    if (ancla) {
      const numeroDia = Number(ancla[1]);
      const esperado = DIAS.indexOf(dias[0][1]);
      if (numeroDia < 1 || numeroDia > 31) return fallo('Fecha imposible.');
      const inicio = new Date(base);
      for (let offset = 0; offset <= 12; offset += 1) {
        const mesBase = new Date(Date.UTC(inicio.getUTCFullYear(), inicio.getUTCMonth() + offset, 1));
        const candidato = fechaValida(mesBase.getUTCFullYear(), mesBase.getUTCMonth() + 1, numeroDia);
        if (candidato !== null && candidato >= base && new Date(candidato).getUTCDay() === esperado) {
          dia = candidato;
          diaAnclado = ancla;
          break;
        }
      }
      if (dia === undefined) return fallo('No se pudo resolver el día indicado con ese día de semana.');
    }
  }
  if (dias.length) {
    const esperado = DIAS.indexOf(dias[0][1]);
    if (dia !== undefined && new Date(dia).getUTCDay() !== esperado) return fallo('Día de semana contradictorio con la fecha.');
    if (dia === undefined) dia = base + ((esperado - new Date(base).getUTCDay() + 7) % 7) * DIA_MS;
    if (diaAnclado) resto = resto.replace(diaAnclado[0], ' '.repeat(diaAnclado[0].length));
    resto = resto.replace(/\b(domingo|lunes|martes|miercoles|jueves|viernes|sabado)\b/g, ' ');
  }
  if (dia === undefined) return fallo('Falta una fecha explícita.');
  if (fechaLocal(dia - LIMA_MS) === null) return fallo('Fecha fuera del calendario admitido.');
  if (/\d\s*[-–—]\s*\d/.test(resto)) return fallo('Rango de horas no admitido.');

  // Extraer todas las horas para detectar alternativas; no elegir la primera.
  const horas = [];
  let sinHoras = resto;
  // Las fechas relativas ya están enmascaradas; «mañana» solo queda si forma
  // parte de «de/por/en la mañana». Una «mañana» relativa jamás es AM.
  const periodos = [...resto.matchAll(/\b(manana|tarde|noche)\b/g)].map((p) => p[1]);
  if (periodos.length > 1) return fallo('Múltiples períodos del reloj.');
  const periodo = periodos[0];
  const horaPatron = /\b(\d{1,2})(?::(\d{2}))?\s*(a\s*\.?\s*m\.?|p\s*\.?\s*m\.?|horas?\b|hrs?\b|h\b)?/g;
  for (const m of resto.matchAll(horaPatron)) {
    const antes = resto.slice(0, m.index);
    const despues = resto.slice(m.index + m[0].length);
    const marcador = m[3] ? m[3].replace(/[.\s]/g, '') : '';
    const contexto = /\ba\s+las?\s*$|\blas?\s*$/.test(antes) || /^(?:(?:de|por|en)\s+la\s+)?(?:manana|tarde|noche)\b/.test(despues);
    if (!contexto && m[2] === undefined && !marcador) continue;
    if (/[\d:/.+-]$/.test(antes) || /^[\d:/]/.test(despues) || ((marcador || /\d$/.test(m[0])) && /^\p{L}/u.test(despues)) || /^\s*(?:y|menos)\s+(?:\d|media\b|cuarto\b|cinco\b|diez\b|quince\b|veinte\b|treinta\b)/.test(despues)) return fallo('Hora incompleta o formato no admitido.');
    let h = +m[1];
    const min = +(m[2] || 0);
    if (h > 23 || min > 59 || ((marcador === 'am' || marcador === 'pm') && (h < 1 || h > 12))) return fallo('Hora imposible.');
    if (marcador === 'am' || marcador === 'pm') {
      h = h % 12 + (marcador === 'pm' ? 12 : 0);
    } else if (h >= 1 && h <= 12 && !marcador) {
      if (!periodo || (h === 12 && periodo === 'manana')) return fallo('Hora ambigua sin AM/PM ni período del reloj inequívoco.');
      h = h % 12 + (periodo === 'manana' ? 0 : 12);
    }
    if (periodo && (periodo === 'manana' ? h >= 12 : periodo === 'tarde' ? h < 12 || h >= 19 : h < 19)) return fallo('Hora contradictoria con el período del reloj.');
    horas.push([h, min]);
    sinHoras = sinHoras.slice(0, m.index) + ' '.repeat(m[0].length) + sinHoras.slice(m.index + m[0].length);
  }
  if (!horas.length) return fallo('Falta una hora explícita.');
  if (horas.length !== 1) return fallo('Múltiples horas; confirmar una sola con AGENDAR.');
  if (/\bo\b/.test(resto)) return fallo('Alternativas sin resolver; indicar una sola fecha y hora.');
  // Números residuales indican fechas/horas no reconocidas, no información para adivinar.
  if (/\d/.test(sinHoras)) return fallo('Número o fecha incompletos; usar AGENDAR con fecha y hora exactas.');
  const [h, min] = horas[0];
  const ms = dia - LIMA_MS + h * 3_600_000 + min * 60_000;
  if (ms <= origen || ms <= ahoraMs) return fallo('La fecha y hora ya pasaron respecto del mensaje o del reloj actual.');
  if (ms - origen > 366 * DIA_MS || ms - ahoraMs > 366 * DIA_MS) return fallo('La fecha supera el máximo de 366 días.');
  return { fechaISO: isoLocal(dia, h, min), motivo: 'Fecha y hora explícitas en Lima (-05:00).' };
}

// Contrato con agenda.js: conservar fecha legible y marcar 24h con «h» para
// que extraerHorario distinga un comando manual de una hora natural ambigua.
// La gramática no consulta el reloj; extraerHorario valida su vigencia.
export function parsearComandoAgenda(s) {
  if (typeof s !== 'string') return null;
  // CANCELAR autoriza cancelar la cita; DESCARTAR solo descarta la propuesta.
  // La identidad del dueño y el estado pendiente los valida la integración.
  const orden = /^(DESCARTAR|CANCELAR) ([A-F0-9]{8})$/.exec(s);
  if (orden && orden[0] === s) return { codigo: orden[2], accion: orden[1] === 'CANCELAR' ? 'cancelar' : 'descartar' };
  const m = /^AGENDAR ([A-F0-9]{8}) (\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2})$/.exec(s);
  if (!m || m[0] !== s) return null;
  const dia = fechaValida(+m[4], +m[3], +m[2]);
  if (dia === null || +m[5] > 23 || +m[6] > 59) return null;
  return { codigo: m[1], accion: 'agendar', horario: `${m[2]}/${m[3]}/${m[4]} a las ${m[5]}:${m[6]} h` };
}
