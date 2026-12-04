// routes/comprobacionGastos.js — Comprobación de Gastos del Viaje
//
// El gasto de un viaje se entrega al chofer repartido en tres rubros
// (tarjeta interna de la empresa, tarjeta personal del chofer y
// efectivo) y después hay que comprobar en qué se gastó.
//
// Regla central: SOLO SE COMPRUEBA TARJETA_PERSONAL + EFECTIVO. La
// tarjeta interna es de la empresa y se controla con su propio estado
// de cuenta, así que pedirle al chofer que también la compruebe sería
// exigirle dos veces lo mismo.
'use strict';

const express = require('express');
const router = express.Router();
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const { dbPromesa } = require('../config/db');
const { UPLOADS_DIR } = require('./checks');
const { enviarAvisoReapertura } = require('../utils/correoReaperturas');
const { carpetaSegura, recibirArchivo } = require('../utils/subidaArchivos');

// ── Comprobantes (depósitos y comprobaciones) ──────────────────────────
const DOCS_DIR = path.join(UPLOADS_DIR, 'comprobacion-gastos');
if (!fs.existsSync(DOCS_DIR)) fs.mkdirSync(DOCS_DIR, { recursive: true });

const uploadComprobante = multer({
  storage: multer.diskStorage({
    destination: carpetaSegura(DOCS_DIR),
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname);
      cb(null, `comp-${Date.now()}-${Math.round(Math.random() * 1e6)}${ext}`);
    },
  }),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) =>
    ['application/pdf', 'image/jpeg', 'image/jpg', 'image/png'].includes(file.mimetype)
      ? cb(null, true)
      : cb(new Error('Solo se acepta PDF, JPG o PNG')),
});

const RUBROS = ['TARJETA_INTERNA', 'TARJETA_PERSONAL', 'EFECTIVO'];
// Los dos rubros que sí le toca comprobar al chofer.
const RUBROS_COMPROBABLES = ['TARJETA_PERSONAL', 'EFECTIVO'];
// Los que son un depósito y por tanto exigen su comprobante.
const RUBROS_CON_DEPOSITO = ['TARJETA_INTERNA', 'TARJETA_PERSONAL'];

const aNumero = (v) => {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : 0;
};

// Calcula los totales de una comprobación a partir de sus renglones.
// Se usa en el listado y en el detalle para que ambos digan lo mismo.
function calcularTotales(montoGastos, rubros, detalle) {
  const porRubro = Object.fromEntries(RUBROS.map(r => [r, 0]));
  rubros.forEach(r => { porRubro[r.RUBRO] = aNumero(r.MONTO); });

  const asignado = RUBROS.reduce((a, r) => a + porRubro[r], 0);
  const aComprobar = RUBROS_COMPROBABLES.reduce((a, r) => a + porRubro[r], 0);
  const comprobado = detalle.reduce((a, d) => a + aNumero(d.MONTO), 0);

  return {
    montoGastos: aNumero(montoGastos),
    porRubro,
    asignado,
    porAsignar: aNumero(montoGastos) - asignado,
    aComprobar,
    comprobado,
    pendienteComprobar: aComprobar - comprobado,
    // "Cubierto" solo tiene sentido si hay algo que comprobar.
    cubierto: aComprobar > 0 && comprobado >= aComprobar - 0.005,
  };
}

