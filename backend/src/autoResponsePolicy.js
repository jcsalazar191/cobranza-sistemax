export function interesNegocio(s) {
  return /sysfarma|botica|farmacia|boticario|drogu?eria|sistema|software|demo|cotiza|precio|configur|funcion|stock|inventario|sunat|digemid|lote|vencimiento|sucursal|compras|ventas/i
    .test(String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, ''));
}
