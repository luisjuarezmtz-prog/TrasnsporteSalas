// middleware/permisos.js - Autorizacion por rol en cada endpoint
//
// La sesion (middleware/sesion.js) resuelve QUIEN eres. Esto resuelve
// QUE puedes tocar. Antes el menu escondia los modulos que tu rol no
// tiene, pero la API no los bloqueaba: un usuario de mantenimiento no
// veia la nomina en pantalla, y aun asi podia pedirla por URL.
//
// COMO ESTA ARMADO
//
// Cada endpoint declara de que modulo(s) del menu depende, con las
// mismas MODULE_KEY que ya usan c_system_modules y la pantalla de
// Usuarios y Roles. Si el rol puede ver ALGUNO de esos modulos, pasa.
// Asi no hay dos sistemas de permisos que mantener en paralelo: quien
// administra roles desde la pantalla de siempre tambien esta decidiendo
// quien puede llamar que endpoint.
//
// LA TABLA NO SE ESCRIBIO A MANO. Se genero enumerando las rutas reales
// que Express tiene montadas y cruzandolas con los fetch() que hace cada
// pantalla del front, para que el modulo salga del uso real y no de una
// suposicion. Los casos que no siguen la regla llevan un comentario
// encima explicando por que.
//
// POR METODO, NO SOLO POR RUTA. Importa: GET /empleados es el catalogo
// que llena los combos de media aplicacion, pero POST /empleados da de
// alta a un empleado. Misma ruta, permisos distintos.
//
// QUE PASA CON LO QUE NO ESTA EN LA TABLA: se niega. Es a proposito. Si
// manana alguien agrega un endpoint y olvida declararlo, responde 403 y
// se nota de inmediato; al arrancar, ademas, se imprime la lista de
// rutas sin declarar. Lo contrario -dejar pasar lo desconocido- es como
// se abren los huecos sin que nadie se entere.
//
// LO QUE ESTO NO HACE: no distingue leer de escribir. El catalogo de
// permisos solo tiene CAN_VIEW, asi que si tu rol ve el modulo de Banco
// puede tanto consultar como registrar pagos. Separar lectura de
// escritura necesitaria columnas nuevas en role_module_permissions y es
// una decision del negocio, no solo tecnica.
'use strict';

const { db } = require('../config/db');