// --- VIAJES DISPONIBLES PARA COMPROBAR ---
// Se filtra por la columna ORDEN (PURCHASE_ORDER), que es como el área
// identifica el viaje. EMPLEADO sale del último movimiento del
// historial, mismo criterio que usa Consultar Viajes.
router.get('/comprobacion-gastos/viajes', async (req, res) => {
  const condiciones = ['COALESCE(p.COST_EXPENSES, 0) > 0'];
  const params = [];

  if (req.query.orden) {
    condiciones.push('p.PURCHASE_ORDER LIKE ?');
    params.push(`%${req.query.orden}%`);
  }
  if (req.query.fechaInicio && req.query.fechaFin) {
    condiciones.push('p.DELIVERY_DATE BETWEEN ? AND ?');
    params.push(req.query.fechaInicio, req.query.fechaFin);
  }
  // Por default no se ofrecen los viajes que ya tienen comprobación.
  if (req.query.incluirComprobados !== '1') {
    condiciones.push('c.ID_COMPROBACION IS NULL');
  }

  try {
    const [filas] = await dbPromesa.query(
      `SELECT p.ID_PURCHASE_ORDER, p.PURCHASE_ORDER AS ORDEN,
              DATE_FORMAT(p.DELIVERY_DATE, '%Y-%m-%d') AS FECHA_ENTREGA,
              COALESCE(p.COST_EXPENSES, 0) AS GASTOS,
              COALESCE(cd.CEDI_NAME, 'Sin CEDIS') AS CEDIS,
              c.ID_COMPROBACION,
              (SELECT emp.ID_EMPLOYEE FROM purchases_orders_historys h
                INNER JOIN employees emp ON h.ID_EMPLOYEE = emp.ID_EMPLOYEE
                WHERE h.ID_PURCHASE_ORDER = p.ID_PURCHASE_ORDER
                ORDER BY h.ID_PURCHASE_ORDER_HISTORY DESC LIMIT 1) AS ID_EMPLOYEE,
              (SELECT emp.FIRST_NAME FROM purchases_orders_historys h
                INNER JOIN employees emp ON h.ID_EMPLOYEE = emp.ID_EMPLOYEE
                WHERE h.ID_PURCHASE_ORDER = p.ID_PURCHASE_ORDER
                ORDER BY h.ID_PURCHASE_ORDER_HISTORY DESC LIMIT 1) AS EMPLEADO
         FROM purchases_orders p
         LEFT JOIN c_cedis cd ON cd.ID_CEDI = p.ID_CEDI
         LEFT JOIN comprobacion_gastos c ON c.ID_PURCHASE_ORDER = p.ID_PURCHASE_ORDER
        WHERE ${condiciones.join(' AND ')}
        ORDER BY p.DELIVERY_DATE DESC, p.ID_PURCHASE_ORDER DESC
        LIMIT 300`,
      params
    );
    res.json({ success: true, data: filas });
  } catch (err) {
    console.error('Error al consultar viajes para comprobación:', err);
    res.status(500).json({ success: false, message: 'Error al consultar los viajes.' });
  }
});

// --- EMPLEADOS PARA LOS SELECTS ---
router.get('/comprobacion-gastos/empleados', async (_req, res) => {
  try {
    const [filas] = await dbPromesa.query(
      `SELECT ID_EMPLOYEE, TRIM(CONCAT(FIRST_NAME, ' ', COALESCE(PARENTAL_LAST, ''))) AS NOMBRE
         FROM employees WHERE STATUS = 1 ORDER BY FIRST_NAME`
    );
    res.json({ success: true, data: filas });
  } catch (err) {
    console.error('Error al consultar empleados:', err);
    res.status(500).json({ success: false, message: 'Error al consultar los empleados.' });
  }
});

// --- LISTADO DE COMPROBACIONES ---
router.get('/comprobacion-gastos', async (req, res) => {
  const condiciones = [];
  const params = [];
  if (req.query.orden) {
    condiciones.push('p.PURCHASE_ORDER LIKE ?');
    params.push(`%${req.query.orden}%`);
  }
  if (req.query.estatus) {
    condiciones.push('c.ESTATUS = ?');
    params.push(req.query.estatus);
  }
  if (req.query.fechaInicio && req.query.fechaFin) {
    condiciones.push('p.DELIVERY_DATE BETWEEN ? AND ?');
    params.push(req.query.fechaInicio, req.query.fechaFin);
  }
  const whereSql = condiciones.length ? `WHERE ${condiciones.join(' AND ')}` : '';

  try {
    const [filas] = await dbPromesa.query(
      `SELECT c.*, p.PURCHASE_ORDER AS ORDEN,
              DATE_FORMAT(p.DELIVERY_DATE, '%Y-%m-%d') AS FECHA_ENTREGA,
              TRIM(CONCAT(e.FIRST_NAME, ' ', COALESCE(e.PARENTAL_LAST, ''))) AS EMPLEADO
         FROM comprobacion_gastos c
         INNER JOIN purchases_orders p ON p.ID_PURCHASE_ORDER = c.ID_PURCHASE_ORDER
         LEFT JOIN employees e ON e.ID_EMPLOYEE = c.ID_EMPLOYEE
         ${whereSql}
        ORDER BY p.DELIVERY_DATE DESC, c.ID_COMPROBACION DESC`,
      params
    );

    const ids = filas.map(f => f.ID_COMPROBACION);
    const [rubros] = ids.length
      ? await dbPromesa.query('SELECT ID_COMPROBACION, RUBRO, MONTO FROM comprobacion_gastos_rubros WHERE ID_COMPROBACION IN (?)', [ids])
      : [[]];
    const [detalle] = ids.length
      ? await dbPromesa.query('SELECT ID_COMPROBACION, MONTO FROM comprobacion_gastos_detalle WHERE ID_COMPROBACION IN (?)', [ids])
      : [[]];

    const data = filas.map(f => ({
      ...f,
      totales: calcularTotales(
        f.MONTO_GASTOS,
        rubros.filter(r => r.ID_COMPROBACION === f.ID_COMPROBACION),
        detalle.filter(d => d.ID_COMPROBACION === f.ID_COMPROBACION)
      ),
    }));

    res.json({ success: true, data });
  } catch (err) {
    console.error('Error al consultar comprobaciones:', err);
    res.status(500).json({ success: false, message: 'Error al consultar las comprobaciones.' });
  }
});

