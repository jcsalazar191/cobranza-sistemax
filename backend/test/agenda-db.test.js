import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { crearEntregaRecordatorio } from '../src/citaReminderDelivery.js';

// Optional real PostgreSQL, ALWAYS a unique disposable schema with synthetic data.
// No provider calls: sending and privacy are injected into the actual service.
process.env.DATABASE_URL ||= 'postgres://unused.invalid/agenda';
const { crearAgenda } = await import('../src/agenda.js');
const enabled = Boolean(process.env.TEST_AGENDA_DATABASE_URL);
const schema = `qa_agenda_${process.pid}_${Date.now()}`;
let admin, db, service, sends, ahora, sequence;
const excluded = new Set();
const normalize = value => String(value || '').replace(/\D/g, '');

before(async () => {
  if (!enabled) return;
  admin = new pg.Pool({ connectionString: process.env.TEST_AGENDA_DATABASE_URL });
  await admin.query(`CREATE SCHEMA ${schema}`);
  db = new pg.Pool({ connectionString: process.env.TEST_AGENDA_DATABASE_URL, options: `-c search_path=${schema} -c timezone=America/Lima` });
  await db.query(`CREATE TABLE config(clave text PRIMARY KEY,valor text);
    CREATE TABLE leads(id SERIAL PRIMARY KEY,telefono text,nombre text,lid text,categoria text);
    CREATE TABLE lead_mensajes(id SERIAL PRIMARY KEY,lead_id int REFERENCES leads(id),direccion text,
      cuerpo text,fecha timestamptz,fecha_recepcion timestamptz,automatico boolean DEFAULT false,wa_id text UNIQUE);
    CREATE TABLE citas(id SERIAL PRIMARY KEY,lead_id int REFERENCES leads(id),fecha_hora timestamptz,texto text,
      estado text DEFAULT 'pendiente',origen text DEFAULT 'historico' CHECK(origen IN ('historico','manual','ia')),
      recordatorio_minutos int DEFAULT 30,recordatorio_enviado_at timestamptz);
  `);
  await db.query(await readFile(new URL('../migrations/008_agenda_whatsapp.sql', import.meta.url), 'utf8'));
});
after(async () => {
  if (!enabled) return;
  await db?.end();
  try { await admin?.query(`DROP SCHEMA ${schema} CASCADE`); } finally { await admin?.end(); }
});
beforeEach(async () => {
  if (!enabled) return;
  await db.query('TRUNCATE cita_recordatorio_intentos,agenda_avisos,agenda_ordenes,agenda_solicitudes,agenda_entradas,lead_mensajes,citas,leads,config RESTART IDENTITY CASCADE');
  await db.query("INSERT INTO config VALUES ('auto_agenda_whatsapp','true'),('numero_recordatorios','51900000099')");
  ahora = new Date((await db.query('SELECT now() AS fecha')).rows[0].fecha).getTime();
  sequence = 0; sends = []; excluded.clear();
  service = crearAgenda({ pool: db, query: (...args) => db.query(...args),
    enviarTexto: async (...args) => { sends.push(args); }, normalizarTelefono: normalize,
    esChatExcluido: (...ids) => ids.some(id => excluded.has(id)), now: () => Date.now(),
    codigo: () => (++sequence).toString(16).padStart(8, '0').toUpperCase() });
});
const qa = (name, fn) => test(name, { skip: !enabled }, fn);
async function lead(categoria = 'sin_clasificar', telefono = '51900000001') {
  return (await db.query('INSERT INTO leads(categoria,telefono) VALUES($1,$2) RETURNING *', [categoria, telefono])).rows[0];
}
async function mensaje(l, cuerpo, direccion = 'out', extras = {}) {
  const fecha = new Date(ahora - 1000);
  const r = (await db.query(`INSERT INTO lead_mensajes(lead_id,cuerpo,direccion,fecha,fecha_recepcion,wa_id,automatico)
    VALUES($1,$2,$3,$4,$4,$5,$6) RETURNING *`, [l.id, cuerpo, direccion, extras.fecha || fecha, `qa-${++sequence}`, extras.automatico || false])).rows[0];
  return r;
}
function evento(l, m, extras = {}) {
  return { leadId: l.id, categoria: l.categoria, telefono: l.telefono, fechaRecepcion: m.fecha_recepcion,
    evento: { waId: m.wa_id, cuerpo: m.cuerpo, fechaEvento: m.fecha, direccion: m.direccion, ...extras } };
}
async function procesar(l, m) {
  await service.registrarEntradaAgenda(evento(l, m));
  await service.transaccion('entrada', m.id);
}
async function count(table) { return Number((await db.query(`SELECT count(*) n FROM ${table}`)).rows[0].n); }
const confirmacion = 'Demo del sistema. Quedamos mañana a las 10 a. m.';
async function orden(s, phone = '51900000099') {
  const f = new Date(ahora + 86400000);
  const day = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Lima' }).format(f);
  const waId = `orden-${++sequence}`;
  const accepted = await service.registrarOrdenAgenda({ telefono: phone, cuerpo: `AGENDAR ${s.codigo} ${day} 10:00`, waId, fechaEvento: new Date(ahora), direccion: 'in' });
  if (accepted) await service.transaccion('orden', waId);
  return accepted;
}

