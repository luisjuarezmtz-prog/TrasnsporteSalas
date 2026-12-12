// routes/vacaciones.js — Vacaciones: saldos, solicitudes y autorización
//
// El saldo se calcula, nunca se guarda. Guardar un saldo obliga a
// recalcularlo cada vez que alguien corrige una fecha de ingreso, edita
// la tabla de días o cancela una solicitud, y basta que una de esas
// recalculadas falle para que el número quede mintiendo. Lo único que se
// guarda son los hechos: cuándo entró el empleado, qué dice la tabla, y
// qué solicitudes se autorizaron.
'use strict';

const express = require('express');
const router = express.Router();
const { dbPromesa } = require('../config/db');

const PENDIENTE = 0;
const AUTORIZADA = 1;
const RECHAZADA = 2;
const CANCELADA = 3;

// --- Fechas -----------------------------------------------------------
// mysql2 devuelve DATE como objeto Date en hora local. Construir el
// string a mano evita que toISOString lo recorra un día hacia atrás.
function aISO(fecha) {
  if (!fecha) return null;
  const d = fecha instanceof Date ? fecha : new Date(fecha);
  if (isNaN(d)) return null;
  const mes = String(d.getMonth() + 1).padStart(2, '0');
  const dia = String(d.getDate()).padStart(2, '0');
  return d.getFullYear() + '-' + mes + '-' + dia;
}

function aFecha(valor) {
  if (!valor) return null;
  const s = aISO(valor);
  if (!s) return null;
  const [a, m, d] = s.split('-').map(Number);
  return new Date(a, m - 1, d);
}

// Años de servicio CUMPLIDOS entre el ingreso y una fecha. Cumplidos, no
// empezados: la ley da los días al terminar el año de trabajo, no al
// empezarlo, así que quien lleva 6 años y 8 meses tiene 6.
function aniosCumplidos(ingreso, hasta) {
  const a = aFecha(ingreso);
  const b = aFecha(hasta) || new Date();
  if (!a || b < a) return 0;
  let anios = b.getFullYear() - a.getFullYear();
  const mesAntes = b.getMonth() < a.getMonth();
  const mismoMesDiaAntes = b.getMonth() === a.getMonth() && b.getDate() < a.getDate();
  if (mesAntes || mismoMesDiaAntes) anios -= 1;
  return Math.max(0, anios);
}

// Días naturales entre dos fechas, ambas incluidas.
function diasNaturales(inicio, fin) {
  const a = aFecha(inicio);
  const b = aFecha(fin);
  if (!a || !b || b < a) return 0;
  return Math.round((b - a) / 86400000) + 1;
}

// --- Tabla de días ----------------------------------------------------
// Se busca el renglón más alto que no pase la antigüedad: con 8 años y
// los renglones 6 y 11, aplica el de 6.
async function tablaDias() {
  const [filas] = await dbPromesa.query(
    'SELECT ANIOS_DESDE, DIAS FROM c_vacaciones_dias ORDER BY ANIOS_DESDE ASC');
  return filas;
}

function diasQueTocan(tabla, anios) {
  if (!anios || anios < 1) return 0;
  let dias = 0;
  for (const f of tabla) {
    if (f.ANIOS_DESDE <= anios) dias = f.DIAS; else break;
  }
  return dias;
}

