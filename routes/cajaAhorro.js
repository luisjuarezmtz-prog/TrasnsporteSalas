// routes/cajaAhorro.js — Caja de ahorro de empleados
'use strict';

const express = require('express');
const router = express.Router();
const { dbPromesa } = require('../config/db');

// Los años que existen, y cuáles ya se cerraron.
//
// La pantalla arma su selector con esto en vez de adivinar años a partir
// de la fecha, y elige por omisión el año que sigue ABIERTO. Un año
// cerrado ya no tiene cajas activas: sus montos se repartieron o se
// aplicaron a préstamos, y seguir mostrándolo bajo un título que dice
// "activa" hace pensar que el cierre no funcionó. Eso fue justo lo que
// pasó al cerrar 2026 el 27 de diciembre: el año en curso seguía siendo
// 2026, así que la pantalla mostraba cajas ya liquidadas.
router.get('/caja-ahorro/anios', async (req, res) => {
  try {
    const [rows] = await dbPromesa.query(`
      SELECT ca.ano AS anio, COUNT(*) AS cuantas,
             EXISTS (SELECT 1 FROM cierre_anio ci
                      WHERE ci.ANIO = ca.ano AND ci.AMBITO = 'EMPLEADOS') AS cerrado
        FROM caja_ahorro ca
       GROUP BY ca.ano
       ORDER BY ca.ano DESC`);
    const anios = rows.map(r => ({
      anio: Number(r.anio), cuantas: Number(r.cuantas), cerrado: !!Number(r.cerrado)
    }));
    // El abierto más antiguo: si 2026 ya se cerró y 2027 está abierto,
    // se trabaja sobre 2027. Si todos están cerrados, el más reciente.
    const abiertos = anios.filter(a => !a.cerrado).map(a => a.anio);
    const porOmision = abiertos.length ? Math.min(...abiertos)
      : (anios.length ? anios[0].anio : new Date().getFullYear());
    res.json({ anios, porOmision });
  } catch (err) {
    console.error('Error al obtener los años de caja de ahorro:', err);
    res.status(500).json({ success: false, message: 'Error al obtener los años.' });
  }
});

// La pantalla dice "empleados con caja de ahorro ACTIVA", pero esto
// traía la tabla entera, de todos los años. Mientras hubo un solo año no
// se notó; en cuanto el cierre creó el del año siguiente, la lista
// quedó con los dos revueltos y sin forma de distinguirlos.
//
// Por omisión se devuelve el año en curso, que es lo que la pantalla
// dice mostrar. `anio` pide otro, y `anio=todos` trae el historial
// completo para quien lo necesite.
router.get('/caja-ahorro', async (req, res) => {
  try {
    const pedido = String(req.query.anio || '').trim().toLowerCase();
    const todos = pedido === 'todos';
    const anio = /^\d{4}$/.test(pedido) ? Number(pedido) : new Date().getFullYear();

    const query = `
            SELECT ca.id_caja_ahorro as id, ca.ID_EMPLOYEE,  CONCAT(e.FIRST_NAME, ' ', e.PARENTAL_LAST) AS EMPLEADO, monto,
            ano AS fecha
            FROM caja_ahorro ca
            INNER JOIN employees e
             ON ca.id_employee = e.ID_EMPLOYEE
            ${todos ? '' : 'WHERE ca.ano = ?'}
            ORDER BY ca.ano DESC, id_caja_ahorro DESC
        `;
    const [rows] = await dbPromesa.query(query, todos ? [] : [anio]);
    res.json(rows);
  } catch (error) {
    console.error('Error al obtener cajas de ahorro:', error);
    res.status(500).json({ error: 'Error en el servidor' });
  }
});

router.post('/caja-ahorro', async (req, res) => {
  const { empleadoId, monto, fecha } = req.body;

  if (!empleadoId || !monto || !fecha) {
    return res.status(400).json({ error: 'Todos los campos son obligatorios.' });
  }

  try {
    const query = `
            INSERT INTO caja_ahorro (ID_EMPLOYEE, monto, ano)
            VALUES (?, ?, ?)
        `;
    const [result] = await dbPromesa.query(query, [empleadoId, monto, fecha]);

    res.status(201).json({ id: result.insertId, mensaje: 'Caja de ahorro registrada' });
  } catch (error) {
    console.error('Error al insertar caja de ahorro:', error);
    res.status(500).json({ error: 'Error al guardar el registro en la base de datos' });
  }
});

router.put('/caja-ahorro/:id', async (req, res) => {
  const idCaja = req.params.id;
  const { empleadoId, monto, fecha } = req.body;

  try {
    const query = `
            UPDATE caja_ahorro
            SET ID_EMPLOYEE = ?, monto = ?, ano = ?
            WHERE id_caja_ahorro = ?
        `;
    const [result] = await dbPromesa.query(query, [empleadoId, monto, fecha, idCaja]);

    if (result.affectedRows === 0) {
      return res.status(404).json({ error: 'El registro no existe.' });
    }

    res.json({ mensaje: 'Registro actualizado con éxito' });
  } catch (error) {
    console.error('Error al actualizar caja de ahorro:', error);
    res.status(500).json({ error: 'Error al actualizar en la base de datos' });
  }
});

router.delete('/caja-ahorro/:id', async (req, res) => {
  const idCaja = req.params.id;

  try {
    const [result] = await dbPromesa.query('DELETE FROM caja_ahorro WHERE id_caja_ahorro = ?', [idCaja]);

    if (result.affectedRows === 0) {
      return res.status(404).json({ error: 'No se encontró el registro para eliminar.' });
    }

    res.json({ mensaje: 'Registro eliminado exitosamente.' });
  } catch (error) {
    console.error('Error al eliminar caja de ahorro:', error);
    res.status(500).json({ error: 'Error al eliminar de la base de datos' });
  }
});

module.exports = router;