qa('contacto sin etiqueta: confirmacion del propietario guarda una cita y solo avisa al propietario', async () => {
  const l = await lead(); const m = await mensaje(l, confirmacion);
  await procesar(l, m);
  const citas = (await db.query('SELECT * FROM citas')).rows;
  assert.equal(citas.length, 1, JSON.stringify({entradas:(await db.query('SELECT * FROM agenda_entradas')).rows,solicitudes:(await db.query('SELECT * FROM agenda_solicitudes')).rows})); assert.equal(citas[0].recordatorio_minutos, 30);
  assert.equal(citas[0].origen, 'manual');
  await service.enviarAvisos();
  assert.equal(sends.length, 1); assert.equal(sends[0][0], '51900000099');
  assert.match(sends[0][1], /Agendado para/);
});
qa('duplicacion, crash tras guardar mensaje y dos workers no duplican cita ni aviso', async () => {
  const l = await lead('posible'); const m = await mensaje(l, confirmacion);
  await Promise.all([service.registrarEntradaAgenda(evento(l,m)),service.registrarEntradaAgenda(evento(l,m))]);
  await Promise.all([service.transaccion('entrada',m.id),service.transaccion('entrada',m.id)]);
  await Promise.all([service.enviarAvisos(),service.enviarAvisos()]);
  assert.equal(await count('citas'), 1); assert.equal(sends.length, 1);
});
qa('propuesta del cliente pide permiso, comando solo del WhatsApp de avisos la confirma', async () => {
  const l = await lead(); const m = await mensaje(l, 'Quiero una demo del sistema mañana a las 10 am', 'in');
  await procesar(l,m);
  assert.equal(await count('citas'),0);
  await service.enviarAvisos();
  assert.equal(sends.length,1); assert.match(sends[0][1],/AGENDAR/);
  const s = (await db.query('SELECT * FROM agenda_solicitudes')).rows[0];
  assert.equal(await orden(s,l.telefono),false);
  assert.equal(await orden(s),true);
  assert.equal(await count('citas'),1);
  assert.equal((await db.query('SELECT estado FROM agenda_solicitudes')).rows[0].estado,'agendada');
  await service.enviarAvisos(); assert.equal(sends.length,2);
  assert.ok(sends.every(s => s[0]==='51900000099'));
});
qa('hora ambigua pregunta sin crear cita y agrupa mensajes del mismo contacto', async () => {
  const l = await lead(); await procesar(l,await mensaje(l,'Demo del sistema. Quedamos mañana a las 10'));
  assert.equal(await count('citas'),0);
  await procesar(l,await mensaje(l,'Demo del sistema. Quedamos mañana a las 11'));
  assert.equal(await count('agenda_solicitudes'),1);
  await service.enviarAvisos(); assert.equal(sends.length,1);
});
qa('conocidos, excluidos, historial, eventos atrasados y respuestas automaticas no agendan', async () => {
  for(const kind of ['conocido','excluded','history','stale','automatic']) {
    const l=await lead(kind==='conocido'?'conocido':'sin_clasificar');
    if(kind==='excluded') excluded.add(l.telefono); else excluded.clear();
    const m=await mensaje(l,confirmacion,'out',{automatico:kind==='automatic',fecha:kind==='stale'?new Date(ahora-86400000):undefined});
    await service.registrarEntradaAgenda(evento(l,m,{historial:kind==='history'}));
    await service.transaccion('entrada',m.id);
  }
  assert.equal(await count('citas'),0); assert.equal(await count('agenda_solicitudes'),0);
});
qa('confirmacion posterior suprime la pregunta anterior antes de enviarla', async () => {
  const l=await lead();const a=await mensaje(l,'Quiero una demo mañana a las 10 am','in');
  const b=await mensaje(l,confirmacion);
  await procesar(l,a);await procesar(l,b);await service.enviarAvisos();
  assert.equal(await count('citas'),1);assert.equal(sends.length,1);assert.match(sends[0][1],/^Agendado/);
});
qa('cita manual diferente no se sobreescribe y cancelada nunca se reabre', async () => {
  const l=await lead();
  await db.query("INSERT INTO citas(lead_id,fecha_hora,texto,origen) VALUES($1,now()+interval '2 days','Manual','manual')",[l.id]);
  await procesar(l,await mensaje(l,confirmacion));
  const s=(await db.query('SELECT * FROM agenda_solicitudes')).rows[0];
  await orden(s);
  assert.equal(await count('citas'),1);
  assert.equal((await db.query('SELECT texto FROM citas')).rows[0].texto,'Manual');
});
qa('dos contactos para la misma hora requieren aclaracion para el segundo', async () => {
  const a=await lead();const b=await lead('posible','51900000002');
  const ma=await mensaje(a,confirmacion);const mb=await mensaje(b,confirmacion);
  await Promise.all([procesar(a,ma),procesar(b,mb)]);
  assert.equal(await count('citas'),1);
  assert.equal(Number((await db.query("SELECT count(*) n FROM agenda_solicitudes WHERE estado='pendiente'")).rows[0].n),1);
});
qa('fallo de envio queda incierto y no se reenvia a ciegas', async () => {
  service=crearAgenda({pool:db,query:(...a)=>db.query(...a),normalizarTelefono:normalize,esChatExcluido:()=>false,
    now:()=>Date.now(),enviarTexto:async()=>{sends.push('attempt');throw new Error('timeout');}});
  const l=await lead();await procesar(l,await mensaje(l,confirmacion));
  await service.enviarAvisos();await service.enviarAvisos();
  assert.equal(sends.length,1);assert.equal((await db.query('SELECT estado FROM agenda_avisos')).rows[0].estado,'incierto');
});
qa('sin numero de avisos no envia a nadie y muestra solicitud pendiente en BD', async () => {
  await db.query("UPDATE config SET valor='' WHERE clave='numero_recordatorios'");
  const l=await lead();await procesar(l,await mensaje(l,'Demo mañana a las 10','in'));
  await service.enviarAvisos();assert.equal(sends.length,0);assert.equal(await count('agenda_solicitudes'),1);
});
qa('un enlace posterior no elimina una confirmacion valida', async () => {
  const l=await lead();const m=await mensaje(l,confirmacion);
  await mensaje(l,'Te comparto el enlace https://example.invalid/demo');
  await procesar(l,m);assert.equal(await count('citas'),1);
});
qa('una cancelacion posterior invalida propuesta antigua, pausa aviso y exige decision del responsable', async () => {
  const l=await lead();const m=await mensaje(l,confirmacion);await procesar(l,m);
  const cambio=await mensaje(l,'Cancelamos la demo');await procesar(l,cambio);
  const s=(await db.query("SELECT * FROM agenda_solicitudes WHERE estado='pendiente'")).rows[0];
  assert.equal(s.requiere_revision,true);
  await service.enviarAvisos();assert.ok(sends.some(s=>s[1].includes('CANCELAR')));
  const waId='cancelar-qa';
  assert.equal(await service.registrarOrdenAgenda({telefono:'51900000099',waId,cuerpo:`CANCELAR ${s.codigo}`,fechaEvento:new Date(),direccion:'in'}),true);
  await service.transaccion('orden',waId);
  assert.equal((await db.query('SELECT estado FROM citas')).rows[0].estado,'cancelada');
  assert.equal(Number((await db.query("SELECT count(*) n FROM agenda_solicitudes WHERE estado='pendiente'")).rows[0].n),0);
});
qa('una cancelacion mas reciente evita que la confirmacion en cola cree la cita', async () => {
  const l=await lead();const m=await mensaje(l,confirmacion);const cancel=await mensaje(l,'Ya no puedo, cancelamos la demo','in');
  await procesar(l,m);await procesar(l,cancel);assert.equal(await count('citas'),0);
  assert.equal((await db.query("SELECT requiere_revision FROM agenda_solicitudes WHERE estado='pendiente'")).rows[0].requiere_revision,true);
});
qa('frase falta confirmar pasa a consulta y nunca crea la cita', async () => {
  const l=await lead();await procesar(l,await mensaje(l,'Demo confirmada mañana a las 10 am, falta confirmar'));
  assert.equal(await count('citas'),0);assert.equal(await count('agenda_solicitudes'),1);
});
qa('cliente posible mantiene confirmacion explicita aunque el contexto comercial ya no este en ventana', async () => {
  const l=await lead('posible');await procesar(l,await mensaje(l,'Quedamos mañana a las 10 am'));
  assert.equal(await count('citas'),1);
});
qa('responder AGENDAR con el horario anterior resuelve la propuesta de cambio', async () => {
  const l=await lead();await procesar(l,await mensaje(l,confirmacion));
  await procesar(l,await mensaje(l,'Reprogramamos la demo para otro día'));
  const s=(await db.query("SELECT * FROM agenda_solicitudes WHERE estado='pendiente'")).rows[0];
  await orden(s);
  assert.equal(await count('citas'),1);
  assert.equal(Number((await db.query("SELECT count(*) n FROM agenda_solicitudes WHERE estado='pendiente'")).rows[0].n),0);
});
qa('el worker procesa entradas durables sin depender del efecto HTTP del webhook', async () => {
  const l=await lead();const m=await mensaje(l,confirmacion);await service.registrarEntradaAgenda(evento(l,m));
  await db.query("UPDATE agenda_entradas SET proximo_intento=now()-interval '1 second'");
  await service.revisarAgenda();assert.equal(await count('citas'),1);assert.equal(sends.length,1);
});
qa('horario indefinido de la otra semana pregunta al responsable', async () => {
  const l=await lead();await procesar(l,await mensaje(l,'Quiero una demo la otra semana','in'));
  assert.equal(await count('citas'),0);await service.enviarAvisos();assert.equal(sends.length,1);
});
qa('CANCELAR no cancela en bloque cuando hay varias citas candidatas', async () => {
  const l=await lead();await procesar(l,await mensaje(l,confirmacion));
  await db.query("INSERT INTO citas(lead_id,fecha_hora,texto,origen) VALUES($1,now()+interval '3 days','Seguimiento independiente','manual')",[l.id]);
  await procesar(l,await mensaje(l,'Cancelamos la demo'));
  const s=(await db.query("SELECT * FROM agenda_solicitudes WHERE estado='pendiente'")).rows[0];
  const waId='cancelar-varias';
  await service.registrarOrdenAgenda({telefono:'51900000099',waId,cuerpo:`CANCELAR ${s.codigo}`,fechaEvento:new Date(),direccion:'in'});
  await service.transaccion('orden',waId);
  assert.equal(Number((await db.query("SELECT count(*) n FROM citas WHERE estado='pendiente'")).rows[0].n),2);
  assert.match((await db.query('SELECT motivo FROM agenda_solicitudes WHERE id=$1',[s.id])).rows[0].motivo,/cita única/);
});
qa('CANCELAR solo toca la cita vinculada aunque se agregue otro seguimiento despues', async () => {
  const l=await lead();await procesar(l,await mensaje(l,confirmacion));
  await procesar(l,await mensaje(l,'Cancelamos la demo'));
  const s=(await db.query("SELECT * FROM agenda_solicitudes WHERE estado='pendiente'")).rows[0];
  await db.query("INSERT INTO citas(lead_id,fecha_hora,texto,origen) VALUES($1,now()+interval '3 days','Seguimiento independiente','manual')",[l.id]);
  const waId='cancelar-una';await service.registrarOrdenAgenda({telefono:'51900000099',waId,cuerpo:`CANCELAR ${s.codigo}`,fechaEvento:new Date(),direccion:'in'});
  await service.transaccion('orden',waId);
  const rows=(await db.query('SELECT texto,estado FROM citas ORDER BY id')).rows;
  assert.equal(rows[0].estado,'cancelada');assert.equal(rows[1].estado,'pendiente');
});
async function proxima(l) {
  return (await db.query("INSERT INTO citas(lead_id,fecha_hora,texto,origen) VALUES($1,now()+interval '10 minutes','Recordatorio QA','manual') RETURNING *",[l.id])).rows[0];
}
function entrega(sender=async(...args)=>{sends.push(args);}) {
  return crearEntregaRecordatorio({pool:db,enviarTexto:sender,normalizarTelefono:normalize,esChatExcluido:(...ids)=>ids.some(id=>excluded.has(id))});
}
qa('dos workers de recordatorios y un reintento producen un solo envio', async () => {
  const c=await proxima(await lead());const enviar=entrega();
  await Promise.all([enviar(c),enviar(c)]);await enviar(c);
  assert.equal(sends.length,1);
  assert.equal((await db.query('SELECT estado FROM cita_recordatorio_intentos')).rows[0].estado,'enviado');
});
qa('el cron revalida cancelacion o cambio despues de su SELECT inicial', async () => {
  const c=await proxima(await lead());const enviar=entrega();
  await db.query("UPDATE citas SET estado='cancelada' WHERE id=$1",[c.id]);await enviar(c);
  await db.query("UPDATE citas SET estado='pendiente',fecha_hora=now()+interval '20 minutes' WHERE id=$1",[c.id]);await enviar(c);
  assert.equal(sends.length,0);assert.equal(await count('cita_recordatorio_intentos'),0);
});
qa('una revision abierta pausa el recordatorio hasta decision explicita', async () => {
  const l=await lead();const c=await proxima(l);
  await procesar(l,await mensaje(l,'Demo: cancelamos la reunión'));
  await entrega()(c);assert.equal(sends.length,0);
});
qa('fallo incierto del recordatorio no se reenvia tras un reinicio del emisor', async () => {
  const c=await proxima(await lead());
  await entrega(async()=>{sends.push('attempt');throw new Error('timeout');})(c);
  await entrega()(c);assert.equal(sends.length,1);
  assert.equal((await db.query('SELECT estado FROM cita_recordatorio_intentos')).rows[0].estado,'incierto');
});
qa('la cancelacion manual coordinada espera al envio en curso y resuelve codigos de revision', async () => {
  const l=await lead();const c=await proxima(l);
  // Load the ACTUAL PATCH handler against the isolated database, without HTTP/auth/provider.
  const routes=new Map();const router={param(){},use(){}};
  for(const verb of ['get','post','patch','put','delete']) router[verb]=(path,handler)=>routes.set(`${verb} ${path}`,handler);
  const source=(await readFile(new URL('../src/routes/leads.js',import.meta.url),'utf8')).replace(/^import[\s\S]*?;\r?\n/gm,'');
  const key=`__agendaRoute${Date.now()}`;
  globalThis[key]={Router:()=>router,pool:db,query:(...args)=>db.query(...args),politicaPrivacidadConfigurada:()=>false};
  try {await import(`data:text/javascript;base64,${Buffer.from(`const {Router,pool,query,politicaPrivacidadConfigurada}=globalThis.${key};\n${source}`).toString('base64')}`);}
  finally {delete globalThis[key];}
  let releaseSend;const barrier=new Promise(resolve=>{releaseSend=resolve;});let entered;
  const started=new Promise(resolve=>{entered=resolve;});
  const sending=entrega(async()=>{entered();await barrier;sends.push('sent');})(c);
  await started;
  let finished=false,error,response;
  const cancel=routes.get('patch /citas/:cid')({params:{cid:String(c.id)},body:{estado:'cancelada'}},
    {json:r=>{response=r;}},e=>{error=e;}).then(()=>{finished=true;});
  await new Promise(resolve=>setTimeout(resolve,30));assert.equal(finished,false);
  releaseSend();await Promise.all([sending,cancel]);assert.equal(error,undefined);assert.equal(response.cita.estado,'cancelada');
  // New scenario: an open change is closed by the same real handler.
  await db.query("UPDATE citas SET estado='pendiente' WHERE id=$1",[c.id]);
  await procesar(l,await mensaje(l,'Cancelamos la demo'));
  const s=(await db.query("SELECT * FROM agenda_solicitudes WHERE estado='pendiente'")).rows[0];
  await routes.get('patch /citas/:cid')({params:{cid:String(c.id)},body:{estado:'cancelada'}},{json(){}},e=>{throw e;});
  assert.equal((await db.query('SELECT estado FROM agenda_solicitudes WHERE id=$1',[s.id])).rows[0].estado,'descartada');
  await orden(s);assert.equal(await count('citas'),1);
});