// --- Saldos -----------------------------------------------------------
// Un renglón por empleado activo. Los que no tienen fecha de ingreso
// salen igual, marcados: así Recursos Humanos ve cuáles le faltan por
// capturar en vez de que simplemente no aparezcan.
router.get('/vacaciones/saldos', async (req, res) => {
  try {
    const tabla = await tablaDias();

    const [empleados] = await dbPromesa.query(`
      SELECT e.ID_EMPLOYEE,
             TRIM(CONCAT(e.FIRST_NAME, ' ', COALESCE(e.MIDDLE_NAME,''), ' ',
                         e.PARENTAL_LAST, ' ', COALESCE(e.MOTHER_LAST,''))) AS EMPLEADO,
             e.FECHA_INGRESO
        FROM employees e
       WHERE e.STATUS = 1
       -- Primero los que si tienen fecha de ingreso: son los que se
       -- consultan a diario. Los que les falta se avisan arriba en un
       -- recuadro, no hace falta que estorben toda la lista.
       ORDER BY (e.FECHA_INGRESO IS NULL), e.FIRST_NAME, e.PARENTAL_LAST`);

    const [usados] = await dbPromesa.query(`
      SELECT ID_EMPLOYEE, ANIO_SERVICIO,
             SUM(CASE WHEN ESTATUS = ? THEN DIAS ELSE 0 END) AS AUTORIZADOS,
             SUM(CASE WHEN ESTATUS = ? THEN DIAS ELSE 0 END) AS PENDIENTES
        FROM vacaciones
       WHERE ESTATUS IN (?, ?)
       GROUP BY ID_EMPLOYEE, ANIO_SERVICIO`, [AUTORIZADA, PENDIENTE, AUTORIZADA, PENDIENTE]);

    const porEmpleado = new Map();
    for (const u of usados) porEmpleado.set(u.ID_EMPLOYEE + '|' + u.ANIO_SERVICIO, u);

    const hoy = new Date();
    const data = empleados.map(e => {
      const ingreso = aISO(e.FECHA_INGRESO);
      if (!ingreso) {
        return {
          ID_EMPLOYEE: e.ID_EMPLOYEE, EMPLEADO: e.EMPLEADO, FECHA_INGRESO: null,
          SIN_FECHA_INGRESO: true, ANTIGUEDAD: null, ANIO_SERVICIO: null,
          DIAS_CORRESPONDEN: 0, DIAS_AUTORIZADOS: 0, DIAS_PENDIENTES: 0, DIAS_DISPONIBLES: 0
        };
      }
      const antiguedad = aniosCumplidos(ingreso, hoy);
      const corresponden = diasQueTocan(tabla, antiguedad);
      const u = porEmpleado.get(e.ID_EMPLOYEE + '|' + antiguedad) || {};
      const autorizados = Number(u.AUTORIZADOS || 0);
      const pendientes = Number(u.PENDIENTES || 0);
      return {
        ID_EMPLOYEE: e.ID_EMPLOYEE, EMPLEADO: e.EMPLEADO, FECHA_INGRESO: ingreso,
        SIN_FECHA_INGRESO: false,
        ANTIGUEDAD: antiguedad,
        ANIO_SERVICIO: antiguedad,
        DIAS_CORRESPONDEN: corresponden,
        DIAS_AUTORIZADOS: autorizados,
        DIAS_PENDIENTES: pendientes,
        DIAS_DISPONIBLES: corresponden - autorizados
      };
    });

    res.json({ success: true, data });
  } catch (error) {
    console.error('Error al calcular saldos de vacaciones:', error);
    res.status(500).json({ success: false, message: 'Error en el servidor' });
  }
});

// --- Historial de un empleado ----------------------------------------
router.get('/vacaciones/empleado/:id', async (req, res) => {
  try {
    const [filas] = await dbPromesa.query(`
      SELECT v.ID_VACACION, v.ANIO_SERVICIO, v.FECHA_INICIO, v.FECHA_FIN, v.DIAS,
             v.MOTIVO, v.ESTATUS, v.USUARIO_SOLICITA, v.FECHA_SOLICITUD,
             v.USUARIO_AUTORIZA, v.FECHA_AUTORIZACION, v.COMENTARIO
        FROM vacaciones v
       WHERE v.ID_EMPLOYEE = ?
       ORDER BY v.FECHA_INICIO DESC`, [req.params.id]);

    res.json({
      success: true,
      data: filas.map(f => ({
        ...f,
        FECHA_INICIO: aISO(f.FECHA_INICIO),
        FECHA_FIN: aISO(f.FECHA_FIN)
      }))
    });
  } catch (error) {
    console.error('Error al consultar vacaciones del empleado:', error);
    res.status(500).json({ success: false, message: 'Error en el servidor' });
  }
});

