// routes/bitacora.js — Configuración del aviso diario de movimientos.
//
// La bitácora se graba sola (middleware/bitacora.js) y se manda sola
// (scripts/avisoBitacora.js, desde el cron). Lo único que necesita
// pantalla es la configuración: a qué hora sale, a quién le llega y si
// está encendido. Vive dentro de Catálogos del Sistema, que ya es la
// pantalla de Administración.
//
// El botón de "enviar ahora" existe porque un aviso automático que
// nadie puede probar es un aviso en el que nadie confía: hasta que no
// llega el primero, no hay forma de saber si el SMTP, el destinatario
// y el formato están bien. Ese envío de prueba manda el correo aunque
// el día no tenga movimientos, y NO marca el día como enviado: el
// automático sale igual a su hora.
'use strict';

const express = require('express');
const router = express.Router();

const {
  leerConfig, guardarConfig, horaValida, correosValidos, ahoraEnMexico,
} = require('../utils/bitacora');
const { enviarBitacoraDelDia } = require('../utils/correoBitacora');
const { dbPromesa } = require('../config/db');

// --- LEER LA CONFIGURACIÓN ------------------------------------------------
// Devuelve también la hora de México según el servidor. No es adorno:
// el servidor de producción corre en UTC, y mostrar su hora local al
// lado de la configurada es la forma de que alguien note de inmediato
// si el desfase quedó mal calculado.
router.get('/bitacora/config', async (req, res) => {
  try {
    const config = await leerConfig();
    const ahora = await ahoraEnMexico();

    const [[ultimo]] = await dbPromesa.query(
      `SELECT FECHA, ENVIADO_EN, MOVIMIENTOS, DESTINATARIOS
         FROM bitacora_envios ORDER BY FECHA DESC LIMIT 1`).catch(() => [[null]]);
    const [[cuenta]] = await dbPromesa.query(
      'SELECT COUNT(*) AS total FROM bitacora').catch(() => [[{ total: 0 }]]);

    res.json({
      activo: String(config.bitacora_activo) === '1',
      hora: config.bitacora_hora,
      destinatarios: config.bitacora_destinatarios,
      mesesRetencion: parseInt(config.bitacora_meses_retencion, 10) || 0,
      ahoraMexico: ahora,
      ultimoEnvio: ultimo || null,
      totalMovimientos: cuenta ? cuenta.total : 0,
    });
  } catch (error) {
    console.error('Error al leer la configuración de la bitácora:', error.message);
    res.status(500).json({ success: false, message: 'No se pudo leer la configuración.' });
  }
});

// --- GUARDAR LA CONFIGURACIÓN ---------------------------------------------
router.put('/bitacora/config', async (req, res) => {
  const { activo, hora, destinatarios, mesesRetencion } = req.body || {};

  if (hora !== undefined && !horaValida(hora)) {
    return res.status(400).json({
      success: false,
      message: 'La hora debe ir en formato de 24 horas, por ejemplo 20:00.',
    });
  }

  let correos = null;
  if (destinatarios !== undefined) {
    correos = correosValidos(destinatarios);
    if (!correos) {
      return res.status(400).json({
        success: false,
        message: 'Revisa los correos: deben ir separados por coma y ser direcciones válidas.',
      });
    }
  }

  const meses = mesesRetencion === undefined ? undefined : parseInt(mesesRetencion, 10);
  if (meses !== undefined && (isNaN(meses) || meses < 0 || meses > 240)) {
    return res.status(400).json({
      success: false,
      message: 'La retención debe ser un número de meses entre 0 y 240 (0 = no borrar nunca).',
    });
  }

  try {
    const usuario = (req.sesion && req.sesion.username) || null;
    if (activo !== undefined) {
      await guardarConfig('bitacora_activo', activo ? '1' : '0', usuario);
    }
    if (hora !== undefined) {
      await guardarConfig('bitacora_hora', String(hora).trim(), usuario);
    }
    if (correos) {
      await guardarConfig('bitacora_destinatarios', correos.join(', '), usuario);
    }
    if (meses !== undefined) {
      await guardarConfig('bitacora_meses_retencion', String(meses), usuario);
    }
    res.json({ success: true, message: 'Configuración guardada.' });
  } catch (error) {
    console.error('Error al guardar la configuración de la bitácora:', error.message);
    res.status(500).json({ success: false, message: 'No se pudo guardar la configuración.' });
  }
});

// --- ENVIAR AHORA (prueba) ------------------------------------------------
router.post('/bitacora/enviar', async (req, res) => {
  try {
    const ahora = await ahoraEnMexico();
    const fecha = /^\d{4}-\d{2}-\d{2}$/.test(req.body && req.body.fecha)
      ? req.body.fecha
      : ahora.fecha;

    const r = await enviarBitacoraDelDia(fecha, { forzar: true });
    if (!r.enviado) {
      return res.status(400).json({ success: false, message: r.motivo });
    }
    res.json({
      success: true,
      message: `Correo enviado a ${r.destinatarios.join(', ')} con ${r.movimientos} movimiento(s) del ${fecha}.`,
    });
  } catch (error) {
    console.error('Error al enviar la bitácora:', error.message);
    res.status(500).json({ success: false, message: `No se pudo enviar: ${error.message}` });
  }
});

module.exports = router;
