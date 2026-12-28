// server.js — Punto de entrada de la aplicación (Transportes Salas)
'use strict';

require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const { cargarSesion, requiereSesion, requierePagina } = require('./middleware/sesion');
const { requierePermiso, revisarCobertura } = require('./middleware/permisos');
const { registrarEnBitacora } = require('./middleware/bitacora');

const app = express();

// En producción la app vive detrás del proxy de Hostinger. Sin esto,
// req.secure siempre sería false y la cookie de sesión nunca llevaría el
// atributo Secure.
app.set('trust proxy', 1);

// CORS sin credenciales a propósito: así el navegador NO manda la cookie
// de sesión en peticiones que vengan de otro sitio. Es la primera
// defensa contra que una página ajena llame a esta API por ti.
app.use(cors());
app.use(express.json({ limit: '5mb' }));

// Identifica al usuario en cada petición (deja req.sesion). No bloquea:
// de eso se encargan los guardias de abajo.
app.use(cargarSesion);

// ── Quién puede ver qué ───────────────────────────────────────────────────
// index.html es el login y tiene que ser público. El resto de las
// páginas exigen sesión. Los archivos de apoyo (css/, js/, imagenes/)
// se dejan abiertos: no contienen datos, y el login los necesita.
app.get('/', (req, res, next) => {
  // Si ya iniciaste sesión, no tiene caso volver a ver el login.
  if (req.sesion) return res.redirect('/dashboard.html');
  next();
});

// La ruta se normaliza antes de decidir. req.path llega SIN decodificar,
// pero express.static sí decodifica: sin esto, pedir /dashboard%2Ehtml
// se saltaba el guardia y el archivo se servía igual. Y se pasa a
// minúsculas porque en Windows el sistema de archivos no distingue
// mayúsculas, así que /DASHBOARD.HTML también se serviría.
function rutaNormalizada(req) {
  try { return decodeURIComponent(req.path).toLowerCase(); }
  catch { return req.path.toLowerCase(); }
}

app.use((req, res, next) => {
  const ruta = rutaNormalizada(req);
  if (!ruta.endsWith('.html')) return next();
  if (ruta === '/index.html') return next();
  return requierePagina(req, res, next);
});

// Solo se sirve la carpeta public/ (HTML, CSS, JS del cliente e imágenes).
// El código del servidor (config/, routes/, .env) ya NO es accesible por HTTP.
//
// Las pantallas se piden con `no-cache`. No es que no se guarden: el
// navegador puede conservarlas, pero tiene que preguntar si cambiaron
// antes de usarlas, y el ETag hace que la respuesta sea un 304 vacío
// cuando no cambió. Sin esto el navegador se queda con la copia vieja
// después de un despliegue y la gente ve la pantalla anterior sin
// manera de saber por qué; ya pasó con el módulo de caja de ahorro.
// El CSS, el JS y las imágenes se quedan con el comportamiento normal.
app.use(express.static(path.join(__dirname, 'public'), {
  setHeaders: (res, ruta) => {
    if (ruta.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
  }
}));

// Archivos subidos (tarjetas de circulación, etc.). Son documentos de la
// empresa: exigen sesión igual que cualquier otro dato.
const { UPLOADS_DIR } = require('./routes/checks');
app.use('/uploads', requiereSesion, express.static(UPLOADS_DIR));

// ── Rutas públicas de la API ──────────────────────────────────────────────
// Login, logout y "quién soy". Son las únicas que se pueden llamar sin
// haber iniciado sesión; todo lo demás pasa por el guardia de abajo.
app.use('/api', require('./routes/auth'));

// Tareas programadas. Tambien publica, y por la misma razon que /login:
// quien la llama es el cron del servidor, que no inicia sesion ni puede.
// Se protege con un token propio; ver routes/tareas.js.
app.use('/api', require('./routes/tareas'));

// ── A partir de aquí, TODO /api exige sesión y permiso ────────────────────
// Dos líneas que cubren los 210 endpoints. Importa que estén antes de los
// `app.use` que siguen: una ruta nueva queda cubierta sola, sin que nadie
// tenga que acordarse de hacerlo.
//
//   requiereSesion  -> quién eres        (middleware/sesion.js)
//   requierePermiso -> qué puedes tocar  (middleware/permisos.js)
app.use('/api', requiereSesion);
app.use('/api', requierePermiso);

// ── Bitácora de movimientos ───────────────────────────────────────────────
// Va DESPUÉS de los dos guardias a propósito: cuando llega aquí ya se
// sabe quién es y ya se sabe que tenía permiso, así que lo que se
// registra son movimientos reales y no intentos rechazados. Y va antes
// de los routers para que un endpoint nuevo quede registrado solo, sin
// que nadie tenga que acordarse.
app.use('/api', registrarEnBitacora);

// ── Rutas de la API, agrupadas por dominio ────────────────────────────────
app.use('/api', require('./routes/catalogos'));
app.use('/api', require('./routes/empleados'));
app.use('/api', require('./routes/vacaciones'));
app.use('/api', require('./routes/personalExterno'));
app.use('/api', require('./routes/prestamosExterno'));
app.use('/api', require('./routes/cajaAhorroExterno'));
app.use('/api', require('./routes/roles'));
app.use('/api', require('./routes/usuarios'));
app.use('/api', require('./routes/viajes'));
app.use('/api', require('./routes/movimientos'));
app.use('/api', require('./routes/tarimas'));
app.use('/api', require('./routes/nomina'));
app.use('/api', require('./routes/prestamos'));
app.use('/api', require('./routes/cajaAhorro'));
app.use('/api', require('./routes/cierreAnio'));
app.use('/api', require('./routes/cxc'));
app.use('/api', require('./routes/proveedores'));
app.use('/api', require('./routes/catalogosAdmin'));
app.use('/api', require('./routes/bitacora'));
app.use('/api', require('./routes/reportes'));
app.use('/api', require('./routes/trailers'));
app.use('/api', require('./routes/trailerChecks'));
app.use('/api', require('./routes/trailerSeguros'));
app.use('/api', require('./routes/mantenimientos'));
app.use('/api', require('./routes/vencimientos'));
app.use('/api', require('./routes/comprobacionGastos'));
app.use('/api', require('./routes/pagosProveedores'));
app.use('/api', require('./routes/banco'));
app.use('/api', require('./routes/checks').router);

// Ruta heredada que el frontend original llama sin el prefijo /api
app.use('/', requiereSesion, require('./routes/nomina').rootRouter);

// Avisa si quedó algún endpoint montado que la tabla de permisos no
// declara. Esos responderían 403, así que vale más enterarse al arrancar
// que cuando alguien lo reporte.
revisarCobertura(app);

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`🚀 Servidor activo en http://localhost:${PORT}`));