// --- ABRIR LA COMPROBACIÓN DE UN VIAJE ---
// El monto se COPIA del viaje: si después alguien corrige el gasto, la
// comprobación no cambia sola por debajo.
router.post('/comprobacion-gastos', async (req, res) => {
  const idViaje = req.body.idPurchaseOrder;
  if (!idViaje) return res.status(400).json({ success: false, message: 'Selecciona el viaje.' });

  try {
    const [[viaje]] = await dbPromesa.query(
      'SELECT ID_PURCHASE_ORDER, PURCHASE_ORDER, COALESCE(COST_EXPENSES, 0) AS GASTOS FROM purchases_orders WHERE ID_PURCHASE_ORDER = ?',
      [idViaje]
    );
    if (!viaje) return res.status(404).json({ success: false, message: 'Viaje no encontrado.' });
    if (aNumero(viaje.GASTOS) <= 0) {
      return res.status(400).json({ success: false, message: 'Este viaje no tiene gastos que comprobar.' });
    }

    const [[existente]] = await dbPromesa.query(
      'SELECT ID_COMPROBACION FROM comprobacion_gastos WHERE ID_PURCHASE_ORDER = ?',
      [idViaje]
    );
    if (existente) {
      return res.json({
        success: true,
        yaExistia: true,
        message: `La orden ${viaje.PURCHASE_ORDER} ya tenía comprobación abierta.`,
        id_comprobacion: existente.ID_COMPROBACION,
      });
    }

    const [resultado] = await dbPromesa.query(
      `INSERT INTO comprobacion_gastos (ID_PURCHASE_ORDER, ID_EMPLOYEE, MONTO_GASTOS, OBSERVACIONES, USUARIO)
       VALUES (?, ?, ?, ?, ?)`,
      [
        idViaje,
        req.body.idEmpleado || null,
        viaje.GASTOS,
        (req.body.observaciones || '').trim() || null,
        (req.body.usuario || 'Sistema').slice(0, 30),
      ]
    );

    res.json({
      success: true,
      message: `Comprobación abierta para la orden ${viaje.PURCHASE_ORDER}.`,
      id_comprobacion: resultado.insertId,
    });
  } catch (err) {
    console.error('Error al abrir la comprobación:', err);
    res.status(500).json({ success: false, message: 'Error al abrir la comprobación.' });
  }
});

