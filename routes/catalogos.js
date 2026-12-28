// routes/catalogos.js — Catálogos de apoyo (empleados, estatus, cedis, tipos de movimiento)
'use strict';

const express = require('express');
const router = express.Router();
const { db } = require('../config/db');

// --- RUTA 2: CATÁLOGOS (EMPLEADOS Y ESTATUS) ---
// NOTA: antes se armaba el nombre con CONCAT(FIRST_NAME," ",MIDDLE_NAME," ",PARENTAL_LAST).
// CONCAT en MySQL regresa NULL si CUALQUIERA de sus argumentos es NULL, y
// MIDDLE_NAME (segundo nombre) suele venir vacío/NULL para muchos empleados.
// Eso hacía que NAME llegara como null al frontend y tronara en
// consultarviajes.html (`e.NAME.split(' ')` sobre null). CONCAT_WS ignora
// los argumentos NULL en vez de propagar NULL, y TRIM limpia espacios extra
// cuando falta el primer o el último nombre.
router.get('/empleados', (req, res) => {
  db.query("SELECT ID_EMPLOYEE, TRIM(CONCAT_WS(' ', FIRST_NAME, MIDDLE_NAME, PARENTAL_LAST)) AS NAME, salary as salario FROM employees WHERE STATUS = 1 ORDER BY FIRST_NAME ASC", (err, results) => {
    if (err) return res.status(500).send(err);
    res.json(results);
  });
});

router.get('/empleados_operadores', (req, res) => {
  db.query("SELECT ID_EMPLOYEE, TRIM(CONCAT_WS(' ', FIRST_NAME, MIDDLE_NAME, PARENTAL_LAST)) AS NAME, salary as salario FROM employees WHERE STATUS = 1 and operador = 1 ORDER BY FIRST_NAME ASC", (err, results) => {
    if (err) return res.status(500).send(err);
    res.json(results);
  });
});

router.get('/personal-externo', (req, res) => {
  db.query("SELECT ID_EXTERNO, TRIM(CONCAT_WS(' ', FIRST_NAME, MIDDLE_NAME, PARENTAL_LAST)) AS NAME FROM personal_externo WHERE STATUS = 1 ORDER BY FIRST_NAME ASC", (err, results) => {
    if (err) return res.status(500).send(err);
    res.json(results);
  });
});

router.get('/estatus', (req, res) => {
  db.query('SELECT ID_STATUS_ORDER, STATUS_NAME FROM status_orders ORDER BY STATUS_NAME ASC', (err, results) => {
    if (err) return res.status(500).send(err);
    res.json(results);
  });
});

// --- RUTA 6: OBTENER CATÁLOGO DE CEDIS ---
router.get('/cedis', (req, res) => {
  db.query('SELECT ID_CEDI, CEDI_NAME FROM c_cedis WHERE STATUS = 1 ORDER BY CEDI_NAME ASC', (err, results) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(results);
  });
});

// --- RUTA 9: CATÁLOGO DE MOVIMIENTOS ---
router.get('/tipos-movimientos', (req, res) => {
  db.query('SELECT ID_TYPE_MOTION, NAME_MOTION FROM c_type_motions WHERE STATUS = 1 ORDER BY NAME_MOTION ASC', (err, results) => {
    if (err) return res.status(500).send(err);
    res.json(results);
  });
});

// --- CATÁLOGOS DEL CHECK DE CAJAS (marca, tipo y transmisión) ---
// Los tres combos del formulario de Check de Cajas. Se mandan en una
// sola consulta y no en tres endpoints porque la pantalla siempre los
// necesita juntos al abrir, y así no se pagan tres viajes al servidor.
//
// Solo salen los ACTIVOS: dar de baja un valor en Catálogos lo retira
// del formulario. Los checks ya guardados conservan el texto que tenían
// y el front lo vuelve a agregar al combo al abrirlos para editar (ver
// llenarSelect en public/app.js), para que nadie pierda un dato por
// abrir un check viejo.
router.get('/catalogos-caja', (req, res) => {
  const sql = `
    SELECT 'marcas' AS GRUPO, MARCA_CAJA_NAME AS NOMBRE
      FROM c_marcas_caja WHERE STATUS = 1
    UNION ALL
    SELECT 'tipos', TIPO_CAJA_NAME
      FROM c_tipos_caja WHERE STATUS = 1
    UNION ALL
    SELECT 'transmisiones', TIPO_TRANSMISION_NAME
      FROM c_tipos_transmision WHERE STATUS = 1
    ORDER BY GRUPO ASC, NOMBRE ASC`;

  db.query(sql, (err, rows) => {
    if (err) {
      console.error('Error al consultar los catálogos de caja:', err);
      return res.status(500).json({ error: 'Error al consultar los catálogos de caja.' });
    }
    const salida = { marcas: [], tipos: [], transmisiones: [] };
    rows.forEach(r => salida[r.GRUPO].push(r.NOMBRE));
    res.json(salida);
  });
});

module.exports = router;