// '*' = cualquier usuario con sesion.
// [METODO, RUTA, [MODULE_KEY...]]
const MAPA = [

  // --- Banco  (banco.js) ---
  ['GET', '/banco/catalogos', ['grupo-banco']],
  ['GET', '/banco/cuentas', ['grupo-banco']],
  ['POST', '/banco/cuentas', ['grupo-banco']],
  ['PUT', '/banco/cuentas/:id', ['grupo-banco']],
  ['PUT', '/banco/cuentas/:id/estatus', ['grupo-banco']],
  ['GET', '/banco/estado-cuenta', ['grupo-banco']],
  ['GET', '/banco/movimientos', ['grupo-banco']],
  ['POST', '/banco/movimientos', ['grupo-banco']],
  ['DELETE', '/banco/movimientos/:id', ['grupo-banco']],
  ['GET', '/banco/por-cobrar', ['grupo-banco']],
  ['POST', '/banco/por-cobrar/:id/cobrar', ['grupo-banco']],
  ['GET', '/banco/por-pagar', ['grupo-banco']],
  ['POST', '/banco/por-pagar/:origen/:id/pagar', ['grupo-banco']],
  ['POST', '/banco/por-pagar/lote', ['grupo-banco']],

  // --- Caja de ahorro (empleados)  (cajaAhorro.js) ---
  ['GET', '/caja-ahorro', ['grupo-nomina']],
  ['GET', '/caja-ahorro/anios', ['grupo-nomina']],
  ['POST', '/caja-ahorro', ['grupo-nomina']],
  ['DELETE', '/caja-ahorro/:id', ['grupo-nomina']],
  ['PUT', '/caja-ahorro/:id', ['grupo-nomina']],

  // --- Caja de ahorro (personal externo)  (cajaAhorroExterno.js) ---
  ['GET', '/caja-ahorro-externo', ['grupo-personal-externo']],
  ['GET', '/caja-ahorro-externo/anios', ['grupo-personal-externo']],
  ['POST', '/caja-ahorro-externo', ['grupo-personal-externo']],
  ['DELETE', '/caja-ahorro-externo/:id', ['grupo-personal-externo']],
  ['PUT', '/caja-ahorro-externo/:id', ['grupo-personal-externo']],
  ['POST', '/caja-ahorro-externo/:id/abono', ['grupo-personal-externo']],
  ['GET', '/caja-ahorro-externo/:id/abonos', ['grupo-personal-externo']],

  // --- Catálogos compartidos entre pantallas  (catalogos.js) ---
  // catálogo compartido: lo usan esas pantallas
  ['GET', '/cedis', ['grupo-tarimas', 'grupo-viajes']],
  // catálogo compartido: lo usan esas pantallas
  ['GET', '/empleados', ['grupo-nomina', 'grupo-tarimas', 'grupo-viajes']],
  // catálogo compartido: lo usan esas pantallas
  ['GET', '/empleados_operadores', ['grupo-viajes']],
  // catálogo compartido: lo usan esas pantallas
  ['GET', '/estatus', ['grupo-nomina', 'grupo-viajes']],
  // catálogo compartido: lo usan esas pantallas
  ['GET', '/personal-externo', ['grupo-personal-externo']],
  // catálogo compartido: lo usan esas pantallas
  ['GET', '/tipos-movimientos', ['grupo-viajes']],
  // marca, tipo y transmisión de caja: solo los lee el Check de Cajas
  ['GET', '/catalogos-caja', ['grupo-cajas']],

  // --- Bitácora de movimientos  (bitacora.js) ---
  // Quién hizo qué en todo el sistema: solo Administración.
  ['GET', '/bitacora/config', ['grupo-admin']],
  ['PUT', '/bitacora/config', ['grupo-admin']],
  ['POST', '/bitacora/enviar', ['grupo-admin']],

  // --- Catálogos del sistema  (catalogosAdmin.js) ---
  ['GET', '/catalogos-admin/:tipo', ['grupo-admin']],
  ['POST', '/catalogos-admin/:tipo', ['grupo-admin']],
  ['PUT', '/catalogos-admin/:tipo/:id', ['grupo-admin']],
  ['PUT', '/catalogos-admin/:tipo/:id/estatus', ['grupo-admin']],
  ['GET', '/catalogos-admin/tipos', ['grupo-admin']],
  ['POST', '/test-email', ['grupo-admin']],

  // --- Checks de cajas  (checks.js) ---
  ['GET', '/checks', ['grupo-cajas']],
  ['POST', '/checks', ['grupo-cajas']],
  ['DELETE', '/checks/:id', ['grupo-cajas']],
  ['GET', '/checks/:id', ['grupo-cajas']],
  ['PUT', '/checks/:id', ['grupo-cajas']],
  ['POST', '/checks/:id/enviar', ['grupo-cajas']],

  // --- Comprobación de gastos  (comprobacionGastos.js) ---
  ['GET', '/comprobacion-gastos', ['grupo-comprobacion']],
  ['POST', '/comprobacion-gastos', ['grupo-comprobacion']],
  ['GET', '/comprobacion-gastos/:id', ['grupo-comprobacion']],
  ['PUT', '/comprobacion-gastos/:id', ['grupo-comprobacion']],
  ['POST', '/comprobacion-gastos/:id/detalle', ['grupo-comprobacion']],
  ['PUT', '/comprobacion-gastos/:id/estatus', ['grupo-comprobacion']],
  ['POST', '/comprobacion-gastos/:id/reapertura', ['grupo-comprobacion']],
  ['POST', '/comprobacion-gastos/:id/rubro', ['grupo-comprobacion']],
  ['DELETE', '/comprobacion-gastos/detalle/:idDetalle', ['grupo-comprobacion']],
  ['GET', '/comprobacion-gastos/empleados', ['grupo-comprobacion']],
  ['GET', '/comprobacion-gastos/reaperturas', ['grupo-comprobacion']],
  ['PUT', '/comprobacion-gastos/reaperturas/:idSolicitud', ['grupo-comprobacion']],
  ['GET', '/comprobacion-gastos/viajes', ['grupo-comprobacion']],

  // --- Cuentas por cobrar  (cxc.js) ---
  ['POST', '/cxc/calcular', ['grupo-cxc']],
  ['GET', '/cxc/facturas', ['grupo-cxc']],
  ['POST', '/cxc/facturas', ['grupo-cxc']],
  ['GET', '/cxc/facturas/:id', ['grupo-cxc']],
  ['PUT', '/cxc/facturas/:id/estatus', ['grupo-cxc']],
  ['GET', '/cxc/movimientos', ['grupo-cxc']],
  ['GET', '/cxc/pago-general', ['grupo-cxc']],

  // --- Empleados  (empleados.js) ---
  ['POST', '/empleados', ['grupo-empleados']],
  ['GET', '/empleados-catalogos', ['grupo-empleados']],
  ['GET', '/empleados-consulta', ['grupo-empleados']],
  ['PUT', '/empleados/:id', ['grupo-empleados']],
  ['GET', '/empleados/:id/cuentas-bancarias', ['grupo-empleados']],
  ['PUT', '/empleados/:id/cuentas-bancarias', ['grupo-empleados']],
  ['GET', '/empleados/:id/detalle', ['grupo-empleados']],
  ['GET', '/empleados/:id/documentos', ['grupo-empleados']],
  ['POST', '/empleados/:id/documentos', ['grupo-empleados']],
  ['PUT', '/empleados/:id/estatus', ['grupo-empleados']],
  ['POST', '/empleados/:id/foto', ['grupo-empleados']],
  ['DELETE', '/empleados/documentos/:idDocumento', ['grupo-empleados']],

  // --- Vacaciones  (vacaciones.js) ---
  // Cuelgan de Empleados porque la fecha de ingreso, que es de donde
  // sale todo el calculo, se captura ahi mismo.
  ['GET', '/vacaciones/saldos', ['grupo-empleados']],
  ['GET', '/vacaciones/pendientes', ['grupo-empleados']],
  ['GET', '/vacaciones/empleado/:id', ['grupo-empleados']],
  ['POST', '/vacaciones', ['grupo-empleados']],
  ['PUT', '/vacaciones/:id/autorizar', ['grupo-empleados']],
  ['DELETE', '/vacaciones/:id', ['grupo-empleados']],
  ['GET', '/vacaciones-catalogo-dias', ['grupo-empleados']],
  ['PUT', '/vacaciones-catalogo-dias', ['grupo-empleados']],

  // --- Cierre de ano  (cierreAnio.js) ---
  // Modulo propio: no se hereda de Nomina ni de Personal Externo porque
  // un cierre mueve el dinero de ambos y no es una consulta cualquiera.
  ['GET', '/cierre-anio/estado', ['grupo-cierre']],
  ['GET', '/cierre-anio/previo', ['grupo-cierre']],
  ['GET', '/cierre-anio/:id/detalle', ['grupo-cierre']],
  ['POST', '/cierre-anio', ['grupo-cierre']],

  // --- Mantenimientos  (mantenimientos.js) ---
  ['GET', '/mantenimientos', ['grupo-cajas']],
  ['POST', '/mantenimientos', ['grupo-cajas']],
  ['GET', '/mantenimientos/:id', ['grupo-cajas']],
  ['PUT', '/mantenimientos/:id', ['grupo-cajas']],
  ['POST', '/mantenimientos/:id/detalle', ['grupo-cajas']],
  ['POST', '/mantenimientos/:id/documentos', ['grupo-cajas']],
  ['PUT', '/mantenimientos/:id/estatus', ['grupo-cajas']],
  ['PUT', '/mantenimientos/:id/pago', ['grupo-cajas']],
  ['GET', '/mantenimientos/catalogos', ['grupo-cajas']],
  ['GET', '/mantenimientos/comparativo', ['grupo-cajas']],
  ['GET', '/mantenimientos/comparativo/detalle', ['grupo-cajas']],
  ['DELETE', '/mantenimientos/detalle/:idDetalle', ['grupo-cajas']],
  ['DELETE', '/mantenimientos/documentos/:idDocumento', ['grupo-cajas']],

  // --- Movimientos de viajes  (movimientos.js) ---
  // lo usa también la pantalla de tarimas
  ['GET', '/buscar-folio-factura', ['grupo-tarimas', 'grupo-viajes']],
  ['GET', '/consultar-movimientos', ['grupo-viajes']],
  // igual que el anterior
  ['GET', '/dashboard-movimientos-resumen', ['grupo-inicio']],
  ['POST', '/registrar-movimiento', ['grupo-viajes']],

  // --- Nómina  (nomina.js) ---
  ['POST', '/actualizar-payroll', ['grupo-nomina']],
  ['PUT', '/actualizar-registro-payroll', ['grupo-nomina']],
  ['POST', '/autorizar-nomina', ['grupo-nomina']],
  ['GET', '/consultar-nomina-historial', ['grupo-nomina']],
  ['GET', '/consultar-payroll/:folio', ['grupo-nomina']],
  ['POST', '/guardar-nomina', ['grupo-nomina']],
  ['GET', '/nomina-pendiente-autorizacion', ['grupo-nomina']],
  ['POST', '/notificar-pago-masivo', ['grupo-nomina']],

  // --- Pagos a proveedores  (pagosProveedores.js) ---
  ['GET', '/pagos-proveedores', ['grupo-cxp']],
  ['POST', '/pagos-proveedores', ['grupo-cxp']],
  ['GET', '/pagos-proveedores/:id', ['grupo-cxp']],
  ['PUT', '/pagos-proveedores/:id', ['grupo-cxp']],
  ['PUT', '/pagos-proveedores/:id/estatus', ['grupo-cxp']],
  ['DELETE', '/pagos-proveedores/:id/orden-compra', ['grupo-cxp']],
  ['POST', '/pagos-proveedores/:id/orden-compra', ['grupo-cxp']],
  ['POST', '/pagos-proveedores/:id/pago', ['grupo-cxp']],
  ['GET', '/pagos-proveedores/catalogos', ['grupo-cxp']],
  ['GET', '/pagos-proveedores/cuentas/:idProveedor', ['grupo-cxp']],

  // --- Personal externo  (personalExterno.js) ---
  ['POST', '/personal-externo', ['grupo-personal-externo']],
  ['GET', '/personal-externo-catalogos', ['grupo-personal-externo']],
  ['GET', '/personal-externo-consulta', ['grupo-personal-externo']],
  ['PUT', '/personal-externo/:id', ['grupo-personal-externo']],
  ['GET', '/personal-externo/:id/cuentas-bancarias', ['grupo-personal-externo']],
  ['PUT', '/personal-externo/:id/cuentas-bancarias', ['grupo-personal-externo']],
  ['GET', '/personal-externo/:id/detalle', ['grupo-personal-externo']],
  ['GET', '/personal-externo/:id/documentos', ['grupo-personal-externo']],
  ['POST', '/personal-externo/:id/documentos', ['grupo-personal-externo']],
  ['PUT', '/personal-externo/:id/estatus', ['grupo-personal-externo']],
  ['DELETE', '/personal-externo/documentos/:idDocumento', ['grupo-personal-externo']],

  // --- Préstamos (empleados)  (prestamos.js) ---
  ['GET', '/abonos', ['grupo-nomina']],
  ['POST', '/prestamos', ['grupo-nomina']],
  ['GET', '/prestamos/nuevo-folio', ['grupo-nomina']],
  ['GET', '/prestamosconsulta', ['grupo-nomina']],

  // --- Préstamos (personal externo)  (prestamosExterno.js) ---
  ['GET', '/abonos-externos', ['grupo-personal-externo']],
  ['POST', '/prestamos-externos', ['grupo-personal-externo']],
  ['GET', '/prestamos-externos-consulta', ['grupo-personal-externo']],
  ['POST', '/prestamos-externos/:id/abono', ['grupo-personal-externo']],
  ['GET', '/prestamos-externos/nuevo-folio', ['grupo-personal-externo']],

  // --- Proveedores  (proveedores.js) ---
  ['POST', '/proveedores', ['grupo-cxp']],
  ['GET', '/proveedores-catalogos', ['grupo-cxp']],
  ['GET', '/proveedores-consulta', ['grupo-cxp']],
  ['PUT', '/proveedores/:id', ['grupo-cxp']],
  ['GET', '/proveedores/:id/contacto', ['grupo-cxp']],
  ['PUT', '/proveedores/:id/contacto', ['grupo-cxp']],
  ['GET', '/proveedores/:id/cuentas-bancarias', ['grupo-cxp']],
  ['PUT', '/proveedores/:id/cuentas-bancarias', ['grupo-cxp']],
  ['GET', '/proveedores/:id/detalle', ['grupo-cxp']],
  ['GET', '/proveedores/:id/direccion', ['grupo-cxp']],
  ['PUT', '/proveedores/:id/direccion', ['grupo-cxp']],
  ['GET', '/proveedores/:id/documentos', ['grupo-cxp']],
  ['POST', '/proveedores/:id/documentos', ['grupo-cxp']],
  ['PUT', '/proveedores/:id/estatus', ['grupo-cxp']],
  ['DELETE', '/proveedores/documentos/:idDocumento', ['grupo-cxp']],

  // --- Reportes  (reportes.js) ---
  ['GET', '/reportes/caja-ahorro-empleados', ['grupo-reportes']],
  ['GET', '/reportes/caja-ahorro-externos', ['grupo-reportes']],
  ['GET', '/reportes/prestamos-empleados', ['grupo-reportes']],
  ['GET', '/reportes/prestamos-externos', ['grupo-reportes']],

  // --- Roles y permisos  (roles.js) ---
  // cualquiera con sesión: es como el front sabe qué puede ver
  ['GET', '/mis-permisos', ['*']],
  ['GET', '/modulos-sistema', ['grupo-admin']],
  ['GET', '/permisos-submodulos/:idRole', ['grupo-admin']],
  ['PUT', '/permisos-submodulos/:idRole', ['grupo-admin']],
  ['GET', '/permisos/:idRole', ['grupo-admin']],
  ['PUT', '/permisos/:idRole', ['grupo-admin']],
  ['GET', '/roles', ['grupo-admin']],
  ['POST', '/roles', ['grupo-admin']],
  ['PUT', '/roles/:id', ['grupo-admin']],
  ['GET', '/submodulos-sistema', ['grupo-admin']],

  // --- Tarimas  (tarimas.js) ---
  ['PUT', '/actualizar-registro-pallets', ['grupo-tarimas']],
  ['GET', '/exportar-historial-pallets', ['grupo-tarimas']],
  ['GET', '/historial-pallets', ['grupo-tarimas']],
  ['GET', '/obtener-registro-pallets', ['grupo-tarimas']],
  ['POST', '/registrar-tarimas-final', ['grupo-tarimas']],

  // --- Checks de tracto  (trailerChecks.js) ---
  ['GET', '/trailer-checks', ['grupo-cajas']],
  ['POST', '/trailer-checks', ['grupo-cajas']],
  ['DELETE', '/trailer-checks/:id', ['grupo-cajas']],
  ['GET', '/trailer-checks/:id', ['grupo-cajas']],
  ['PUT', '/trailer-checks/:id', ['grupo-cajas']],
  ['POST', '/trailer-checks/:id/enviar', ['grupo-cajas']],
  ['GET', '/trailer-checks/catalogo', ['grupo-cajas']],

  // --- Seguros de tráiler  (trailerSeguros.js) ---
  ['GET', '/trailer-seguros', ['grupo-cajas']],
  ['POST', '/trailer-seguros', ['grupo-cajas']],
  ['GET', '/trailer-seguros/:id', ['grupo-cajas']],
  ['PUT', '/trailer-seguros/:id', ['grupo-cajas']],
  ['POST', '/trailer-seguros/:id/documentos', ['grupo-cajas']],
  ['PUT', '/trailer-seguros/:id/estatus', ['grupo-cajas']],
  ['GET', '/trailer-seguros/catalogos', ['grupo-cajas']],
  ['DELETE', '/trailer-seguros/documentos/:idDocumento', ['grupo-cajas']],
  ['PUT', '/trailer-seguros/pagos/:idPago', ['grupo-cajas']],
  ['POST', '/trailer-seguros/previsualizar', ['grupo-cajas']],

  // --- Tráileres  (trailers.js) ---
  ['GET', '/trailers', ['grupo-cajas']],
  ['POST', '/trailers', ['grupo-cajas']],
  ['GET', '/trailers-catalogos', ['grupo-cajas']],
  ['GET', '/trailers-consulta', ['grupo-cajas']],
  ['GET', '/trailers/:id', ['grupo-cajas']],
  ['PUT', '/trailers/:id', ['grupo-cajas']],
  ['GET', '/trailers/:id/documentos', ['grupo-cajas']],
  ['POST', '/trailers/:id/documentos', ['grupo-cajas']],
  ['PUT', '/trailers/:id/estatus', ['grupo-cajas']],
  ['GET', '/trailers/:id/verificaciones', ['grupo-cajas']],
  ['POST', '/trailers/:id/verificaciones', ['grupo-cajas']],
  ['DELETE', '/trailers/documentos/:idDocumento', ['grupo-cajas']],
  ['DELETE', '/trailers/verificaciones/:idVerificacion', ['grupo-cajas']],

  // --- Usuarios  (usuarios.js) ---
  ['GET', '/usuarios', ['grupo-admin']],
  ['POST', '/usuarios', ['grupo-admin']],
  ['GET', '/usuarios-catalogos', ['grupo-admin']],
  ['PUT', '/usuarios/:id', ['grupo-admin']],
  ['PUT', '/usuarios/:id/estatus', ['grupo-admin']],
  ['PUT', '/usuarios/:id/reset-password', ['grupo-admin']],

  // --- Vencimientos  (vencimientos.js) ---
  ['GET', '/vencimientos', ['grupo-cajas']],
  ['POST', '/vencimientos/enviar-correo', ['grupo-cajas']],

  // --- Viajes  (viajes.js) ---
  ['PUT', '/actualizar-viaje-Check/:id', ['grupo-viajes']],
  ['PUT', '/actualizar-viaje/:id', ['grupo-viajes']],
  ['GET', '/agenda', ['grupo-viajes']],
  ['GET', '/consultar-viajes', ['grupo-viajes']],
  // el resumen de la empresa es de Inicio, no de Viajes
  ['GET', '/dashboard-resumen', ['grupo-inicio']],
  ['GET', '/exportar-excel', ['grupo-viajes']],
  ['GET', '/exportar-excel-pago', ['grupo-viajes']],
  ['POST', '/registrar-viaje', ['grupo-viajes']],
  ['GET', '/valida-orden-compra', ['grupo-viajes']],];

