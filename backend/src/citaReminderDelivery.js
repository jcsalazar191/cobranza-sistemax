// Coordinate the actual send with agenda changes and manual appointment edits.
// The durable reservation survives a process crash; uncertain sends aren't repeated.
export function crearEntregaRecordatorio({ pool, enviarTexto, esChatExcluido, normalizarTelefono }) {
  return async function entregar(candidato) {
    const db = await pool.connect();
    let locked = false, discard = false;
    try {
      const lock = await db.query('SELECT pg_try_advisory_lock(291232,$1::int) AS locked', [candidato.lead_id]);
      locked = lock.rows[0]?.locked === true;
      if (!locked) return;
      const { rows } = await db.query(`SELECT c.*,l.nombre,l.telefono,l.lid FROM citas c JOIN leads l ON l.id=c.lead_id
        WHERE c.id=$1 AND c.estado='pendiente' AND c.recordatorio_enviado_at IS NULL
        AND c.fecha_hora>now() AND c.fecha_hora<=now()+c.recordatorio_minutos*interval '1 minute'
        AND NOT EXISTS(SELECT 1 FROM agenda_solicitudes s WHERE s.lead_id=c.lead_id
          AND s.estado='pendiente' AND s.requiere_revision)`, [candidato.id]);
      const c = rows[0];
      if (!c || new Date(c.fecha_hora).getTime() !== new Date(candidato.fecha_hora).getTime()
        || esChatExcluido(c.telefono,c.lid)) return;
      const cfg = await db.query("SELECT valor FROM config WHERE clave='numero_recordatorios'");
      const numero = normalizarTelefono(cfg.rows[0]?.valor || '');
      if (!numero || esChatExcluido(numero)) return;
      const reservado = await db.query(`INSERT INTO cita_recordatorio_intentos(cita_id,fecha_hora,estado)
        VALUES($1,$2,'enviando') ON CONFLICT DO NOTHING RETURNING cita_id`, [c.id,c.fecha_hora]);
      if (!reservado.rows.length) return;
      const fecha = new Date(c.fecha_hora).toLocaleString('es-PE', {
        day:'numeric',month:'long',hour:'numeric',minute:'2-digit',hour12:true,timeZone:'America/Lima',
      });
      try {
        const contacto = c.nombre || c.telefono || c.lid || 'contacto sin nombre';
        const telefonoTexto = c.telefono ? `\n+${c.telefono}` : '';
        await enviarTexto(numero,`Recordatorio: ${c.texto} con ${contacto}, ${fecha} (PerÃº).${telefonoTexto}`);
        await db.query("UPDATE cita_recordatorio_intentos SET estado='enviado' WHERE cita_id=$1 AND fecha_hora=$2",[c.id,c.fecha_hora]);
        await db.query("UPDATE citas SET recordatorio_enviado_at=now() WHERE id=$1 AND fecha_hora=$2 AND estado='pendiente'",[c.id,c.fecha_hora]);
      } catch {
        await db.query("UPDATE cita_recordatorio_intentos SET estado='incierto' WHERE cita_id=$1 AND fecha_hora=$2",[c.id,c.fecha_hora]);
        console.error('[recordatorio-cita] envio_sin_confirmacion');
      }
    } finally {
      if (locked) {
        try { await db.query('SELECT pg_advisory_unlock(291232,$1::int)',[candidato.lead_id]); }
        catch { db.release(true); discard=true; }
      }
      if (!discard) db.release();
    }
  };
}