// --- SOLICITUDES DE REAPERTURA ---
// Listado para el módulo que autoriza. Por default solo las
// pendientes, que es lo accionable.
router.get('/comprobacion-gastos/reaperturas', async (req, res) => {
  const condiciones = [];
  const params = [];
  const estatus = String(req.query.estatus || 'PENDIENTE').toUpperCase();
  if (estatus !== 'TODAS') {
    condiciones.push('s.ESTATUS = ?');
    params.push(estatus);
  }
  if (req.query.orden) {
    condiciones.push('p.PURCHASE_ORDER LIKE ?');
    params.push(`%${req.query.orden}%`);
  }
  const whereSql = condiciones.length ? `WHERE ${condiciones.join(' AND ')}` : '';

  try {
    const [filas] = await dbPromesa.query(
      `SELECT s.*, c.ID_COMPROBACION, c.MONTO_GASTOS, c.ESTATUS AS ESTATUS_COMPROBACION,
              p.PURCHASE_ORDER AS ORDEN,
              DATE_FORMAT(p.DELIVERY_DATE, '%Y-%m-%d') AS FECHA_ENTREGA,
              TRIM(CONCAT(e.FIRST_NAME, ' ', COALESCE(e.PARENTAL_LAST, ''))) AS EMPLEADO
         FROM comprobacion_reaperturas s
         INNER JOIN comprobacion_gastos c ON c.ID_COMPROBACION = s.ID_COMPROBACION
         INNER JOIN purchases_orders p ON p.ID_PURCHASE_ORDER = c.ID_PURCHASE_ORDER
         LEFT JOIN employees e ON e.ID_EMPLOYEE = c.ID_EMPLOYEE
         ${whereSql}
        ORDER BY s.FECHA_SOLICITUD DESC`,
      params
    );
    res.json({ success: true, data: filas });
  } catch (err) {
    console.error('Error al consultar solicitudes de reapertura:', err);
    res.status(500).json({ success: false, message: 'Error al consultar las solicitudes.' });
  }
});

// --- RESOLVER UNA SOLICITUD ---
router.put('/comprobacion-gastos/reaperturas/:idSolicitud', async (req, res) => {
  const decision = String(req.body.decision || '').toUpperCase();
  if (!['AUTORIZADA', 'RECHAZADA'].includes(decision)) {
    return res.status(400).json({ success: false, message: 'Decisión no válida.' });
  }

  const conexion = await dbPromesa.getConnection();
  try {
    await conexion.beginTransaction();

    const [[sol]] = await conexion.query(
      'SELECT ID_SOLICITUD, ID_COMPROBACION, ESTATUS FROM comprobacion_reaperturas WHERE ID_SOLICITUD = ? FOR UPDATE',
      [req.params.idSolicitud]
    );
    if (!sol) {
      await conexion.rollback();
      return res.status(404).json({ success: false, message: 'Solicitud no encontrada.' });
    }
    if (sol.ESTATUS !== 'PENDIENTE') {
      await conexion.rollback();
      return res.status(400).json({
        success: false,
        message: `Esta solicitud ya está ${sol.ESTATUS.toLowerCase()}.`,
      });
    }

    await conexion.query(
      `UPDATE comprobacion_reaperturas
          SET ESTATUS = ?, RESUELTA_POR = ?, FECHA_RESOLUCION = NOW(), COMENTARIO = ?
        WHERE ID_SOLICITUD = ?`,
      [
        decision,
        (req.body.usuario || 'Sistema').slice(0, 30),
        (req.body.comentario || '').trim().slice(0, 255) || null,
        req.params.idSolicitud,
      ]
    );

    // Solo autorizar reabre; rechazar la deja cerrada.
    if (decision === 'AUTORIZADA') {
      await conexion.query(
        "UPDATE comprobacion_gastos SET ESTATUS = 'ABIERTA' WHERE ID_COMPROBACION = ?",
        [sol.ID_COMPROBACION]
      );
    }

    await conexion.commit();
    res.json({
      success: true,
      message: decision === 'AUTORIZADA'
        ? 'Reapertura autorizada: la comprobación quedó abierta.'
        : 'Solicitud rechazada: la comprobación sigue cerrada.',
    });
  } catch (err) {
    await conexion.rollback();
    console.error('Error al resolver la solicitud:', err);
    res.status(500).json({ success: false, message: 'Error al resolver la solicitud.' });
  } finally {
    conexion.release();
  }
});