// -- Resolucion de la ruta -------------------------------------------------
// Se compila cada patron a una expresion regular. Los mas especificos van
// primero: /comprobacion-gastos/empleados tiene que ganarle a
// /comprobacion-gastos/:id, o el literal nunca casaria.
// Los tramos literales se escapan caracter por caracter: cualquier cosa
// que no sea letra, digito, guion o guion bajo se neutraliza. Asi un
// punto en una ruta significa un punto, no "cualquier caracter".
const ESCAPAR = /[^A-Za-z0-9_-]/g;

function aRegex(patron) {
  const cuerpo = patron
    .split('/')
    .map(t => t.startsWith(':') ? '[^/]+' : t.replace(ESCAPAR, c => '\\' + c))
    .join('/');
  return new RegExp('^' + cuerpo + '$');
}

const COMPILADO = MAPA
  .map(([metodo, ruta, modulos]) => ({
    metodo, ruta, modulos,
    rx: aRegex(ruta),
    comodines: (ruta.match(/:/g) || []).length
  }))
  .sort((a, b) => a.comodines - b.comodines || b.ruta.length - a.ruta.length);

function buscar(metodo, ruta) {
  const m = metodo === 'HEAD' ? 'GET' : metodo;
  const limpia = ruta.length > 1 ? ruta.replace(/\/+$/, '') : ruta;
  for (const e of COMPILADO) {
    if (e.metodo === m && e.rx.test(limpia)) return e;
  }
  return null;
}

