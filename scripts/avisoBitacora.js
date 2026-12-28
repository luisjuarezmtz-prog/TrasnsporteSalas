#!/usr/bin/env node
// scripts/avisoBitacora.js — Aviso diario de la bitácora de movimientos.
//
// Va en el cron de Hostinger, no en un temporizador dentro del
// servidor: el App Manager reinicia el proceso cuando quiere, y un
// setTimeout se pierde en cada reinicio sin que nadie se entere hasta
// que alguien nota que llevan semanas sin llegar los correos.
//
// Programarlo en hPanel -> Cron Jobs, CADA DIEZ MINUTOS:
//
//     */10 * * * *  cd /home/u385690885/domains/transportesalas.com.mx/public_html && node scripts/avisoBitacora.js
//
// Cada diez minutos y no una vez al día porque la hora del envío se
// configura desde la pantalla de administración, y el cron de Hostinger
// no se entera de ese cambio. Así el cron solo pregunta "¿ya toca?" y
// quien manda es la configuración. El costo son seis consultas por hora,
// que no se notan.
//
// QUÉ HACE EN CADA CORRIDA
//   1. Si el aviso está apagado, no hace nada.
//   2. Si todavía no llega la hora configurada (en hora de México), no
//      hace nada.
//   3. Manda el reporte de hoy si no se ha mandado.
//   4. Manda los de los días anteriores (hasta una semana atrás) que
//      tengan movimientos y nunca se hayan mandado. Esto es lo que
//      recupera un día perdido porque el servidor estuvo caído a la
//      hora del envío; sin esto, ese día simplemente no se reporta
//      nunca y nadie lo nota.
//   5. Borra los movimientos más viejos que la retención configurada.
//
// La llave primaria de bitacora_envios es la que impide mandar dos
// veces el mismo día aunque el cron corra seis veces por hora: se
// inserta ANTES de dar por bueno el envío y, si ya estaba, se sale.
//
// OJO CON LA HORA QUE SE ELIJA
// El reporte sale con lo que haya pasado HASTA ese momento, porque eso
// fue lo que se pidió: el movimiento del día en curso, a las ocho de la
// noche. Lo que se capture después de esa hora no aparece en ningún
// correo, porque el día ya quedó marcado como enviado. Quien quiera el
// día completo tiene que mover la hora cerca de la medianoche desde la
// pantalla de configuración; por eso es configurable.
'use strict';

require('dotenv').config();

const { db, dbPromesa } = require('../config/db');
const { enviarBitacoraDelDia } = require('../utils/correoBitacora');
const { ahoraEnMexico, leerConfig, horaValida } = require('../utils/bitacora');

const DIAS_RECUPERACION = 7;

// Resta días a una fecha 'YYYY-MM-DD' sin pasar por Date, que con solo
// la fecha la interpreta en UTC y puede correr el día.
function restarDias(fecha, dias) {
  const d = new Date(fecha + 'T12:00:00');
  d.setDate(d.getDate() - dias);
  return [d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, '0'),
    String(d.getDate()).padStart(2, '0')].join('-');
}

// Aparta el día: devuelve true solo si este proceso fue el que logró
// insertarlo. Si otra corrida ya lo apartó, devuelve false y nadie
// manda nada. Es la red contra el correo duplicado.
async function apartar(fecha) {
  const [r] = await dbPromesa.query(
    `INSERT IGNORE INTO bitacora_envios (FECHA, ENVIADO_EN, MOVIMIENTOS)
     VALUES (?, NOW(), 0)`, [fecha]);
  return r.affectedRows === 1;
}

async function soltar(fecha) {
  await dbPromesa.query('DELETE FROM bitacora_envios WHERE FECHA = ?', [fecha]).catch(() => {});
}

async function cerrar(fecha, resultado) {
  await dbPromesa.query(
    `UPDATE bitacora_envios
        SET ENVIADO_EN = NOW(), MOVIMIENTOS = ?, DESTINATARIOS = ?
      WHERE FECHA = ?`,
    [resultado.movimientos || 0,
     (resultado.destinatarios || []).join(', ').slice(0, 255) || null,
     fecha]);
}

// Manda el reporte de un día, si es que toca. Devuelve un texto para el
// log del cron.
async function reportar(fecha) {
  if (!await apartar(fecha)) return null; // ya se había mandado
  try {
    const r = await enviarBitacoraDelDia(fecha);
    if (!r.enviado) {
      // Un día sin movimientos no manda correo, pero SÍ queda apartado:
      // así no se vuelve a intentar cada diez minutos durante toda la
      // noche preguntando por un día que no tuvo nada.
      await cerrar(fecha, { movimientos: 0 });
      return `${fecha}: ${r.motivo}`;
    }
    await cerrar(fecha, r);
    return `${fecha}: enviado, ${r.movimientos} movimiento(s) a ${r.destinatarios.join(', ')}`;
  } catch (error) {
    // Si el correo falló se suelta el día, para que la siguiente
    // corrida lo vuelva a intentar. Dejarlo apartado sería perder ese
    // reporte para siempre por una caída momentánea del SMTP.
    await soltar(fecha);
    throw error;
  }
}

async function purgar(meses) {
  if (!meses || meses <= 0) return 0;
  const [r] = await dbPromesa.query(
    'DELETE FROM bitacora WHERE FECHA_HORA < DATE_SUB(NOW(), INTERVAL ? MONTH)', [meses]);
  return r.affectedRows || 0;
}

(async () => {
  try {
    const config = await leerConfig();

    if (String(config.bitacora_activo) !== '1') {
      console.log('Aviso de bitácora desactivado; no se hace nada.');
      return;
    }

    const hora = horaValida(config.bitacora_hora) ? config.bitacora_hora : '20:00';
    const ahora = await ahoraEnMexico();

    if (ahora.hora < hora) {
      console.log(`Todavía no toca: son las ${ahora.hora} y el envío es a las ${hora} (hora de México).`);
      return;
    }

    const avisos = [];
    const deHoy = await reportar(ahora.fecha);
    if (deHoy) avisos.push(deHoy);

    // Días atrasados, del más viejo al más nuevo.
    for (let i = DIAS_RECUPERACION; i >= 1; i--) {
      const r = await reportar(restarDias(ahora.fecha, i));
      if (r) avisos.push('(atrasado) ' + r);
    }

    console.log(avisos.length ? avisos.join('\n') : 'Nada pendiente por enviar.');

    const borrados = await purgar(parseInt(config.bitacora_meses_retencion, 10));
    if (borrados) console.log(`Se depuraron ${borrados} movimiento(s) fuera de la retención.`);

    process.exitCode = 0;
  } catch (err) {
    // El cron tiene que terminar en error para que quede rastro en el
    // log si el SMTP o la base fallan.
    console.error('Error en el aviso de bitácora:', err.message);
    process.exitCode = 1;
  } finally {
    db.end(() => {});
  }
})();