// --- SOLICITAR LA REAPERTURA DE UNA COMPROBACIÓN ---
router.post('/comprobacion-gastos/:id/reapertura', async (req, res) => {
  const motivo = String(req.body.motivo || '').trim();
  if (!motivo) {
    return res.status(400).json({ success: false, message: 'Captura el motivo de la reapertura.' });
  }

  try {
    const [[c]] = await dbPromesa.query(
      `SELECT c.ID_COMPROBACION, c.ESTATUS, c.MONTO_GASTOS, p.PURCHASE_ORDER AS ORDEN,
              p.DELIVERY_DATE AS FECHA_ENTREGA,
              TRIM(CONCAT(e.FIRST_NAME, ' ', COALESCE(e.PARENTAL_LAST, ''))) AS EMPLEADO
         FROM comprobacion_gastos c
         INNER JOIN purchases_orders p ON p.ID_PURCHASE_ORDER = c.ID_PURCHASE_ORDER
         LEFT JOIN employees e ON e.ID_EMPLOYEE = c.ID_EMPLOYEE
        WHERE c.ID_COMPROBACION = ?`,
      [req.params.id]
    );
    if (!c) return res.status(404).json({ success: false, message: 'Comprobación no encontrada.' });
    if (c.ESTATUS !== 'CERRADA') {
      return res.status(400).json({ success: false, message: 'Esta comprobación ya está abierta.' });
    }

    // Una pendiente a la vez: dos solicitudes abiertas de lo mismo solo
    // confunden a quien autoriza.
    const [[pendiente]] = await dbPromesa.query(
      "SELECT ID_SOLICITUD FROM comprobacion_reaperturas WHERE ID_COMPROBACION = ? AND ESTATUS = 'PENDIENTE'",
      [req.params.id]
    );
    if (pendiente) {
      return res.status(400).json({
        success: false,
        message: 'Ya hay una solicitud de reapertura pendiente para esta comprobación.',
      });
    }

    const solicitadaPor = (req.body.usuario || 'Sistema').slice(0, 30);
    const [resultado] = await dbPromesa.query(
      `INSERT INTO comprobacion_reaperturas (ID_COMPROBACION, MOTIVO, SOLICITADA_POR)
       VALUES (?, ?, ?)`,
      [req.params.id, motivo, solicitadaPor]
    );

    // El correo va después de responder y su error solo se registra:
    // la solicitud ya quedó guardada y se ve en el módulo que
    // autoriza, así que un SMTP caído no debe tumbarla.
    res.json({
      success: true,
      message: 'Solicitud de reapertura enviada. La comprobación sigue cerrada hasta que se autorice.',
      id_solicitud: resultado.insertId,
    });

    enviarAvisoReapertura({
      orden: c.ORDEN,
      fechaEntrega: c.FECHA_ENTREGA,
      empleado: c.EMPLEADO,
      montoGastos: c.MONTO_GASTOS,
      solicitadaPor,
      motivo,
    });
  } catch (err) {
    console.error('Error al solicitar la reapertura:', err);
    res.status(500).json({ success: false, message: 'Error al solicitar la reapertura.' });
  }
});

// --- DETALLE COMPLETO ---
router.get('/comprobacion-gastos/:id', async (req, res) => {
  try {
    const [[c]] = await dbPromesa.query(
      `SELECT c.*, p.PURCHASE_ORDER AS ORDEN,
              DATE_FORMAT(p.DELIVERY_DATE, '%Y-%m-%d') AS FECHA_ENTREGA,
              COALESCE(p.COST_EXPENSES, 0) AS GASTOS_ACTUALES_DEL_VIAJE,
              TRIM(CONCAT(e.FIRST_NAME, ' ', COALESCE(e.PARENTAL_LAST, ''))) AS EMPLEADO
         FROM comprobacion_gastos c
         INNER JOIN purchases_orders p ON p.ID_PURCHASE_ORDER = c.ID_PURCHASE_ORDER
         LEFT JOIN employees e ON e.ID_EMPLOYEE = c.ID_EMPLOYEE
        WHERE c.ID_COMPROBACION = ?`,
      [req.params.id]
    );
    if (!c) return res.status(404).json({ success: false, message: 'Comprobación no encontrada.' });

    const [rubros] = await dbPromesa.query(
      `SELECT r.*, TRIM(CONCAT(e.FIRST_NAME, ' ', COALESCE(e.PARENTAL_LAST, ''))) AS EMPLEADO
         FROM comprobacion_gastos_rubros r
         LEFT JOIN employees e ON e.ID_EMPLOYEE = r.ID_EMPLOYEE
        WHERE r.ID_COMPROBACION = ?`,
      [req.params.id]
    );
    const [detalle] = await dbPromesa.query(
      `SELECT ID_DETALLE, DATE_FORMAT(FECHA, '%Y-%m-%d') AS FECHA, CONCEPTO, MONTO,
              FILE_PATH, FILE_NAME, USUARIO
         FROM comprobacion_gastos_detalle WHERE ID_COMPROBACION = ?
        ORDER BY FECHA, ID_DETALLE`,
      [req.params.id]
    );

    const [reaperturas] = await dbPromesa.query(
      `SELECT ID_SOLICITUD, MOTIVO, ESTATUS, SOLICITADA_POR, FECHA_SOLICITUD,
              RESUELTA_POR, FECHA_RESOLUCION, COMENTARIO
         FROM comprobacion_reaperturas WHERE ID_COMPROBACION = ?
        ORDER BY FECHA_SOLICITUD DESC`,
      [req.params.id]
    );

    res.json({
      success: true,
      data: {
        ...c,
        rubros,
        detalle,
        reaperturas,
        totales: calcularTotales(c.MONTO_GASTOS, rubros, detalle),
      },
    });
  } catch (err) {
    console.error('Error al consultar la comprobación:', err);
    res.status(500).json({ success: false, message: 'Error al consultar la comprobación.' });
  }
});

