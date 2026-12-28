#!/usr/bin/env node
// scripts/avisoBitacora.js — Aviso diario de la bitácora de movimientos.
//
// OJO: EN HOSTINGER ESTO NO ES LO QUE CORRE.
// El cron del servidor no hereda las variables de entorno de la
// aplicación. Se comprobó en el servidor: un cron que imprime las
// variables DB_* y MAIL_* no imprime ninguna, y en el directorio
// publicado no hay ningún .env. Así que este script, lanzado desde el
// cron de allá, no puede ni conectarse a la base ni mandar correo.
//
// Lo que corre en producción es el cron llamando por HTTP a
// POST /api/tareas/bitacora, que ejecuta esta misma lógica dentro del
// proceso web, que sí tiene las credenciales. Ver
// utils/tareasProgramadas.js, que explica el arreglo completo.
//
// Este script se conserva porque sirve donde SÍ hay un .env
// (desarrollo, o si algún día esto se muda a un servidor propio) y
// porque es la forma de correr el aviso a mano:
//
//     node scripts/avisoBitacora.js
//
// La lógica no vive aquí sino en utils/tareasProgramadas.js, a
// propósito: duplicada, el día que alguien cambie una de las dos el
// correo diría una cosa por un lado y otra por el otro.
'use strict';

require('dotenv').config();

const { db } = require('../config/db');
const { tareaBitacora } = require('../utils/tareasProgramadas');

(async () => {
  try {
    const avisos = await tareaBitacora();
    console.log(avisos.join('\n'));
    process.exitCode = 0;
  } catch (err) {
    // Tiene que terminar en error para que quede rastro en el log si el
    // SMTP o la base fallan.
    console.error('Error en el aviso de bitácora:', err.message);
    process.exitCode = 1;
  } finally {
    db.end(() => {});
  }
})();
