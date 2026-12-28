// routes/cajaAhorroExterno.js — Caja de ahorro de Personal Externo
// Mismo patrón que routes/cajaAhorro.js (empleados).
'use strict';

const express = require('express');
const router = express.Router();
const { dbPromesa } = require('../config/db');

// Los años que existen, y cuáles ya se cerraron. Mismo criterio que en
// empleados (routes/cajaAhorro.js): la pantalla arma su selector con
// esto y se para en el año abierto, no en el año en curso, que puede
// estar cerrado ya.
router.get('/caja-ahorro-externo/anios', async (req, res) => {
  try {
    const [rows] = await dbPromesa.query(`
      SELECT ca.ano AS anio, COUNT(*) AS cuantas,
             EXISTS (SELECT 1 FROM cierre_anio ci
                      WHERE ci.ANIO = ca.ano AND ci.AMBITO = 'EXTERNOS') AS cerrado
        FROM caja_ahorro_externo ca
       GROUP BY ca.ano
       ORDER BY ca.ano DESC`);
    const anios = rows.map(r => ({
      anio: Number(r.anio), cuantas: Number(r.cuantas), cerrado: !!Number(r.cerrado)
    }));

    const abiertos = anios.filter(a => !a.cerrado).map(a => a.anio);
    let porOmision;

    if (abiertos.length) {
      porOmision = Math.min(...abiertos);
    } else if (anios.length) {
      // Todos cerrados: se propone el siguiente al último y se agrega al
      // selector aunque no tenga a nadie, que es justo donde hay que dar
      // de alta.
      porOmision = Math.max(...anios.map(a => a.anio)) + 1;
      anios.unshift({ anio: porOmision, cuantas: 0, cerrado: false });
    } else {
      // Ni una sola caja: no hay años de donde partir. El año en curso
      // sirve, salvo que ya se haya cerrado — que es justo el estado en
      // que quedó producción al vaciar el año nuevo. Entonces el año de
      // trabajo es el siguiente al último cerrado.
      const [cerr] = await dbPromesa.query(
        'SELECT COALESCE(MAX(ANIO), 0) ultimo FROM cierre_anio WHERE AMBITO = ?', ['EXTERNOS']);
      porOmision = Math.max(new Date().getFullYear(), Number(cerr[0].ultimo) + 1);
      anios.push({ anio: porOmision, cuantas: 0, cerrado: false });
    }

    res.json({ anios, porOmision });
  } catch (err) {
    console.error('Error al obtener los años de caja de ahorro externa:', err);
    res.status(500).json({ success: false, message: 'Error al obtener los años.' });
  }
});

// Traía la tabla entera, de todos los años, bajo un título que dice
// "activa". Con el año siguiente creado por el cierre la lista quedaba
// con los dos revueltos, y de ahí a borrar el año viejo creyendo que
// sobra hay un paso: borrar una caja se lleva TODOS sus abonos, que es
// el historial del dinero. Por omisión se devuelve un solo año.
router.get('/caja-ahorro-externo', async (req, res) => {
  try {
    const pedido = String(req.query.anio || '').trim().toLowerCase();
    const todos = pedido === 'todos';
    const anio = /^\d{4}$/.test(pedido) ? Number(pedido) : new Date().getFullYear();

    const query = `
            SELECT ca.id_caja_ahorro_externo as id, ca.ID_EXTERNO, CONCAT(p.FIRST_NAME, ' ', p.PARENTAL_LAST) AS EXTERNO, monto,
            ano AS fecha, COALESCE(ab.TOTAL_ABONADO, 0) AS total_abonado
            FROM caja_ahorro_externo ca
            INNER JOIN personal_externo p
             ON ca.ID_EXTERNO = p.ID_EXTERNO
            LEFT JOIN (
                SELECT ID_CAJA_AHORRO_EXTERNO, SUM(MONTO_ABONO) AS TOTAL_ABONADO
                FROM caja_ahorro_externo_abonos
                GROUP BY ID_CAJA_AHORRO_EXTERNO
            ) ab ON ab.ID_CAJA_AHORRO_EXTERNO = ca.id_caja_ahorro_externo
            ${todos ? '' : 'WHERE ca.ano = ?'}
            ORDER BY ca.ano DESC, ca.id_caja_ahorro_externo DESC
        `;
    const [rows] = await dbPromesa.query(query, todos ? [] : [anio]);
    res.json(rows);
  } catch (error) {
    console.error('Error al obtener cajas de ahorro de personal externo:', error);
    res.status(500).json({ error: 'Error en el servidor' });
  }
});

// --- ABONOS A LA CAJA DE AHORRO (registro manual, Personal Externo no
// tiene nómina que descuente sola cada periodo) ---
router.get('/caja-ahorro-externo/:id/abonos', async (req, res) => {
  const { id } = req.params;
  try {
    const [rows] = await dbPromesa.query(
      'SELECT ID_ABONO, MONTO_ABONO, USUARIO, FECHA_CREACION FROM caja_ahorro_externo_abonos WHERE ID_CAJA_AHORRO_EXTERNO = ? ORDER BY FECHA_CREACION DESC',
      [id]
    );
    res.json(rows);
  } catch (error) {
    console.error('Error al consultar abonos de caja de ahorro:', error);
    res.status(500).json({ error: 'Error en el servidor' });
  }
});