// --- GUARDAR / ACTUALIZAR UN RUBRO ---
// Se recibe el comprobante en el mismo POST porque para los rubros de
// depósito el monto y su comprobante son el mismo acto.
router.post('/comprobacion-gastos/:id/rubro', recibirArchivo(uploadComprobante.single('comprobante'), 10), async (req, res) => {
  const rubro = String(req.body.rubro || '').toUpperCase();
  const monto = aNumero(req.body.monto);

  if (!RUBROS.includes(rubro)) {
    return res.status(400).json({ success: false, message: 'Rubro no válido.' });
  }
  if (monto < 0) {
    return res.status(400).json({ success: false, message: 'El monto no puede ser negativo.' });
  }

  try {
    const [[c]] = await dbPromesa.query(
      'SELECT MONTO_GASTOS, ESTATUS, ID_EMPLOYEE FROM comprobacion_gastos WHERE ID_COMPROBACION = ?',
      [req.params.id]
    );
    if (!c) return res.status(404).json({ success: false, message: 'Comprobación no encontrada.' });
    if (c.ESTATUS === 'CERRADA') {
      return res.status(400).json({ success: false, message: 'Esta comprobación ya está cerrada.' });
    }

    // El reparto no puede pasarse del gasto del viaje.
    const [[{ otros }]] = await dbPromesa.query(
      'SELECT COALESCE(SUM(MONTO), 0) AS otros FROM comprobacion_gastos_rubros WHERE ID_COMPROBACION = ? AND RUBRO <> ?',
      [req.params.id, rubro]
    );
    if (aNumero(otros) + monto > aNumero(c.MONTO_GASTOS) + 0.005) {
      return res.status(400).json({
        success: false,
        message: `El reparto se pasaría del gasto del viaje. Disponible para este rubro: $${(aNumero(c.MONTO_GASTOS) - aNumero(otros)).toFixed(2)}.`,
      });
    }

    // Un rubro de depósito con monto necesita su comprobante: o viene
    // ahora, o ya estaba guardado de antes.
    const [[previo]] = await dbPromesa.query(
      'SELECT FILE_PATH FROM comprobacion_gastos_rubros WHERE ID_COMPROBACION = ? AND RUBRO = ?',
      [req.params.id, rubro]
    );
    if (RUBROS_CON_DEPOSITO.includes(rubro) && monto > 0 && !req.file && !(previo && previo.FILE_PATH)) {
      return res.status(400).json({
        success: false,
        message: 'Sube el comprobante del depósito para este rubro.',
      });
    }
    // La tarjeta interna va ligada al chofer del encabezado: no se
    // vuelve a elegir aquí, pero sin él no hay a quién ligarla.
    if (rubro === 'TARJETA_INTERNA' && monto > 0 && !c.ID_EMPLOYEE) {
      return res.status(400).json({
        success: false,
        message: 'Primero elige el chofer en Datos del viaje: la tarjeta interna se liga a él.',
      });
    }

    const rutaArchivo = req.file ? `/uploads/comprobacion-gastos/${req.file.filename}` : null;

    await dbPromesa.query(
      `INSERT INTO comprobacion_gastos_rubros
         (ID_COMPROBACION, RUBRO, MONTO, ID_EMPLOYEE, FECHA_DEPOSITO, REFERENCIA, FILE_PATH, FILE_NAME)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         MONTO = VALUES(MONTO), ID_EMPLOYEE = VALUES(ID_EMPLOYEE),
         FECHA_DEPOSITO = VALUES(FECHA_DEPOSITO), REFERENCIA = VALUES(REFERENCIA),
         -- Sin archivo nuevo se conserva el que ya estaba.
         FILE_PATH = COALESCE(VALUES(FILE_PATH), FILE_PATH),
         FILE_NAME = COALESCE(VALUES(FILE_NAME), FILE_NAME)`,
      [
        req.params.id, rubro, monto,
        c.ID_EMPLOYEE || null,
        req.body.fechaDeposito || null,
        (req.body.referencia || '').trim() || null,
        rutaArchivo,
        req.file ? req.file.originalname : null,
      ]
    );

    res.json({ success: true, message: 'Rubro guardado.' });
  } catch (err) {
    console.error('Error al guardar el rubro:', err);
    res.status(500).json({ success: false, message: 'Error al guardar el rubro.' });
  }
});

