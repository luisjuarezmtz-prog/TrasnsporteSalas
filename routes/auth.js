// routes/auth.js — Autenticación de usuarios
'use strict';

const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const { db, dbPromesa } = require('../config/db');
const { crearSesion, cerrarSesion } = require('../middleware/sesion');
const { registrar: registrarBitacora } = require('../utils/bitacora');

const SALT_ROUNDS = 10;

// Detecta si un valor guardado en PASSWORD ya es un hash de bcrypt
// (siempre empieza con $2a$, $2b$ o $2y$) en vez de texto plano.
function esHashBcrypt(valor) {
  return typeof valor === 'string' && /^\$2[aby]\$/.test(valor);
}

// --- Freno a los intentos fallidos ---------------------------------------
// La contraseña es ahora la única puerta del sistema, así que no puede
// quedar expuesta a que alguien pruebe claves sin límite. Se cuenta por
// IP + usuario: 8 intentos fallidos bloquean 15 minutos. Un acierto
// limpia el contador.
//
// Va en memoria, no en base: un reinicio borra los contadores, pero eso
// solo perdona intentos, nunca concede acceso. No vale la pena una tabla.
const MAX_INTENTOS = 8;
const BLOQUEO_MS = 15 * 60 * 1000;
const intentos = new Map();

function llaveIntento(req, username) {
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  return `${ip}|${String(username).toLowerCase()}`;
}

function bloqueado(llave) {
  const reg = intentos.get(llave);
  if (!reg) return 0;
  if (reg.fallos < MAX_INTENTOS) return 0;
  const restante = reg.hasta - Date.now();
  if (restante <= 0) { intentos.delete(llave); return 0; }
  return Math.ceil(restante / 60000);
}

function anotarFallo(llave) {
  const reg = intentos.get(llave) || { fallos: 0, hasta: 0 };
  reg.fallos += 1;
  reg.hasta = Date.now() + BLOQUEO_MS;
  intentos.set(llave, reg);
  // Poda para que el Map no crezca sin control.
  if (intentos.size > 5000) {
    for (const [k, v] of intentos) if (v.hasta < Date.now()) intentos.delete(k);
  }
}

// --- RUTA 1: LOGIN --------------------------------------------------------
// Al validar la contraseña se crea una sesión de servidor y el token
// viaja en una cookie httpOnly (ver middleware/sesion.js). El frontend ya
// NO decide quién eres: el servidor lo sabe en cada petición.
//
// La contraseña puede venir en dos formatos en la base de datos:
//   - Hash de bcrypt -> se valida con bcrypt.compare.
//   - Texto plano (usuarios antiguos) -> se compara tal cual Y se
//     reemplaza por un hash en ese momento, para que la contraseña deje
//     de estar legible en la base sin molestar al usuario.
router.post('/login', (req, res) => {
  const { username, password } = req.body;

  if (!username || !password) {
    return res.status(400).json({ message: 'Usuario y contraseña son obligatorios.' });
  }

  const llave = llaveIntento(req, username);
  const minutos = bloqueado(llave);
  if (minutos > 0) {
    return res.status(429).json({ message: `Demasiados intentos fallidos. Vuelve a intentar en ${minutos} minuto${minutos === 1 ? '' : 's'}.` });
  }

  const query = 'SELECT * FROM users U inner join dw_employees de on U.ID_DW_EMPLOYEE= de.ID_DW_EMPLOYEE WHERE USERNAME = ?';
  db.execute(query, [username], async (err, results) => {
    if (err) {
      console.error('Error de consulta en /api/login:', err.code, err.message);
      return res.status(500).json({ message: 'Error en el servidor' });
    }
    if (results.length === 0) {
      anotarFallo(llave);
      return res.status(401).json({ message: 'Credenciales incorrectas' });
    }

    const user = results[0];

    try {
      const eraTextoPlano = !esHashBcrypt(user.PASSWORD);
      const claveValida = eraTextoPlano
        ? password === user.PASSWORD
        : await bcrypt.compare(password, user.PASSWORD);

      if (!claveValida) {
        anotarFallo(llave);
        return res.status(401).json({ message: 'Credenciales incorrectas' });
      }
      if (parseInt(user.STATUS) === 0) return res.status(403).json({ message: 'Usuario inactivo' });

      intentos.delete(llave);

      // Migración silenciosa a bcrypt. Si falla, no se interrumpe el
      // login: la contraseña sigue sirviendo, solo queda sin encriptar.
      if (eraTextoPlano) {
        try {
          const hash = await bcrypt.hash(password, SALT_ROUNDS);
          await dbPromesa.query('UPDATE users SET PASSWORD = ? WHERE ID_USER = ?', [hash, user.ID_USER]);
        } catch (e) {
          console.error('No se pudo encriptar la contraseña de', user.USERNAME, e.message);
        }
      }

      await crearSesion(req, res, user);

      // El inicio de sesión se registra aquí y no en el middleware de
      // bitácora porque /login es de las tres rutas públicas: corre
      // antes del guardia, así que aquel nunca la ve. Solo se anota el
      // acceso logrado; los intentos fallidos ya tienen su propio
      // control de bloqueo más arriba y meterlos al correo diario lo
      // llenaría de ruido.
      registrarBitacora({
        idUser: user.ID_USER,
        usuario: user.USERNAME,
        modulo: null,
        accion: 'ACCESO',
        metodo: 'POST',
        ruta: '/login',
        descripcion: 'Inicio de sesión',
        estado: 200,
        ip: (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '')
          .split(',')[0].trim(),
      });

      return res.status(200).json({ message: 'Bienvenido', user: user.USERNAME, rol: user.ID_ROLE });
    } catch (error) {
      console.error('Error al validar contraseña:', error);
      return res.status(500).json({ message: 'Error en el servidor' });
    }
  });
});

// --- RUTA 2: CERRAR SESIÓN ------------------------------------------------
router.post('/logout', async (req, res) => {
  try {
    await cerrarSesion(req, res);
  } catch (error) {
    console.error('Error al cerrar sesión:', error.message);
  }
  res.json({ success: true });
});

// --- RUTA 3: QUIÉN SOY ----------------------------------------------------
// El frontend la usa para saber si la sesión sigue viva y para pintar el
// nombre y el rol sin tener que confiar en localStorage.
router.get('/sesion', (req, res) => {
  if (!req.sesion) {
    return res.status(401).json({ success: false, sinSesion: true, message: 'Sin sesión.' });
  }
  res.json({ success: true, user: req.sesion.username, rol: req.sesion.idRole });
});

module.exports = router;
