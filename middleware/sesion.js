// middleware/sesion.js — Sesión de servidor (autenticación real)
//
// Antes de esto la API no tenía autenticación: el login solo devolvía el
// rol y el frontend lo guardaba en localStorage, que cualquiera puede
// editar desde la consola del navegador. Los 211 endpoints de /api
// respondían a quien supiera la URL. Esto lo cierra.
//
// CÓMO FUNCIONA
//   1. Al iniciar sesión se genera un token aleatorio de 32 bytes.
//   2. El token viaja al navegador en una cookie httpOnly: el JavaScript
//      de la página NO puede leerlo, así que un XSS no lo roba.
//   3. En la base se guarda solo el SHA-256 del token, nunca el token.
//   4. En cada petición se busca ese hash, se revalida que el usuario
//      siga activo y se relee su rol. Dar de baja a alguien o cambiarle
//      el rol surte efecto en la siguiente petición, no al reconectar.
//
// No usa ninguna librería externa a propósito: token y hash salen de
// `crypto` (que viene con Node) y la cookie se arma a mano. Menos
// dependencias que instalar en el servidor, menos que pueda fallar en
// un despliegue.
'use strict';

const crypto = require('crypto');
const { dbPromesa } = require('../config/db');

const COOKIE = 'sesion_salas';
const DURACION_HORAS = 12;
// Cada cuánto se refresca la expiración. No se refresca en cada petición
// para no escribir en la base decenas de veces por pantalla.
const REFRESCO_MINUTOS = 5;

function hashear(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

// Lee la cookie que nos interesa del encabezado Cookie. No usamos
// cookie-parser para no añadir una dependencia por cinco líneas.
function leerCookie(req, nombre) {
  const crudo = req.headers.cookie;
  if (!crudo) return null;
  for (const parte of crudo.split(';')) {
    const i = parte.indexOf('=');
    if (i === -1) continue;
    if (parte.slice(0, i).trim() === nombre) {
      try { return decodeURIComponent(parte.slice(i + 1).trim()); } catch { return null; }
    }
  }
  return null;
}

// `Secure` solo se puede poner si la petición llegó por HTTPS; si se
// pusiera en desarrollo (http://localhost) el navegador descartaría la
// cookie y nadie podría entrar. En producción Hostinger va detrás de un
// proxy, de ahí el x-forwarded-proto.
function esHttps(req) {
  return req.secure || (req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
}

function ponerCookie(req, res, token) {
  const partes = [
    `${COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    // Lax: la cookie no se manda en peticiones POST que vengan de otro
    // sitio, que es lo que bloquea el CSRF.
    'SameSite=Lax',
    `Max-Age=${DURACION_HORAS * 3600}`
  ];
  if (esHttps(req)) partes.push('Secure');
  res.append('Set-Cookie', partes.join('; '));
}

function borrarCookie(req, res) {
  const partes = [`${COOKIE}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
  if (esHttps(req)) partes.push('Secure');
  res.append('Set-Cookie', partes.join('; '));
}

// --- Alta de sesión (la llama /api/login) ---------------------------------
async function crearSesion(req, res, usuario) {
  const token = crypto.randomBytes(32).toString('hex');
  const agente = (req.headers['user-agent'] || '').slice(0, 255);
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim().slice(0, 45);

  await dbPromesa.query(
    `INSERT INTO sesiones
       (TOKEN_HASH, ID_USER, USERNAME, ID_ROLE, CREATION_DATE, LAST_SEEN, EXPIRES_AT, IP, USER_AGENT)
     VALUES (?, ?, ?, ?, NOW(), NOW(), DATE_ADD(NOW(), INTERVAL ? HOUR), ?, ?)`,
    [hashear(token), usuario.ID_USER, usuario.USERNAME, usuario.ID_ROLE ?? null, DURACION_HORAS, ip, agente]
  );

  ponerCookie(req, res, token);

  // Oportunista: limpia sesiones ya vencidas. Si falla no importa, es
  // mantenimiento, no parte del login.
  dbPromesa.query('DELETE FROM sesiones WHERE EXPIRES_AT < DATE_SUB(NOW(), INTERVAL 1 DAY)').catch(() => {});
}

async function cerrarSesion(req, res) {
  const token = leerCookie(req, COOKIE);
  if (token) {
    await dbPromesa.query('DELETE FROM sesiones WHERE TOKEN_HASH = ?', [hashear(token)]).catch(() => {});
  }
  borrarCookie(req, res);
}

// --- Carga de la sesión en cada petición ----------------------------------
// Deja req.sesion = { idUser, username, idRole } o null. No bloquea: de
// eso se encargan requiereSesion / requierePagina.
async function cargarSesion(req, res, next) {
  req.sesion = null;
  const token = leerCookie(req, COOKIE);
  if (!token) return next();

  try {
    const [filas] = await dbPromesa.query(
      `SELECT s.ID_SESION, s.ID_USER, s.USERNAME, s.LAST_SEEN,
              u.STATUS, dwe.ID_ROLE
         FROM sesiones s
         INNER JOIN users u ON u.ID_USER = s.ID_USER
         LEFT JOIN dw_employees dwe ON dwe.ID_DW_EMPLOYEE = u.ID_DW_EMPLOYEE
        WHERE s.TOKEN_HASH = ? AND s.EXPIRES_AT > NOW()`,
      [hashear(token)]
    );

    if (filas.length === 0) return next();
    const s = filas[0];

    // El usuario fue dado de baja mientras tenía la sesión abierta.
    if (parseInt(s.STATUS, 10) === 0) {
      await dbPromesa.query('DELETE FROM sesiones WHERE ID_SESION = ?', [s.ID_SESION]).catch(() => {});
      borrarCookie(req, res);
      return next();
    }

    req.sesion = { idUser: s.ID_USER, username: s.USERNAME, idRole: s.ID_ROLE };

    // Expiración deslizante.
    const ultimoMs = s.LAST_SEEN instanceof Date ? s.LAST_SEEN.getTime() : new Date(s.LAST_SEEN).getTime();
    if (Date.now() - ultimoMs > REFRESCO_MINUTOS * 60 * 1000) {
      dbPromesa.query(
        'UPDATE sesiones SET LAST_SEEN = NOW(), EXPIRES_AT = DATE_ADD(NOW(), INTERVAL ? HOUR) WHERE ID_SESION = ?',
        [DURACION_HORAS, s.ID_SESION]
      ).catch(() => {});
      ponerCookie(req, res, token);
    }
  } catch (error) {
    // Si la base falla, se sigue sin sesión: el guardia de abajo
    // responderá 401. Nunca dejar pasar por un error de consulta.
    console.error('Error al cargar la sesión:', error.code || '', error.message);
  }

  next();
}

// --- Guardias -------------------------------------------------------------
// Para /api: responde 401 en JSON, que es lo que el frontend sabe leer.
function requiereSesion(req, res, next) {
  if (req.sesion) return next();
  res.status(401).json({ success: false, sinSesion: true, message: 'Tu sesión expiró o no has iniciado sesión.' });
}

// Para las páginas .html: redirige al login en vez de enseñar un JSON.
function requierePagina(req, res, next) {
  if (req.sesion) return next();
  res.redirect('/index.html');
}

module.exports = {
  COOKIE,
  crearSesion,
  cerrarSesion,
  cargarSesion,
  requiereSesion,
  requierePagina
};