router.post('/caja-ahorro-externo/:id/abono', async (req, res) => {
  const { id } = req.params;
  const monto = parseFloat(req.body.monto);
  const username = req.body.username || 'Sistema';

  if (!(monto > 0)) {
    return res.status(400).json({ error: 'El monto del abono debe ser mayor a 0.' });
  }

  try {
    const [result] = await dbPromesa.query(
      'INSERT INTO caja_ahorro_externo_abonos (ID_CAJA_AHORRO_EXTERNO, MONTO_ABONO, USUARIO, FECHA_CREACION) VALUES (?, ?, ?, NOW())',
      [id, monto, username]
    );
    res.status(201).json({ id: result.insertId, mensaje: 'Abono registrado correctamente.' });
  } catch (error) {
    console.error('Error al registrar abono de caja de ahorro:', error);
    res.status(500).json({ error: 'Error al guardar el abono en la base de datos' });
  }
});

router.post('/caja-ahorro-externo', async (req, res) => {
  const { externoId, monto, fecha } = req.body;

  if (!externoId || !monto || !fecha) {
    return res.status(400).json({ error: 'Todos los campos son obligatorios.' });
  }

  try {
    const query = `
            INSERT INTO caja_ahorro_externo (ID_EXTERNO, monto, ano)
            VALUES (?, ?, ?)
        `;
    const [result] = await dbPromesa.query(query, [externoId, monto, fecha]);

    res.status(201).json({ id: result.insertId, mensaje: 'Caja de ahorro registrada' });
  } catch (error) {
    console.error('Error al insertar caja de ahorro de personal externo:', error);
    res.status(500).json({ error: 'Error al guardar el registro en la base de datos' });
  }
});

router.put('/caja-ahorro-externo/:id', async (req, res) => {
  const idCaja = req.params.id;
  const { externoId, monto, fecha } = req.body;

  try {
    const query = `
            UPDATE caja_ahorro_externo
            SET ID_EXTERNO = ?, monto = ?, ano = ?
            WHERE id_caja_ahorro_externo = ?
        `;
    const [result] = await dbPromesa.query(query, [externoId, monto, fecha, idCaja]);

    if (result.affectedRows === 0) {
      return res.status(404).json({ error: 'El registro no existe.' });
    }

    res.json({ mensaje: 'Registro actualizado con éxito' });
  } catch (error) {
    console.error('Error al actualizar caja de ahorro de personal externo:', error);
    res.status(500).json({ error: 'Error al actualizar en la base de datos' });
  }
});

// Borrar una caja se lleva TODOS sus abonos, que son el historial del
// dinero que esa persona metió. Si el año ya se cerró, ese historial es
// lo que respalda el cierre: cuánto tenía cada quien, qué se le aplicó a
// su préstamo y qué se le entregó. Por eso un año cerrado no se toca.
//
// No es hipotético: en producción se borraron las cajas de externos de
// 2026 después de cerrarlo y se fueron con ellas $70,000 de abonos, sin
// respaldo que los trajera de vuelta. Los totales se salvaron de milagro
// porque cierre_anio_detalle los guarda aparte.
async function anioCerrado(idCaja) {
  const [filas] = await dbPromesa.query(
    `SELECT ca.ano,
            EXISTS (SELECT 1 FROM cierre_anio ci
                     WHERE ci.ANIO = ca.ano AND ci.AMBITO = 'EXTERNOS') AS cerrado
       FROM caja_ahorro_externo ca
      WHERE ca.id_caja_ahorro_externo = ?`, [idCaja]);
  if (!filas.length) return null;
  return { anio: Number(filas[0].ano), cerrado: !!Number(filas[0].cerrado) };
}

router.delete('/caja-ahorro-externo/:id', async (req, res) => {
  const idCaja = req.params.id;

  try {
    const estado = await anioCerrado(idCaja);
    if (estado && estado.cerrado) {
      return res.status(409).json({
        error: `El año ${estado.anio} ya se cerró. Esta caja y sus abonos son el ` +
               `respaldo de ese cierre, así que no se pueden borrar.`
      });
    }

    await dbPromesa.query('DELETE FROM caja_ahorro_externo_abonos WHERE ID_CAJA_AHORRO_EXTERNO = ?', [idCaja]);
    const [result] = await dbPromesa.query('DELETE FROM caja_ahorro_externo WHERE id_caja_ahorro_externo = ?', [idCaja]);

    if (result.affectedRows === 0) {
      return res.status(404).json({ error: 'No se encontró el registro para eliminar.' });
    }

    res.json({ mensaje: 'Registro eliminado exitosamente.' });
  } catch (error) {
    console.error('Error al eliminar caja de ahorro de personal externo:', error);
    res.status(500).json({ error: 'Error al eliminar de la base de datos' });
  }
});

module.exports = router;
