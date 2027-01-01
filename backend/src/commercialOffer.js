// Fuente comercial confirmada. Modulo puro: sin BD, proveedores ni envios.
export const OFERTA_COMERCIAL = Object.freeze({
  mensual: 69, anual: 690, mesesAnual: 12,
  sucursalMensual: 20, sucursalAnual: 200,
  local: 999, mesesSoporteLocal: 12, renovacionSoporteLocal: 250,
  migracionMensual: 120,
  alcanceMigracion: 'productos, precios, stock, lotes y vencimientos',
  soporte: '8 a. m. a 8 p. m., hora de Peru',
  demo: 'Se coordina una reunion de demostracion y despues se entregan credenciales de acceso.',
  implementacion: 'La implementacion se coordina segun el caso; no hay un plazo fijo confirmado.',
});

// Apertura deliberadamente fija. El webhook puede usarla sin invocar IA.
export function mensajePrimerContacto() {
  return 'Hola, gracias por contactar a SysFarma. ¿Como se llama y en que ciudad esta su farmacia o botica?';
}

// Devuelve soles enteros. Mantiene calcularPrecio(2) === 89 (mensual).
// No existe una tarifa confirmada para varias sucursales en instalacion local.
export function calcularPrecio(sucursales = 1, modalidad = 'mensual') {
  if (!Number.isSafeInteger(sucursales) || sucursales < 1) {
    throw new RangeError('sucursales debe ser un entero positivo seguro.');
  }
  if (!['mensual', 'anual', 'local'].includes(modalidad)) {
    throw new RangeError('modalidad debe ser mensual, anual o local.');
  }
  if (modalidad === 'local' && sucursales !== 1) {
    throw new RangeError('La instalacion local con varias sucursales requiere cotizacion del asesor.');
  }
  const o = OFERTA_COMERCIAL;
  const precio = modalidad === 'local' ? o.local
    : modalidad === 'anual' ? o.anual + (sucursales - 1) * o.sucursalAnual
      : o.mensual + (sucursales - 1) * o.sucursalMensual;
  if (!Number.isSafeInteger(precio)) throw new RangeError('El precio excede el rango de enteros seguros.');
  return precio;
}

export function textoOfertaComercial() {
  const o = OFERTA_COMERCIAL;
  return `OFERTA COMERCIAL CONFIRMADA (IGV incluido):
- Nube mensual: S/ ${o.mensual}/mes, una sucursal. Cada sucursal adicional S/ ${o.sucursalMensual}/mes.
- Nube anual: S/ ${o.anual} por ${o.mesesAnual} meses, una sucursal. Cada sucursal adicional S/ ${o.sucursalAnual} por ${o.mesesAnual} meses.
- Instalacion local Windows: S/ ${o.local}, pago unico. Incluye ${o.mesesSoporteLocal} meses de soporte; renovacion opcional S/ ${o.renovacionSoporteLocal}/anio. Varias sucursales en local requieren cotizacion del asesor.
- Migracion: S/ ${o.migracionMensual} con mensual; incluida con anual y local. Exclusivamente ${o.alcanceMigracion}. No incluye clientes, proveedores ni ventas anteriores.
- Soporte: ${o.soporte}. Los dias de atencion y el plazo de respuesta deben confirmarse con el asesor.
- ${o.implementacion}
- Demo: ${o.demo}
- La modalidad nube requiere internet. No ofrecer funcionamiento de la nube sin conexion.
- No prometer descuentos, precios regulares comparativos, resultados numericos ni condiciones no confirmadas. Esta oferta prevalece sobre ejemplos o mensajes historicos.`;
}
