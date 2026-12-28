// utils/tareasProgramadas.js — Los trabajos que corren solos.
//
// POR QUÉ ESTO NO ES UN SCRIPT DE CRON A SECAS
// El plan de Hostinger sí tiene cron, y los scripts de scripts/ están
// escritos para correr ahí. Pero el cron del servidor NO hereda las
// variables de entorno de la aplicación: las credenciales de la base y
// del correo se las inyecta Passenger al proceso web, y en el
// directorio publicado no hay ningún archivo .env. Se comprobó en el
// servidor: un cron que imprime las variables DB_* y MAIL_* no imprime
// ninguna. Un script lanzado por cron, entonces, no puede ni conectarse
// a la base ni mandar correo.
//
// Se podría dejar un .env a mano en el servidor, pero cada
// "Redesplegar" crea una carpeta de build nueva y habría que volver a
// ponerlo; y duplicar la contraseña de la base en un segundo archivo es
// justo lo que no conviene.
//
// Así que el cron no hace el trabajo: lo PIDE. Llama por HTTP a la
// aplicación, que ya tiene las credenciales, y la aplicación lo hace.
// El cron queda reducido a una línea de curl que no sabe ninguna
// contraseña y que sobrevive a los despliegues.
//
// EL TOKEN
// Ese llamado no puede pasar por la sesión (el cron no inicia sesión),
// así que se protege con un token de 32 bytes guardado en la tabla de
// configuración. Nace solo la primera vez que se necesita y no se
// muestra en ninguna pantalla: el único lugar donde existe aparte de la
// base es la línea del cron, dentro de la cuenta del propio hosting.
//
// Aunque alguien llegara a tener el token, lo más que consigue es que
// se mande el reporte del día a los correos ya configurados: no hay
// datos en la respuesta y el reporte de un día no se manda dos veces.
'use strict';

const crypto = require('crypto');
const { dbPromesa } = require('../config/db');
const { enviarBitacoraDelDia } = require('./correoBitacora');
const { enviarAvisoVencimientos } = require('./correoVencimientos');
const { ahoraEnMexico, leerConfig, horaValida } = require('./bitacora');

const CLAVE_TOKEN = 'tareas_token';
const DIAS_RECUPERACION = 7;

// Lee el token y, si no existe, lo crea. El INSERT IGNORE es para que
// dos llamadas simultáneas no se pisen: una gana y la otra lee el que
// quedó.
async function tokenTareas() {
  const [filas] = await dbPromesa.query(
    'SELECT VALOR FROM configuracion WHERE CLAVE = ?', [CLAVE_TOKEN]);
  if (filas.length) return filas[0].VALOR;

  const nuevo = crypto.randomBytes(32).toString('hex');
  await dbPromesa.query(
    `INSERT IGNORE INTO configuracion (CLAVE, VALOR, DESCRIPCION, ACTUALIZADO_EN)
     VALUES (?, ?, ?, NOW())`,
    [CLAVE_TOKEN, nuevo, 'Token con el que el cron pide las tareas programadas. No se muestra en pantalla.']);

  const [otra] = await dbPromesa.query(
    'SELECT VALOR FROM configuracion WHERE CLAVE = ?', [CLAVE_TOKEN]);
  return otra.length ? otra[0].VALOR : nuevo;
}

