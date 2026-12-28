// utils/bitacora.js — Registro de movimientos y lectura del día.
//
// Lo usan tres entradas: el middleware que graba cada movimiento
// (middleware/bitacora.js), el correo diario (utils/correoBitacora.js)
// y la pantalla de configuración (routes/bitacora.js).
//
// LA HORA DE MÉXICO
// El servidor de producción corre en UTC; el de desarrollo, en hora
// local. Guardar "la hora" sin más haría que el corte del día saliera
// distinto en cada ambiente, y que el correo de las 8 de la noche
// mezclara movimientos de dos días. En vez de configurar la zona a
// mano (que alguien acabaría poniendo mal), se MIDE: NOW() contra
// UTC_TIMESTAMP() dice qué tan lejos de UTC está el reloj de la base, y
// de ahí sale cuántos minutos hay que sumarle para llegar a México.
//
// México no cambia de horario desde 2022, así que el desfase es fijo.
// Si algún día volviera el horario de verano, esto es lo único que
// habría que tocar.
'use strict';

const { dbPromesa } = require('../config/db');

const MINUTOS_MEXICO = -6 * 60; // UTC-6, sin horario de verano

// Cuántos minutos hay que sumarle al reloj de la base para leer hora de
// México. En producción (base en UTC) son -360; en desarrollo (base ya
// en hora local) son 0. Se consulta una vez y se guarda: el desfase de
// un servidor no cambia mientras corre.
let desfaseCache = null;
async function desfaseMinutos() {
  if (desfaseCache !== null) return desfaseCache;
  const [[f]] = await dbPromesa.query(
    'SELECT TIMESTAMPDIFF(MINUTE, UTC_TIMESTAMP(), NOW()) AS respectoUtc');
  desfaseCache = MINUTOS_MEXICO - Number(f.respectoUtc);
  return desfaseCache;
}

// Para las pruebas, que necesitan volver a medir tras mover el reloj.
function olvidarDesfase() { desfaseCache = null; }

// La fecha y la hora de México, tal como las ve la base.
async function ahoraEnMexico() {
  const d = await desfaseMinutos();
  const [[f]] = await dbPromesa.query(
    `SELECT DATE(DATE_ADD(NOW(), INTERVAL ? MINUTE)) AS fecha,
            TIME_FORMAT(DATE_ADD(NOW(), INTERVAL ? MINUTE), '%H:%i') AS hora`,
    [d, d]);
  // mysql2 entrega DATE como objeto Date; se quiere el día tal cual.
  const fecha = f.fecha instanceof Date
    ? [f.fecha.getFullYear(),
       String(f.fecha.getMonth() + 1).padStart(2, '0'),
       String(f.fecha.getDate()).padStart(2, '0')].join('-')
    : String(f.fecha).slice(0, 10);
  return { fecha, hora: f.hora };
}

// ── Cómo se nombra un movimiento ─────────────────────────────────────
// El método HTTP da el verbo y la ruta da el sustantivo. No hay un
// diccionario de 225 frases escritas a mano a propósito: se desactualiza
// en cuanto alguien agrega un endpoint y nadie se acuerda de actualizarlo,
// y entonces el correo miente. Preferible una frase derivada de la ruta,
// que siempre corresponde a lo que de verdad se llamó.
const VERBOS = { POST: 'ALTA', PUT: 'CAMBIO', PATCH: 'CAMBIO', DELETE: 'BAJA' };

function accionDe(metodo) {
  return VERBOS[String(metodo).toUpperCase()] || 'CAMBIO';
}

// '/caja-ahorro/12/abono' -> 'Caja ahorro / abono'
// Los tramos que son números se quitan: son el id del renglón, que va
// aparte en REFERENCIA.
function describir(ruta) {
  const partes = String(ruta).split('/')
    .filter(t => t && !/^\d+$/.test(t))
    .map(t => t.replace(/[-_]+/g, ' ').trim())
    .filter(Boolean);
  if (!partes.length) return 'Movimiento';
  const texto = partes.join(' / ');
  return texto.charAt(0).toUpperCase() + texto.slice(1);
}