// --- AGREGAR UNA COMPROBACIÓN DEL CHOFER ---
router.post('/comprobacion-gastos/:id/detalle', recibirArchivo(uploadComprobante.single('comprobante'), 10), async (req, res) => {
  const monto = aNumero(req.body.monto);
  const concepto = String(req.body.concepto || '').trim();

  if (!concepto) return res.status(400).json({ success: false, message: 'Captura el concepto.' });
  if (!(monto > 0)) return res.status(400).json({ success: false, message: 'El monto debe ser mayor a 0.' });
  if (!req.body.fecha) return res.status(400).json({ success: false, message: 'Captura la fecha.' });
  if (!req.file) return res.status(400).json({ success: false, message: 'Adjunta el comprobante.' });

  try {
    const [[c]] = await dbPromesa.query(
      'SELECT MONTO_GASTOS, ESTATUS FROM comprobacion_gastos WHERE ID_COMPROBACION = ?',
      [req.params.id]
    );
    if (!c) return res.status(404).json({ success: false, message: 'Comprobación no encontrada.' });
    if (c.ESTATUS === 'CERRADA') {
      return res.status(400).json({ success: false, message: 'Esta comprobación ya está cerrada.' });
    }

    const [rubros] = await dbPromesa.query(
      'SELECT RUBRO, MONTO FROM comprobacion_gastos_rubros WHERE ID_COMPROBACION = ?',
      [req.params.id]
    );
    const [detalle] = await dbPromesa.query(
      'SELECT MONTO FROM comprobacion_gastos_detalle WHERE ID_COMPROBACION = ?',
      [req.params.id]
    );
    const t = calcularTotales(c.MONTO_GASTOS, rubros, detalle);

    if (t.aComprobar <= 0) {
      return res.status(400).json({
        success: false,
        message: 'Primero reparte el gasto: no hay nada asignado a tarjeta personal ni a efectivo.',
      });
    }
    if (monto > t.pendienteComprobar + 0.005) {
      return res.status(400).json({
        success: false,
        message: `Se pasaría de lo que hay que comprobar. Pendiente: $${t.pendienteComprobar.toFixed(2)}.`,
      });
    }

    await dbPromesa.query(
      `INSERT INTO comprobacion_gastos_detalle
         (ID_COMPROBACION, FECHA, CONCEPTO, MONTO, FILE_PATH, FILE_NAME, USUARIO)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        req.params.id, req.body.fecha, concepto.slice(0, 255), monto,
        `/uploads/comprobacion-gastos/${req.file.filename}`,
        req.file.originalname,
        (req.body.usuario || 'Sistema').slice(0, 30),
      ]
    );

    const restante = t.pendienteComprobar - monto;
    res.json({
      success: true,
      message: restante <= 0.005
        ? 'Comprobación registrada. Queda cubierto el monto completo.'
        : `Comprobación registrada. Faltan $${restante.toFixed(2)} por comprobar.`,
    });
  } catch (err) {
    console.error('Error al registrar la comprobación:', err);
    res.status(500).json({ success: false, message: 'Error al registrar la comprobación.' });
  }
});

router.delete('/comprobacion-gastos/detalle/:idDetalle', async (req, res) => {
  try {
    const [rows] = await dbPromesa.query(
      `SELECT d.FILE_PATH, c.ESTATUS
         FROM comprobacion_gastos_detalle d
         INNER JOIN comprobacion_gastos c ON c.ID_COMPROBACION = d.ID_COMPROBACION
        WHERE d.ID_DETALLE = ?`,
      [req.params.idDetalle]
    );
    if (rows.length === 0) return res.json({ success: false, message: 'Renglón no encontrado.' });
    if (rows[0].ESTATUS === 'CERRADA') {
      return res.status(400).json({ success: false, message: 'Esta comprobación ya está cerrada.' });
    }

    await dbPromesa.query('DELETE FROM comprobacion_gastos_detalle WHERE ID_DETALLE = ?', [req.params.idDetalle]);
    if (rows[0].FILE_PATH) {
      fs.unlink(path.join(UPLOADS_DIR, rows[0].FILE_PATH.replace(/^\/uploads\//, '')), () => {});
    }
    res.json({ success: true, message: 'Renglón eliminado.' });
  } catch (err) {
    console.error('Error al eliminar el renglón:', err);
    res.status(500).json({ success: false, message: 'Error al eliminar el renglón.' });
  }
});

// --- DATOS DEL ENCABEZADO (chofer, observaciones) ---
router.put('/comprobacion-gastos/:id', async (req, res) => {
  try {
    const [resultado] = await dbPromesa.query(
      'UPDATE comprobacion_gastos SET ID_EMPLOYEE = ?, OBSERVACIONES = ? WHERE ID_COMPROBACION = ? AND ESTATUS <> ?',
      [req.body.idEmpleado || null, (req.body.observaciones || '').trim() || null, req.params.id, 'CERRADA']
    );
    if (resultado.affectedRows === 0) {
      return res.status(400).json({ success: false, message: 'No se encontró o ya está cerrada.' });
    }
    res.json({ success: true, message: 'Datos actualizados.' });
  } catch (err) {
    console.error('Error al actualizar la comprobación:', err);
    res.status(500).json({ success: false, message: 'Error al actualizar.' });
  }
});

// --- CERRAR / REABRIR ---
router.put('/comprobacion-gastos/:id/estatus', async (req, res) => {
  const nuevo = String(req.body.estatus || '').toUpperCase();
  if (!['ABIERTA', 'CERRADA'].includes(nuevo)) {
    return res.status(400).json({ success: false, message: 'Estatus no válido.' });
  }

  // Reabrir ya no es directo: pasa por una solicitud que alguien más
  // autoriza, y es esa autorización la que cambia el estatus.
  if (nuevo === 'ABIERTA') {
    return res.status(400).json({
      success: false,
      message: 'Para reabrir hay que solicitarlo y que lo autoricen en Solicitudes de Reapertura.',
    });
  }

  try {
    const [[c]] = await dbPromesa.query(
      'SELECT MONTO_GASTOS FROM comprobacion_gastos WHERE ID_COMPROBACION = ?',
      [req.params.id]
    );
    if (!c) return res.status(404).json({ success: false, message: 'Comprobación no encontrada.' });

    if (nuevo === 'CERRADA') {
      const [rubros] = await dbPromesa.query('SELECT RUBRO, MONTO FROM comprobacion_gastos_rubros WHERE ID_COMPROBACION = ?', [req.params.id]);
      const [detalle] = await dbPromesa.query('SELECT MONTO FROM comprobacion_gastos_detalle WHERE ID_COMPROBACION = ?', [req.params.id]);
      const t = calcularTotales(c.MONTO_GASTOS, rubros, detalle);

      // Cerrar con saldo pendiente taparía justo lo que el módulo sirve
      // para vigilar, así que se bloquea.
      if (t.pendienteComprobar > 0.005) {
        return res.status(400).json({
          success: false,
          message: `Faltan $${t.pendienteComprobar.toFixed(2)} por comprobar; no se puede cerrar.`,
        });
      }
    }

    await dbPromesa.query('UPDATE comprobacion_gastos SET ESTATUS = ? WHERE ID_COMPROBACION = ?', [nuevo, req.params.id]);
    res.json({ success: true, message: nuevo === 'CERRADA' ? 'Comprobación cerrada.' : 'Comprobación reabierta.' });
  } catch (err) {
    console.error('Error al cambiar el estatus:', err);
    res.status(500).json({ success: false, message: 'Error al cambiar el estatus.' });
  }
});

module.exports = router;