// --- Nueva solicitud --------------------------------------------------
router.post('/vacaciones', async (req, res) => {
  const { id_employee, fecha_inicio, fecha_fin, dias, motivo } = req.body;

  if (!id_employee || !fecha_inicio || !fecha_fin) {
    return res.status(400).json({ success: false, message: 'Empleado y fechas son obligatorios.' });
  }

  const naturales = diasNaturales(fecha_inicio, fecha_fin);
  if (naturales === 0) {
    return res.status(400).json({ success: false, message: 'La fecha de fin no puede ser anterior a la de inicio.' });
  }

  const diasPedidos = parseInt(dias, 10) || naturales;
  if (diasPedidos < 1) {
    return res.status(400).json({ success: false, message: 'Los días solicitados deben ser al menos 1.' });
  }
  // Más días que fechas no cuadra por ningún lado: serían días fuera del
  // periodo que el propio empleado está pidiendo.
  if (diasPedidos > naturales) {
    return res.status(400).json({
      success: false,
      message: 'Pide ' + diasPedidos + ' días pero el periodo abarca ' + naturales + '.'
    });
  }

  try {
    const [emp] = await dbPromesa.query(
      'SELECT ID_EMPLOYEE, FECHA_INGRESO, STATUS FROM employees WHERE ID_EMPLOYEE = ?', [id_employee]);
    if (!emp.length) {
      return res.status(404).json({ success: false, message: 'El empleado no existe.' });
    }
    if (!emp[0].FECHA_INGRESO) {
      return res.status(400).json({
        success: false,
        message: 'Ese empleado no tiene fecha de ingreso capturada: sin ella no se pueden calcular sus días.'
      });
    }

    // El año de servicio sale de CUÁNDO empiezan las vacaciones, no de
    // hoy: unas vacaciones pedidas en diciembre para enero, con el
    // aniversario en medio, se cargan al periodo nuevo, que es el que
    // realmente va a tener los días.
    const anioServicio = aniosCumplidos(emp[0].FECHA_INGRESO, fecha_inicio);
    if (anioServicio < 1) {
      return res.status(400).json({
        success: false,
        message: 'En esas fechas el empleado todavía no cumple su primer año de servicio.'
      });
    }

    const [r] = await dbPromesa.query(`
      INSERT INTO vacaciones
        (ID_EMPLOYEE, ANIO_SERVICIO, FECHA_INICIO, FECHA_FIN, DIAS, MOTIVO,
         ESTATUS, USUARIO_SOLICITA, FECHA_SOLICITUD)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
      [id_employee, anioServicio, fecha_inicio, fecha_fin, diasPedidos,
       (motivo || '').slice(0, 255) || null, PENDIENTE,
       req.sesion ? req.sesion.username : null]);

    res.status(201).json({
      success: true, id_vacacion: r.insertId, anio_servicio: anioServicio,
      message: 'Solicitud registrada. Queda pendiente de autorización.'
    });
  } catch (error) {
    console.error('Error al registrar solicitud de vacaciones:', error);
    res.status(500).json({ success: false, message: 'Error en el servidor' });
  }
});

// --- Pendientes de autorizar -----------------------------------------
// Trae también el saldo del empleado en el periodo de la solicitud, para
// que quien autoriza vea de una vez si se está pasando de días.
router.get('/vacaciones/pendientes', async (req, res) => {
  try {
    const tabla = await tablaDias();

    const [filas] = await dbPromesa.query(`
      SELECT v.ID_VACACION, v.ID_EMPLOYEE, v.ANIO_SERVICIO,
             TRIM(CONCAT(e.FIRST_NAME, ' ', e.PARENTAL_LAST)) AS EMPLEADO,
             e.FECHA_INGRESO,
             v.FECHA_INICIO, v.FECHA_FIN, v.DIAS, v.MOTIVO,
             v.USUARIO_SOLICITA, v.FECHA_SOLICITUD
        FROM vacaciones v
        INNER JOIN employees e ON e.ID_EMPLOYEE = v.ID_EMPLOYEE
       WHERE v.ESTATUS = ?
       ORDER BY v.FECHA_SOLICITUD ASC`, [PENDIENTE]);

    const [autorizados] = await dbPromesa.query(`
      SELECT ID_EMPLOYEE, ANIO_SERVICIO, SUM(DIAS) AS DIAS
        FROM vacaciones WHERE ESTATUS = ?
       GROUP BY ID_EMPLOYEE, ANIO_SERVICIO`, [AUTORIZADA]);
    const yaTomados = new Map();
    for (const a of autorizados) yaTomados.set(a.ID_EMPLOYEE + '|' + a.ANIO_SERVICIO, Number(a.DIAS));

    const data = filas.map(f => {
      const corresponden = diasQueTocan(tabla, f.ANIO_SERVICIO);
      const tomados = yaTomados.get(f.ID_EMPLOYEE + '|' + f.ANIO_SERVICIO) || 0;
      const disponibles = corresponden - tomados;
      return {
        ...f,
        FECHA_INGRESO: aISO(f.FECHA_INGRESO),
        FECHA_INICIO: aISO(f.FECHA_INICIO),
        FECHA_FIN: aISO(f.FECHA_FIN),
        DIAS_CORRESPONDEN: corresponden,
        DIAS_AUTORIZADOS: tomados,
        DIAS_DISPONIBLES: disponibles,
        // No bloquea: avisa. Hay casos en que la dirección adelanta días
        // a propósito, y el sistema no es quién para impedirlo.
        EXCEDE: f.DIAS > disponibles
      };
    });

    res.json({ success: true, data });
  } catch (error) {
    console.error('Error al consultar vacaciones pendientes:', error);
    res.status(500).json({ success: false, message: 'Error en el servidor' });
  }
});

// --- Autorizar o rechazar --------------------------------------------
router.put('/vacaciones/:id/autorizar', async (req, res) => {
  const { autorizar, comentario } = req.body;
  const nuevoEstatus = autorizar ? AUTORIZADA : RECHAZADA;

  try {
    // Solo se resuelve lo que sigue pendiente. Si dos personas abren la
    // pantalla al mismo tiempo, la segunda se entera en vez de pisar la
    // decisión de la primera.
    const [r] = await dbPromesa.query(`
      UPDATE vacaciones
         SET ESTATUS = ?, USUARIO_AUTORIZA = ?, FECHA_AUTORIZACION = NOW(), COMENTARIO = ?
       WHERE ID_VACACION = ? AND ESTATUS = ?`,
      [nuevoEstatus, req.sesion ? req.sesion.username : null,
       (comentario || '').slice(0, 255) || null, req.params.id, PENDIENTE]);

    if (r.affectedRows === 0) {
      return res.status(409).json({
        success: false,
        message: 'Esa solicitud ya no está pendiente: alguien más la resolvió o fue cancelada.'
      });
    }

    res.json({ success: true, message: autorizar ? 'Vacaciones autorizadas.' : 'Solicitud rechazada.' });
  } catch (error) {
    console.error('Error al autorizar vacaciones:', error);
    res.status(500).json({ success: false, message: 'Error en el servidor' });
  }
});

// --- Cancelar una solicitud propia -----------------------------------
// Cancelar no borra: deja el renglón con su historia. Una vez
// autorizadas ya no se cancelan desde aquí, porque el empleado pudo
// haberse ido de viaje con esos días.
router.delete('/vacaciones/:id', async (req, res) => {
  try {
    const [r] = await dbPromesa.query(
      'UPDATE vacaciones SET ESTATUS = ? WHERE ID_VACACION = ? AND ESTATUS = ?',
      [CANCELADA, req.params.id, PENDIENTE]);

    if (r.affectedRows === 0) {
      return res.status(409).json({
        success: false,
        message: 'Solo se pueden cancelar solicitudes que sigan pendientes.'
      });
    }
    res.json({ success: true, message: 'Solicitud cancelada.' });
  } catch (error) {
    console.error('Error al cancelar vacaciones:', error);
    res.status(500).json({ success: false, message: 'Error en el servidor' });
  }
});

// --- Tabla de días por antigüedad ------------------------------------
router.get('/vacaciones-catalogo-dias', async (req, res) => {
  try {
    res.json({ success: true, data: await tablaDias() });
  } catch (error) {
    console.error('Error al consultar la tabla de días:', error);
    res.status(500).json({ success: false, message: 'Error en el servidor' });
  }
});

// Se reemplaza completa, no renglón por renglón: la tabla es chica y así
// no quedan huecos a medio guardar si algo falla a la mitad.
router.put('/vacaciones-catalogo-dias', async (req, res) => {
  const renglones = Array.isArray(req.body.renglones) ? req.body.renglones : null;
  if (!renglones || !renglones.length) {
    return res.status(400).json({ success: false, message: 'Hay que mandar al menos un renglón.' });
  }

  const limpios = [];
  const vistos = new Set();
  for (const r of renglones) {
    const anios = parseInt(r.ANIOS_DESDE, 10);
    const dias = parseInt(r.DIAS, 10);
    if (!Number.isInteger(anios) || anios < 1) {
      return res.status(400).json({ success: false, message: 'Los años deben ser enteros de 1 en adelante.' });
    }
    if (!Number.isInteger(dias) || dias < 0) {
      return res.status(400).json({ success: false, message: 'Los días deben ser enteros de 0 en adelante.' });
    }
    if (vistos.has(anios)) {
      return res.status(400).json({ success: false, message: 'El año ' + anios + ' está repetido.' });
    }
    vistos.add(anios);
    limpios.push([anios, dias]);
  }
  if (!vistos.has(1)) {
    return res.status(400).json({
      success: false,
      message: 'Falta el renglón del año 1: sin él nadie tendría días al cumplir su primer año.'
    });
  }

  const conexion = await dbPromesa.getConnection();
  try {
    await conexion.beginTransaction();
    await conexion.query('DELETE FROM c_vacaciones_dias');
    await conexion.query('INSERT INTO c_vacaciones_dias (ANIOS_DESDE, DIAS) VALUES ?', [limpios]);
    await conexion.commit();
    res.json({ success: true, message: 'Tabla de días actualizada.' });
  } catch (error) {
    await conexion.rollback();
    console.error('Error al guardar la tabla de días:', error);
    res.status(500).json({ success: false, message: 'Error al guardar la tabla.' });
  } finally {
    conexion.release();
  }
});

module.exports = router;
