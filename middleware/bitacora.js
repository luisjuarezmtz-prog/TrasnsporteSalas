// middleware/bitacora.js — Deja rastro de cada movimiento.
//
// Va montado después de requiereSesion y requierePermiso, y eso importa:
// cuando llega aquí ya se sabe QUIÉN es (req.sesion) y ya se sabe que
// tenía permiso. Un intento rechazado no llega, y está bien: de esos ya
// avisa permisos.js en el log del servidor, y meterlos al correo diario
// lo llenaría de ruido que no es "movimientos del sistema".
//
// QUÉ SE REGISTRA
// Solo lo que escribe: POST, PUT, PATCH y DELETE. Las consultas no. Un
// sistema donde se registra cada GET acaba con una bitácora de cientos
// de miles de renglones al mes donde no se encuentra nada, y la
// pregunta que se quiere contestar —"¿quién movió esto?"— no está en
// las lecturas.
//
// Y solo lo que SALIÓ BIEN. Se espera a que la respuesta termine
// (res.on('finish')) para conocer el código: si el servidor contestó
// 400 o 500, no hubo movimiento que registrar. Registrar la intención
// haría que la bitácora reportara altas que nunca ocurrieron.
//
// NO BLOQUEA. El registro se dispara cuando la respuesta ya salió, así
// que ni la demora ni un error de la bitácora afectan al usuario.
'use strict';

const { moduloDeRuta } = require('./permisos');
const { registrar, accionDe, describir } = require('../utils/bitacora');

const METODOS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

// De dónde sale la referencia del renglón tocado. Primero el id que
// venga en la URL, que es lo que casi siempre identifica el movimiento.
//
// Se saca del texto de la ruta y NO de req.params, aunque eso se vería
// más limpio: req.params lo llena la capa del router, no este
// middleware, y Express lo restaura al terminar cada capa, así que para
// cuando corre 'finish' ya volvió a estar vacío. Leer el último tramo
// numérico de la ruta da lo mismo y no depende de eso.
//
// Si no hay id en la URL (un alta todavía no lo tiene), se busca en lo
// que el servidor contestó: casi todos los endpoints devuelven el id o
// el folio recién creado, que es justo lo que sirve para encontrar el
// renglón después.
const CLAVES_RESPUESTA = ['id', 'insertId', 'ID', 'folio', 'FOLIO', 'idPago', 'idMovimiento'];

function referenciaDe(ruta, cuerpo) {
  const numericos = String(ruta).split('/').filter(t => /^\d+$/.test(t));
  if (numericos.length) return numericos[numericos.length - 1];
  if (cuerpo && typeof cuerpo === 'object') {
    for (const k of CLAVES_RESPUESTA) {
      const v = cuerpo[k];
      if (v !== undefined && v !== null && typeof v !== 'object' && String(v).trim() !== '') {
        return String(v);
      }
    }
  }
  return null;
}

function registrarEnBitacora(req, res, next) {
  if (!METODOS.has(req.method)) return next();

  // Se guarda una copia de lo que el endpoint contesta, solo para sacar
  // de ahí el id del renglón. No se guarda el cuerpo completo en la
  // base: ahí viajan sueldos, RFC y domicilios, y una bitácora no es
  // lugar para duplicarlos.
  let cuerpo = null;
  const jsonOriginal = res.json.bind(res);
  res.json = (dato) => { cuerpo = dato; return jsonOriginal(dato); };

  const ruta = req.path;
  const metodo = req.method;
  const modulo = moduloDeRuta(metodo, ruta);
  const descripcion = describir(ruta);
  const sesion = req.sesion || {};
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '')
    .split(',')[0].trim();

  res.on('finish', () => {
    if (res.statusCode >= 400) return;
    registrar({
      idUser: sesion.idUser ?? null,
      usuario: sesion.username || null,
      modulo,
      accion: accionDe(metodo),
      metodo,
      ruta,
      descripcion,
      referencia: referenciaDe(ruta, cuerpo),
      estado: res.statusCode,
      ip,
    });
  });

  next();
}

module.exports = { registrarEnBitacora };