// -- Modulos visibles de un rol --------------------------------------------
// Se consulta igual que /api/mis-permisos, incluido el COALESCE(...,1):
// si un rol no tiene renglon para un modulo, se considera permitido. Es el
// comportamiento historico del sistema y cambiarlo aqui dejaria afuera a
// roles que hoy trabajan sin problema.
//
// El resultado se guarda 60 segundos para no consultar la base en cada
// peticion. Al guardar permisos desde la pantalla de roles se llama a
// olvidar() y el cambio aplica al instante.
const CACHE = new Map();
const VIGENCIA_MS = 60 * 1000;

function olvidar(idRole) {
  if (idRole === undefined) CACHE.clear();
  else CACHE.delete(String(idRole));
}

function modulosDelRol(idRole) {
  const llave = String(idRole);
  const guardado = CACHE.get(llave);
  if (guardado && guardado.hasta > Date.now()) return Promise.resolve(guardado.modulos);

  return new Promise((resolver, rechazar) => {
    db.query(
      `SELECT m.MODULE_KEY
         FROM c_system_modules m
         LEFT JOIN role_module_permissions p
                ON p.ID_MODULE = m.ID_MODULE AND p.ID_ROLE = ?
        WHERE COALESCE(p.CAN_VIEW, 1) = 1`,
      [idRole],
      (err, filas) => {
        if (err) return rechazar(err);
        const modulos = new Set(filas.map(f => f.MODULE_KEY));
        CACHE.set(llave, { modulos, hasta: Date.now() + VIGENCIA_MS });
        resolver(modulos);
      }
    );
  });
}

