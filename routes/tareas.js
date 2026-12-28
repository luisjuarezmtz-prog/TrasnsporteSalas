// routes/tareas.js — La puerta por la que el cron pide las tareas.
//
// Va montada ANTES del guardia de sesión, junto a /login: el cron no
// inicia sesión, no tiene cookie y no puede tenerla. Por eso esta ruta
// se protege distinto, con un token en el encabezado (ver
// utils/tareasProgramadas.js, que explica por qué el cron no puede
// hacer el trabajo por su cuenta).
//
// LO QUE ALGUIEN CONSIGUE SI ADIVINA EL TOKEN
// Que se mande el reporte del día a los correos que ya están
// configurados, una sola vez, porque el día queda apartado. La
// respuesta no trae datos del sistema. No hay nada que leer, nada que
// cambiar y nada que borrar desde aquí.
//
// Sin token, o con uno que no corresponde, la respuesta es la misma 401
// seca: no se dice si la tarea existe, para no confirmarle nada a quien
// esté probando a ciegas.
'use strict';

const express = require('express');
const router = express.Router();

const { TAREAS, tokenTareas, tokenCoincide } = require('../utils/tareasProgramadas');

router.post('/tareas/:tarea', async (req, res) => {
  try {
    const esperado = await tokenTareas();
    const recibido = req.get('X-Tareas-Token') || '';
    if (!tokenCoincide(recibido, esperado)) {
      return res.status(401).json({ ok: false });
    }

    const tarea = TAREAS[req.params.tarea];
    if (!tarea) return res.status(404).json({ ok: false, message: 'Tarea desconocida.' });

    const avisos = await tarea();
    // El resultado se deja también en el log del servidor: la salida
    // que guarda el cron de Hostinger es de una sola línea, así que
    // cuando algo salga raro, el detalle hay que buscarlo aquí.
    console.log('[tareas] ' + req.params.tarea + ': ' + avisos.join(' | '));
    res.json({ ok: true, tarea: req.params.tarea, avisos });
  } catch (error) {
    console.error('[tareas] error en', req.params.tarea, ':', error.message);
    res.status(500).json({ ok: false, message: error.message });
  }
});

module.exports = router;
