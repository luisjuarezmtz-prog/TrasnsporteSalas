// utils/correoBitacora.js — El aviso diario de movimientos.
//
// Lo usan dos entradas: el cron (scripts/avisoBitacora.js) y el botón
// de "enviar ahora" de la pantalla de configuración
// (routes/bitacora.js). El cuerpo se arma una sola vez aquí para que el
// correo de prueba sea idéntico al de las ocho de la noche; si no, se
// prueba una cosa y se manda otra.
'use strict';

const { transporter, REMITENTE_DEFAULT } = require('../config/mailer');
const { dbPromesa } = require('../config/db');
const {
  movimientosDelDia, leerConfig, correosValidos,
} = require('./bitacora');

// Cuántos renglones de detalle caben en el correo. Un día normal no
// llega ni cerca; el tope existe para que un día raro (una carga
// masiva, un script repetido) no mande un correo de varios megas que
// el servidor de correo rebote y acabe sin avisar de nada.
const TOPE_DETALLE = 500;

const COLOR_ACCION = {
  ALTA: '#1e7e34',
  CAMBIO: '#b8860b',
  BAJA: '#c0392b',
  ACCESO: '#2c6fa8',
};

function escapar(texto) {
  return String(texto ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function fechaLarga(iso) {
  const [a, m, d] = String(iso).slice(0, 10).split('-');
  const meses = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio',
    'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
  return `${Number(d)} de ${meses[Number(m) - 1]} de ${a}`;
}

// Los nombres bonitos de los módulos salen de la misma tabla que
// alimenta el menú, no de una lista aparte: así, si mañana le cambian
// el nombre a un módulo, el correo lo dice igual que la pantalla.
//
// Se traen en consulta propia y no con un JOIN contra la bitácora a
// propósito: c_system_modules es una tabla vieja en latin1 y la
// bitácora nace en utf8mb4, y comparar columnas de distinta collation
// truena con "Illegal mix of collations". Resolverlo en JavaScript
// cuesta una consulta trivial y no ata las dos tablas.
async function nombresDeModulos() {
  const mapa = {};
  try {
    const [filas] = await dbPromesa.query(
      'SELECT MODULE_KEY, MODULE_LABEL FROM c_system_modules');
    filas.forEach(f => { mapa[f.MODULE_KEY] = f.MODULE_LABEL || f.MODULE_KEY; });
  } catch (error) {
    console.error('[bitacora] no se pudieron leer los nombres de módulos:',
      error.code || '', error.message);
  }
  return mapa;
}

// ── Resúmenes ────────────────────────────────────────────────────────
function agrupar(movimientos, campo, etiquetaVacia) {
  const mapa = new Map();
  movimientos.forEach(m => {
    const llave = m[campo] || etiquetaVacia;
    const actual = mapa.get(llave) || { total: 0, ALTA: 0, CAMBIO: 0, BAJA: 0, ACCESO: 0 };
    actual.total++;
    if (actual[m.ACCION] !== undefined) actual[m.ACCION]++;
    mapa.set(llave, actual);
  });
  return [...mapa.entries()].sort((a, b) => b[1].total - a[1].total);
}

function tablaResumenModulos(movimientos, nombres) {
  const filas = agrupar(movimientos, 'MODULO', '__sin__').map(([llave, c]) => {
    const nombre = llave === '__sin__' ? 'Acceso al sistema' : (nombres[llave] || llave);
    return `
      <tr>
        <td style="padding:7px 10px;border:1px solid #ddd;">${escapar(nombre)}</td>
        <td style="padding:7px 10px;border:1px solid #ddd;text-align:center;">${c.ALTA || ''}</td>
        <td style="padding:7px 10px;border:1px solid #ddd;text-align:center;">${c.CAMBIO || ''}</td>
        <td style="padding:7px 10px;border:1px solid #ddd;text-align:center;">${c.BAJA || ''}</td>
        <td style="padding:7px 10px;border:1px solid #ddd;text-align:center;font-weight:bold;">${c.total}</td>
      </tr>`;
  }).join('');

  return `
    <table style="border-collapse:collapse;width:100%;font-size:13px;margin-bottom:26px;">
      <thead>
        <tr style="background:#f3f4f6;">
          <th style="padding:7px 10px;border:1px solid #ddd;text-align:left;">Módulo</th>
          <th style="padding:7px 10px;border:1px solid #ddd;">Altas</th>
          <th style="padding:7px 10px;border:1px solid #ddd;">Cambios</th>
          <th style="padding:7px 10px;border:1px solid #ddd;">Bajas</th>
          <th style="padding:7px 10px;border:1px solid #ddd;">Total</th>
        </tr>
      </thead>
      <tbody>${filas}</tbody>
    </table>`;
}

function tablaResumenPersonas(movimientos) {
  const filas = agrupar(movimientos, 'USUARIO', 'sin identificar').map(([llave, c]) => `
      <tr>
        <td style="padding:7px 10px;border:1px solid #ddd;">${escapar(llave)}</td>
        <td style="padding:7px 10px;border:1px solid #ddd;text-align:center;">${c.ACCESO || ''}</td>
        <td style="padding:7px 10px;border:1px solid #ddd;text-align:center;font-weight:bold;">${c.total}</td>
      </tr>`).join('');

  return `
    <table style="border-collapse:collapse;width:100%;font-size:13px;margin-bottom:26px;">
      <thead>
        <tr style="background:#f3f4f6;">
          <th style="padding:7px 10px;border:1px solid #ddd;text-align:left;">Usuario</th>
          <th style="padding:7px 10px;border:1px solid #ddd;">Entradas</th>
          <th style="padding:7px 10px;border:1px solid #ddd;">Movimientos</th>
        </tr>
      </thead>
      <tbody>${filas}</tbody>
    </table>`;
}

function tablaDetalle(movimientos, nombres) {
  const recortado = movimientos.length > TOPE_DETALLE;
  const visibles = recortado ? movimientos.slice(0, TOPE_DETALLE) : movimientos;

  const filas = visibles.map(m => {
    const modulo = m.MODULO ? (nombres[m.MODULO] || m.MODULO) : 'Acceso al sistema';
    const ref = m.REFERENCIA ? ` <span style="color:#777;">(#${escapar(m.REFERENCIA)})</span>` : '';
    return `
      <tr>
        <td style="padding:6px 9px;border:1px solid #e5e5e5;white-space:nowrap;">${escapar(m.HORA)}</td>
        <td style="padding:6px 9px;border:1px solid #e5e5e5;">${escapar(m.USUARIO || 'sin identificar')}</td>
        <td style="padding:6px 9px;border:1px solid #e5e5e5;">${escapar(modulo)}</td>
        <td style="padding:6px 9px;border:1px solid #e5e5e5;color:${COLOR_ACCION[m.ACCION] || '#333'};font-weight:bold;white-space:nowrap;">${escapar(m.ACCION)}</td>
        <td style="padding:6px 9px;border:1px solid #e5e5e5;">${escapar(m.DESCRIPCION || '')}${ref}</td>
      </tr>`;
  }).join('');

  const aviso = recortado
    ? `<p style="font-size:12px;color:#c0392b;margin:10px 0 0;">
         Se muestran los primeros ${TOPE_DETALLE} de ${movimientos.length} movimientos.
         Los demás quedaron registrados en la bitácora.
       </p>`
    : '';

  return `
    <table style="border-collapse:collapse;width:100%;font-size:12.5px;">
      <thead>
        <tr style="background:#f3f4f6;">
          <th style="padding:6px 9px;border:1px solid #ddd;text-align:left;">Hora</th>
          <th style="padding:6px 9px;border:1px solid #ddd;text-align:left;">Usuario</th>
          <th style="padding:6px 9px;border:1px solid #ddd;text-align:left;">Módulo</th>
          <th style="padding:6px 9px;border:1px solid #ddd;text-align:left;">Acción</th>
          <th style="padding:6px 9px;border:1px solid #ddd;text-align:left;">Qué se hizo</th>
        </tr>
      </thead>
      <tbody>${filas}</tbody>
    </table>${aviso}`;
}

function construirHtml(fecha, movimientos, nombres) {
  const personas = new Set(movimientos.map(m => m.USUARIO || 'sin identificar')).size;

  return `
    <div style="font-family:Arial,Helvetica,sans-serif;max-width:860px;border:1px solid #eee;padding:22px;">
      <h2 style="margin:0 0 4px;color:#1f2937;">Bitácora de movimientos</h2>
      <p style="margin:0 0 20px;color:#555;">
        ${fechaLarga(fecha)} &middot;
        <b>${movimientos.length}</b> movimiento${movimientos.length === 1 ? '' : 's'} de
        <b>${personas}</b> usuario${personas === 1 ? '' : 's'}
      </p>

      <h3 style="margin:0 0 8px;font-size:15px;color:#1f2937;">Por módulo</h3>
      ${tablaResumenModulos(movimientos, nombres)}

      <h3 style="margin:0 0 8px;font-size:15px;color:#1f2937;">Por usuario</h3>
      ${tablaResumenPersonas(movimientos)}

      <h3 style="margin:0 0 8px;font-size:15px;color:#1f2937;">Detalle del día</h3>
      ${tablaDetalle(movimientos, nombres)}

      <p style="font-size:11.5px;color:#888;margin-top:22px;border-top:1px solid #eee;padding-top:12px;">
        Horas en hora de México. Solo se registran los movimientos que modifican
        datos (altas, cambios y bajas) y los inicios de sesión; las consultas no.
        Enviado automáticamente por el sistema de Transportes Salas.
      </p>
    </div>`;
}

// Arma asunto y cuerpo. Separado del envío a propósito: así las
// pruebas pueden revisar que el correo diga lo que debe sin mandar
// correo de verdad a nadie.
function armarCorreo(fecha, movimientos, nombres) {
  const asunto = `Bitácora ${fecha} — ${movimientos.length} movimiento${movimientos.length === 1 ? '' : 's'}`;
  const html = movimientos.length
    ? construirHtml(fecha, movimientos, nombres)
    : `<div style="font-family:Arial,sans-serif;padding:20px;">
         <h2 style="color:#1f2937;margin:0 0 8px;">Bitácora de movimientos</h2>
         <p>No hubo movimientos el ${fechaLarga(fecha)}.</p>
         <p style="font-size:12px;color:#888;">Correo de prueba enviado desde la pantalla de configuración.</p>
       </div>`;
  return { asunto, html };
}

// ── Envío ────────────────────────────────────────────────────────────
// `forzar` es para el botón de prueba de la pantalla: manda el correo
// aunque ese día no haya habido un solo movimiento, que es justo lo que
// alguien necesita para comprobar que el correo llega. El envío
// automático, en cambio, no manda nada un día sin movimientos: un
// correo diario que casi siempre dice "no pasó nada" se vuelve ruido y
// la gente deja de abrirlo, que es como se pierde el que sí importa.
async function enviarBitacoraDelDia(fecha, opciones = {}) {
  const config = await leerConfig();
  const destinatarios = correosValidos(config.bitacora_destinatarios);
  if (!destinatarios) {
    return { enviado: false, motivo: 'No hay destinatarios válidos configurados.' };
  }

  const movimientos = await movimientosDelDia(fecha);
  if (!movimientos.length && !opciones.forzar) {
    return { enviado: false, motivo: `Sin movimientos el ${fecha}.`, movimientos: 0 };
  }

  const nombres = await nombresDeModulos();
  const { asunto, html } = armarCorreo(fecha, movimientos, nombres);

  await transporter.sendMail({
    from: REMITENTE_DEFAULT,
    to: destinatarios.join(', '),
    subject: asunto,
    html,
  });

  return {
    enviado: true,
    fecha,
    movimientos: movimientos.length,
    destinatarios,
  };
}

module.exports = { enviarBitacoraDelDia, armarCorreo, nombresDeModulos, TOPE_DETALLE };