// -- El guardia ------------------------------------------------------------
async function requierePermiso(req, res, next) {
  // Sin sesion no deberia llegar aqui (requiereSesion va antes), pero si
  // llegara, se niega en vez de asumir.
  if (!req.sesion) {
    return res.status(401).json({ success: false, sinSesion: true, message: 'Tu sesion expiro o no has iniciado sesion.' });
  }
  if (req.method === 'OPTIONS') return next();

  const entrada = buscar(req.method, req.path);
  if (!entrada) {
    console.error('[permisos] endpoint sin declarar:', req.method, req.path, '- se niega');
    return res.status(403).json({ success: false, sinPermiso: true, message: 'Esta operacion no esta disponible.' });
  }

  if (entrada.modulos.includes('*')) return next();

  const idRole = req.sesion.idRole;
  if (!idRole) {
    // Usuario sin rol en dw_employees: mismo criterio que /mis-permisos,
    // que para ese caso no oculta nada.
    return next();
  }

  try {
    const permitidos = await modulosDelRol(idRole);
    if (entrada.modulos.some(m => permitidos.has(m))) return next();
    // Se arma la cadena completa en vez de usar %s: el visor de logs del
    // servidor no interpreta el formato de printf y la linea saldria con
    // los %s literales. Una bitacora de seguridad tiene que leerse.
    console.warn('[permisos] ' + req.sesion.username + ' (rol ' + idRole + ') intento ' + req.method + ' ' + req.path);
    return res.status(403).json({ success: false, sinPermiso: true, message: 'Tu rol no tiene acceso a esta seccion.' });
  } catch (error) {
    // Si la base falla se niega. Dejar pasar ante un error de consulta
    // convertiria cualquier caida en una puerta abierta.
    console.error('[permisos] error al consultar permisos:', error.code || '', error.message);
    return res.status(503).json({ success: false, message: 'No se pudieron verificar tus permisos. Intenta de nuevo.' });
  }
}

