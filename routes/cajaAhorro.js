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

    // El año sobre el que se trabaja es el abierto más antiguo: si 2026
    // ya se cerró y 2027 está abierto, se trabaja sobre 2027.
    const abiertos = anios.filter(a => !a.cerrado).map(a => a.anio);
    let porOmision;

    if (abiertos.length) {
      porOmision = Math.min(...abiertos);
    } else if (anios.length) {
      // Todos cerrados. El año de trabajo es el siguiente al último
      // cerrado, y se agrega al selector aunque todavía no tenga a
      // nadie: es justo donde hay que dar de alta. Sin esto la pantalla
      // abriría en un año cerrado y el alta propondría ese mismo año,
      // que es el peor lugar donde registrar a alguien.
      porOmision = Math.max(...anios.map(a => a.anio)) + 1;
      anios.unshift({ anio: porOmision, cuantas: 0, cerrado: false });
    } else {
      // Ni una sola caja: no hay años de donde partir. El año en curso
      // sirve, salvo que ya se haya cerrado — que es justo el estado en
      // que quedó producción al vaciar el año nuevo. Entonces el año de
      // trabajo es el siguiente al último cerrado.
      const [cerr] = await dbPromesa.query(
        'SELECT COALESCE(MAX(ANIO), 0) ultimo FROM cierre_anio WHERE AMBITO = ?', ['EMPLEADOS']);
      porOmision = Math.max(new Date().getFullYear(), Number(cerr[0].ultimo) + 1);
      anios.push({ anio: porOmision, cuantas: 0, cerrado: false });
    }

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

// Un año ya cerrado no se toca: su caja y sus abonos son el respaldo
// del cierre — cuánto tenía cada quien, qué se le aplicó al préstamo y
// qué se le entregó. Borrar la caja se lleva sus abonos en cascada.
// Del lado de externos esto ya costó $70,000 de historial sin respaldo.
router.delete('/caja-ahorro/:id', async (req, res) => {
  const idCaja = req.params.id;

  try {
    const [estado] = await dbPromesa.query(
      `SELECT ca.ano,
              EXISTS (SELECT 1 FROM cierre_anio ci
                       WHERE ci.ANIO = ca.ano AND ci.AMBITO = 'EMPLEADOS') AS cerrado
         FROM caja_ahorro ca
        WHERE ca.id_caja_ahorro = ?`, [idCaja]);

    if (estado.length && Number(estado[0].cerrado)) {
      return res.status(409).json({
        error: `El año ${estado[0].ano} ya se cerró. Esta caja es el respaldo ` +
               `de ese cierre, así que no se puede borrar.`
      });
    }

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