// Comparación en tiempo constante: comparar con === deja que alguien
// adivine el token carácter por carácter midiendo cuánto tarda la
// respuesta. Con 32 bytes es casi teórico, pero cuesta tres líneas.
function tokenCoincide(recibido, esperado) {
  const a = Buffer.from(String(recibido || ''), 'utf8');
  const b = Buffer.from(String(esperado || ''), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

// ── Tarea: aviso diario de la bitácora ───────────────────────────────
// Esta es la lógica que decide si ya toca, no el cron: la hora se
// configura desde la pantalla y el cron no se entera de ese cambio. Por
// eso el cron llama seguido y aquí se contesta "todavía no".
function restarDias(fecha, dias) {
  const d = new Date(fecha + 'T12:00:00');
  d.setDate(d.getDate() - dias);
  return [d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, '0'),
    String(d.getDate()).padStart(2, '0')].join('-');
}

// Aparta el día. Devuelve true solo si fue esta llamada la que lo
// apartó; si ya estaba, nadie manda nada. Es lo que impide el correo
// duplicado aunque el cron llame seis veces por hora.
async function apartar(fecha) {
  const [r] = await dbPromesa.query(
    `INSERT IGNORE INTO bitacora_envios (FECHA, ENVIADO_EN, MOVIMIENTOS)
     VALUES (?, NOW(), 0)`, [fecha]);
  return r.affectedRows === 1;
}

async function reportar(fecha) {
  if (!await apartar(fecha)) return null;
  try {
    const r = await enviarBitacoraDelDia(fecha);
    if (!r.enviado) {
      // Un día sin movimientos no manda correo, pero queda apartado:
      // si no, se volvería a preguntar cada diez minutos toda la noche.
      await dbPromesa.query(
        'UPDATE bitacora_envios SET ENVIADO_EN = NOW(), MOVIMIENTOS = 0 WHERE FECHA = ?', [fecha]);
      return `${fecha}: ${r.motivo}`;
    }
    await dbPromesa.query(
      `UPDATE bitacora_envios SET ENVIADO_EN = NOW(), MOVIMIENTOS = ?, DESTINATARIOS = ?
        WHERE FECHA = ?`,
      [r.movimientos, r.destinatarios.join(', ').slice(0, 255), fecha]);
    return `${fecha}: enviado, ${r.movimientos} movimiento(s) a ${r.destinatarios.join(', ')}`;
  } catch (error) {
    // Si el correo falló se suelta el día para volver a intentarlo.
    // Dejarlo apartado perdería ese reporte para siempre por una caída
    // momentánea del SMTP.
    await dbPromesa.query('DELETE FROM bitacora_envios WHERE FECHA = ?', [fecha]).catch(() => {});
    throw error;
  }
}

async function purgar(meses) {
  if (!meses || meses <= 0) return 0;
  const [r] = await dbPromesa.query(
    'DELETE FROM bitacora WHERE FECHA_HORA < DATE_SUB(NOW(), INTERVAL ? MONTH)', [meses]);
  return r.affectedRows || 0;
}

async function tareaBitacora() {
  const config = await leerConfig();
  if (String(config.bitacora_activo) !== '1') {
    return ['Aviso de bitácora desactivado; no se hace nada.'];
  }

  const hora = horaValida(config.bitacora_hora) ? config.bitacora_hora : '20:00';
  const ahora = await ahoraEnMexico();
  if (ahora.hora < hora) {
    return [`Todavía no toca: son las ${ahora.hora} y el envío es a las ${hora} (hora de México).`];
  }

  const avisos = [];
  const deHoy = await reportar(ahora.fecha);
  if (deHoy) avisos.push(deHoy);

  // Días atrasados, del más viejo al más nuevo. Esto es lo que recupera
  // un día que se perdió porque el servidor estuvo caído a su hora.
  for (let i = DIAS_RECUPERACION; i >= 1; i--) {
    const r = await reportar(restarDias(ahora.fecha, i));
    if (r) avisos.push('(atrasado) ' + r);
  }

  const borrados = await purgar(parseInt(config.bitacora_meses_retencion, 10));
  if (borrados) avisos.push(`Se depuraron ${borrados} movimiento(s) fuera de la retención.`);

  return avisos.length ? avisos : ['Nada pendiente por enviar.'];
}

// ── Tarea: aviso de vencimientos ─────────────────────────────────────
// Ya existía (utils/correoVencimientos.js) con su script de cron, pero
// ese script nunca se programó y, de haberse programado, habría fallado
// por lo mismo: sin variables de entorno no hay base ni correo. Aquí
// queda bajo el mismo mecanismo que la bitácora.
async function tareaVencimientos() {
  const r = await enviarAvisoVencimientos({});
  return [r.enviado
    ? `Vencimientos: enviado, ${r.resumen.vencidos} vencido(s) y ${r.resumen.porVencer} por vencer.`
    : `Vencimientos: ${r.motivo}`];
}

const TAREAS = {
  bitacora: tareaBitacora,
  vencimientos: tareaVencimientos,
};

module.exports = { TAREAS, tokenTareas, tokenCoincide, tareaBitacora, tareaVencimientos };