// -- Revision al arrancar --------------------------------------------------
// Compara lo que la aplicacion tiene montado contra la tabla de arriba y
// avisa de lo que falte. Barato, y evita que un endpoint nuevo pase
// inadvertido hasta que alguien reporte un 403.
function revisarCobertura(app) {
  const montadas = [];
  const recorrer = (capa) => {
    if (capa.route) {
      for (const m of Object.keys(capa.route.methods)) {
        if (m !== '_all') montadas.push({ metodo: m.toUpperCase(), ruta: capa.route.path });
      }
    } else if (capa.handle && capa.handle.stack) {
      for (const c of capa.handle.stack) recorrer(c);
    }
  };

  // Solo interesan los routers montados en /api: son los unicos por los
  // que pasa requierePermiso. Las rutas sueltas del nivel raiz (la
  // redireccion de / al login) no pasan por aqui, asi que reportarlas
  // seria ruido.
  const pila = (app._router && app._router.stack) || (app.router && app.router.stack) || [];
  for (const capa of pila) {
    if (capa.route) continue;
    if (!capa.handle || !capa.handle.stack) continue;
    const bajoApi = !capa.regexp || capa.regexp.test('/api');
    if (bajoApi) recorrer(capa);
  }

  const PUBLICAS = new Set(['POST /login', 'POST /logout', 'GET /sesion', 'POST /tareas/:tarea']);
  const faltantes = [];
  for (const r of montadas) {
    if (PUBLICAS.has(r.metodo + ' ' + r.ruta)) continue;
    if (!buscar(r.metodo, r.ruta.replace(/:[A-Za-z_]\w*/g, 'x'))) faltantes.push(r.metodo + ' ' + r.ruta);
  }
  if (faltantes.length) {
    console.warn('[permisos] ' + faltantes.length + ' endpoints SIN declarar (responderan 403):');
    for (const f of faltantes) console.warn('           ' + f);
  } else {
    console.log('[permisos] ' + MAPA.length + ' endpoints declarados, ninguno sin cubrir');
  }
  return faltantes;
}

// -- A que modulo pertenece una ruta ---------------------------------------
// Lo usa la bitacora (middleware/bitacora.js) para saber bajo que modulo
// del menu reportar cada movimiento. Se expone en vez de copiar la tabla
// a proposito: si la copiara, un endpoint nuevo quedaria declarado en un
// lado y olvidado en el otro, y el movimiento saldria sin modulo sin que
// nadie se entere.
//
// Devuelve el PRIMER modulo declarado. Varios endpoints son catalogos
// compartidos y declaran dos o tres (GET /empleados lo usan nomina,
// tarimas y viajes); para la bitacora basta con uno, y el primero es el
// dueno natural. De todas formas casi todos los compartidos son GET, y
// la bitacora no registra lecturas.
function moduloDeRuta(metodo, ruta) {
  const e = buscar(metodo, ruta);
  if (!e) return null;
  const m = e.modulos[0];
  return m === '*' ? null : m;
}

module.exports = { requierePermiso, olvidar, revisarCobertura, moduloDeRuta, MAPA };