// ── Guardar un movimiento ────────────────────────────────────────────
// Nunca lanza: si la bitácora falla, el movimiento del usuario ya pasó y
// no tiene por qué romperse su pantalla. El error queda en el log del
// servidor, que es donde alguien puede verlo.
async function registrar(mov) {
  try {
    await dbPromesa.query(
      `INSERT INTO bitacora
         (FECHA_HORA, ID_USER, USUARIO, MODULO, ACCION, METODO, RUTA,
          DESCRIPCION, REFERENCIA, ESTADO_HTTP, IP)
       VALUES (NOW(), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [mov.idUser ?? null,
       (mov.usuario || '').slice(0, 60) || null,
       (mov.modulo || '').slice(0, 40) || null,
       (mov.accion || 'CAMBIO').slice(0, 12),
       (mov.metodo || '').slice(0, 8),
       (mov.ruta || '').slice(0, 180),
       (mov.descripcion || '').slice(0, 180) || null,
       mov.referencia === undefined || mov.referencia === null
         ? null : String(mov.referencia).slice(0, 80),
       mov.estado ?? null,
       (mov.ip || '').slice(0, 45) || null]);
  } catch (error) {
    console.error('[bitacora] no se pudo registrar el movimiento:',
      error.code || '', error.message);
  }
}

// ── Leer el día ──────────────────────────────────────────────────────
// Devuelve los movimientos de un día de México, ya con la hora local
// resuelta, para que ni el correo ni nadie más tenga que repetir la
// cuenta del desfase.
async function movimientosDelDia(fecha) {
  const d = await desfaseMinutos();
  const [filas] = await dbPromesa.query(
    `SELECT TIME_FORMAT(DATE_ADD(FECHA_HORA, INTERVAL ? MINUTE), '%H:%i') AS HORA,
            USUARIO, MODULO, ACCION, DESCRIPCION, REFERENCIA
       FROM bitacora
      WHERE DATE(DATE_ADD(FECHA_HORA, INTERVAL ? MINUTE)) = ?
      ORDER BY FECHA_HORA ASC, ID_BITACORA ASC`,
    [d, d, fecha]);
  return filas;
}

// Días de México con movimientos dentro de un rango, de los más viejos
// a los más nuevos. Lo usa el cron para recuperar un día que se haya
// perdido porque el servidor estuvo caído a la hora del envío.
async function diasConMovimientos(desde, hasta) {
  const d = await desfaseMinutos();
  const [filas] = await dbPromesa.query(
    `SELECT DATE_FORMAT(DATE_ADD(FECHA_HORA, INTERVAL ? MINUTE), '%Y-%m-%d') AS FECHA,
            COUNT(*) AS CUANTOS
       FROM bitacora
      WHERE DATE(DATE_ADD(FECHA_HORA, INTERVAL ? MINUTE)) BETWEEN ? AND ?
      GROUP BY FECHA
      ORDER BY FECHA ASC`,
    [d, d, desde, hasta]);
  return filas;
}

// ── Configuración ────────────────────────────────────────────────────
const OMISION = {
  bitacora_activo: '1',
  bitacora_hora: '20:00',
  bitacora_destinatarios: 'admintransportesalas@gmail.com',
  bitacora_meses_retencion: '24',
};

async function leerConfig() {
  const salida = { ...OMISION };
  try {
    const [filas] = await dbPromesa.query(
      'SELECT CLAVE, VALOR FROM configuracion WHERE CLAVE LIKE ?', ['bitacora_%']);
    filas.forEach(f => { salida[f.CLAVE] = f.VALOR; });
  } catch (error) {
    // Si la tabla todavía no existe (migración sin correr), se trabaja
    // con los valores por omisión en vez de tumbar la pantalla.
    console.error('[bitacora] no se pudo leer la configuración:',
      error.code || '', error.message);
  }
  return salida;
}

async function guardarConfig(clave, valor, usuario) {
  if (!Object.prototype.hasOwnProperty.call(OMISION, clave)) {
    throw new Error('Ajuste no válido: ' + clave);
  }
  await dbPromesa.query(
    `INSERT INTO configuracion (CLAVE, VALOR, ACTUALIZADO_EN, ACTUALIZADO_POR)
     VALUES (?, ?, NOW(), ?)
     ON DUPLICATE KEY UPDATE VALOR = VALUES(VALOR),
                             ACTUALIZADO_EN = VALUES(ACTUALIZADO_EN),
                             ACTUALIZADO_POR = VALUES(ACTUALIZADO_POR)`,
    [clave, String(valor), (usuario || '').slice(0, 60) || null]);
}

// ── Validaciones de los ajustes ──────────────────────────────────────
// Se validan aquí y no en la pantalla porque la pantalla se puede
// saltar: lo que llega por la API es lo que hay que revisar.
function horaValida(texto) {
  return /^([01]\d|2[0-3]):([0-5]\d)$/.test(String(texto || '').trim());
}

// Separa por coma y descarta lo que no parezca correo. Devuelve null si
// no queda ninguno válido, para que quien llame decida qué hacer.
function correosValidos(texto) {
  const lista = String(texto || '')
    .split(/[,;]+/)
    .map(c => c.trim())
    .filter(Boolean);
  const buenos = lista.filter(c => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(c));
  if (!lista.length || buenos.length !== lista.length) return null;
  return buenos;
}

module.exports = {
  MINUTOS_MEXICO, desfaseMinutos, olvidarDesfase, ahoraEnMexico,
  accionDe, describir, registrar,
  movimientosDelDia, diasConMovimientos,
  leerConfig, guardarConfig, horaValida, correosValidos,
};
