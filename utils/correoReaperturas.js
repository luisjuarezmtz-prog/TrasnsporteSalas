// utils/correoReaperturas.js — Aviso de solicitud de reapertura.
//
// El envío NO debe tumbar la solicitud: si el SMTP falla, la solicitud
// ya quedó registrada y se ve en el módulo de Solicitudes de
// Reapertura, que es donde se autoriza. El correo solo adelanta el
// aviso. Esto importa hoy: el SMTP de producción viene fallando con
// 535, así que el correo falla y la solicitud igual tiene que servir.
'use strict';

const { transporter, CORREO_ADMIN } = require('../config/mailer');

const CORREO_NOTIFICACIONES = 'admintransportesalas@gmail.com';

function escapar(str) {
  return String(str ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[ch]));
}

const formatMoney = (v) =>
  new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(Number(v) || 0);

function formatoFecha(valor) {
  if (!valor) return '—';
  const d = valor instanceof Date ? valor : new Date(valor);
  return isNaN(d.getTime()) ? String(valor) : d.toLocaleDateString('es-MX', { timeZone: 'UTC' });
}

// Devuelve una promesa que NUNCA rechaza: quien la llama ya respondió.
function enviarAvisoReapertura(datos) {
  const mail = {
    from: `"Sistema Transportes Salas" <${CORREO_ADMIN}>`,
    to: CORREO_NOTIFICACIONES,
    subject: `🔓 Solicitud de reapertura — Comprobación de la orden ${datos.orden}`,
    html: `
      <div style="font-family:Arial,sans-serif;max-width:640px;border:1px solid #eee;padding:20px;">
        <h2 style="color:#b8860b;margin-top:0;">🔓 Solicitud de reapertura</h2>
        <p>Se está pidiendo reabrir una comprobación de gastos que ya estaba cerrada.</p>
        <hr>
        <p><b>Orden:</b> ${escapar(datos.orden)}</p>
        <p><b>Entrega:</b> ${formatoFecha(datos.fechaEntrega)}</p>
        <p><b>Chofer:</b> ${escapar(datos.empleado || '—')}</p>
        <p><b>Gasto del viaje:</b> ${formatMoney(datos.montoGastos)}</p>
        <p><b>Solicitada por:</b> ${escapar(datos.solicitadaPor)}</p>
        <hr>
        <p><b>Motivo:</b></p>
        <p style="background:#f8f9fa;padding:12px;border-left:3px solid #b8860b;">${escapar(datos.motivo)}</p>
        <p style="margin-top:18px;">
          Para autorizarla o rechazarla, entra a
          <b>Comprobación de Gastos → Solicitudes de Reapertura</b>.
          Mientras no se autorice, la comprobación sigue cerrada.
        </p>
        <p style="margin-top:20px;font-size:12px;color:#777;">
          Enviado el ${new Date().toLocaleString('es-MX')}.<br>
          Este es un mensaje automático del Sistema de Transportes Salas.
        </p>
      </div>`,
  };

  return transporter.sendMail(mail)
    .then(() => ({ enviado: true }))
    .catch(err => {
      console.error('Error al enviar el aviso de reapertura:', err.message);
      return { enviado: false, motivo: err.message };
    });
}

module.exports = { enviarAvisoReapertura };
