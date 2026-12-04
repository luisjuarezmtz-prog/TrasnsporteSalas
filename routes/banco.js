// routes/banco.js — Banco: ingresos, egresos y estado de cuenta.
//
// Este módulo es el libro de la cuenta. Lo que entra y lo que sale, con
// su comprobante y diciendo de dónde vino cada cosa.
//
// Un movimiento puede nacer de cuatro lugares:
//   MANUAL          capturado a mano
//   PAGO_PROVEEDOR  pago de una solicitud SP- (pagos_proveedores)
//   MANTENIMIENTO   pago de una orden OC- (mantenimientos)
//   FACTURA_CXC     cobro de una factura (cxc_facturas)
//
// Pagar desde aquí hace DOS cosas en una sola transacción: marca la
// orden como pagada en su módulo y registra el egreso. Si una de las
// dos falla no se hace ninguna, porque una orden pagada que no salió
// del banco (o al revés) es peor que no haber hecho nada.
'use strict';

const express = require('express');
const router = express.Router();
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const ExcelJS = require('exceljs');
const { dbPromesa } = require('../config/db');
const { UPLOADS_DIR } = require('./checks');
const { carpetaSegura, recibirArchivo } = require('../utils/subidaArchivos');

// ── Comprobantes ───────────────────────────────────────────────────────
const DOCS_DIR = path.join(UPLOADS_DIR, 'banco');
const TOPE_MB = 10;
if (!fs.existsSync(DOCS_DIR)) fs.mkdirSync(DOCS_DIR, { recursive: true });

const almacen = multer({
  storage: multer.diskStorage({
    destination: carpetaSegura(DOCS_DIR),
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname);
      cb(null, `mov-${Date.now()}-${Math.round(Math.random() * 1e6)}${ext}`);
    },
  }),
  limits: { fileSize: TOPE_MB * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ok = ['application/pdf', 'image/jpeg', 'image/jpg', 'image/png'].includes(file.mimetype) ||
      (file.mimetype === 'application/octet-stream' &&
        ['.pdf', '.jpg', '.jpeg', '.png'].includes(path.extname(file.originalname).toLowerCase()));
    cb(ok ? null : new Error('Solo se acepta PDF, JPG o PNG.'), ok);
  },
});

const subirComprobante = recibirArchivo(almacen.single('comprobante'), TOPE_MB);

const TIPOS = ['INGRESO', 'EGRESO'];
const ORIGENES = ['MANUAL', 'PAGO_PROVEEDOR', 'MANTENIMIENTO', 'FACTURA_CXC'];

const ETIQUETA_ORIGEN = {
  MANUAL: 'Captura manual',
  PAGO_PROVEEDOR: 'Pago a proveedor',
  MANTENIMIENTO: 'Mantenimiento / gestoría',
  FACTURA_CXC: 'Cobro de factura',
};

function borrarArchivo(ruta) {
  if (!ruta) return;
  const completa = path.join(UPLOADS_DIR, ruta.replace(/^uploads[\\/]/, ''));
  fs.unlink(completa, (err) => {
    if (err && err.code !== 'ENOENT') console.error('No se pudo borrar el archivo:', err.message);
  });
}

const aISO = (valor) => {
  if (!valor) return null;
  const d = valor instanceof Date ? valor : new Date(valor);
  if (isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const aCentavos = (v) => Math.round(Number(v || 0) * 100);
const aPesos = (c) => c / 100;

// ═══════════════════════ CUENTAS ═══════════════════════════════════════

// El saldo se calcula aquí y no se guarda: ver la nota 2 de la
// migración 2026_12_banco.sql.
router.get('/banco/cuentas', async (req, res) => {
  const soloActivas = req.query.activas === '1';
  try {
    const [filas] = await dbPromesa.query(
      `SELECT c.*, b.BANCO_NAME,
              COALESCE(SUM(CASE WHEN m.TIPO = 'INGRESO' THEN m.MONTO END), 0) AS INGRESOS,
              COALESCE(SUM(CASE WHEN m.TIPO = 'EGRESO'  THEN m.MONTO END), 0) AS EGRESOS,
              COUNT(m.ID_MOVIMIENTO) AS NUM_MOVIMIENTOS
         FROM banco_cuentas c
         INNER JOIN c_bancos b ON b.ID_BANCO = c.ID_BANCO
         LEFT JOIN banco_movimientos m ON m.ID_CUENTA = c.ID_CUENTA
        ${soloActivas ? 'WHERE c.STATUS = 1' : ''}
        GROUP BY c.ID_CUENTA
        ORDER BY c.STATUS DESC, c.ALIAS`
    );

    const data = filas.map(f => ({
      ...f,
      FECHA_INICIAL: aISO(f.FECHA_INICIAL),
      SALDO: aPesos(aCentavos(f.SALDO_INICIAL) + aCentavos(f.INGRESOS) - aCentavos(f.EGRESOS)),
    }));

    res.json({
      success: true,
      data,
      totales: {
        cuentas: data.filter(c => c.STATUS === 1).length,
        saldo: aPesos(data.filter(c => c.STATUS === 1).reduce((a, c) => a + aCentavos(c.SALDO), 0)),
      },
    });
  } catch (err) {
    console.error('Error al consultar las cuentas de banco:', err);
    res.status(500).json({ success: false, message: 'Error al consultar las cuentas.' });
  }
});

router.get('/banco/catalogos', async (_req, res) => {
  try {
    const [bancos] = await dbPromesa.query(
      'SELECT ID_BANCO, BANCO_NAME FROM c_bancos WHERE STATUS = 1 ORDER BY BANCO_NAME'
    );
    res.json({ success: true, bancos });
  } catch (err) {
    console.error('Error al consultar el catálogo de bancos:', err);
    res.status(500).json({ success: false, message: 'Error al consultar el catálogo.' });
  }
});

function leerCuenta(body) {
  const alias = String(body.alias || '').trim();
  const fechaInicial = String(body.fechaInicial || '').trim();

  if (!body.idBanco) return { error: 'Elige el banco.' };
  if (!alias) return { error: 'Ponle un nombre a la cuenta.' };
  if (!fechaInicial) return { error: 'Captura la fecha del saldo inicial.' };

  return {
    idBanco: body.idBanco,
    alias: alias.slice(0, 60),
    numeroCuenta: String(body.numeroCuenta || '').trim().slice(0, 30) || null,
    clabe: String(body.clabe || '').trim().slice(0, 30) || null,
    saldoInicial: Math.round(Number(body.saldoInicial || 0) * 100) / 100,
    fechaInicial,
  };
}

router.post('/banco/cuentas', async (req, res) => {
  const c = leerCuenta(req.body);
  if (c.error) return res.status(400).json({ success: false, message: c.error });

  try {
    const [r] = await dbPromesa.query(
      `INSERT INTO banco_cuentas
         (ID_BANCO, ALIAS, NUMERO_CUENTA, CLABE, SALDO_INICIAL, FECHA_INICIAL, USUARIO)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [c.idBanco, c.alias, c.numeroCuenta, c.clabe, c.saldoInicial, c.fechaInicial,
       (req.body.usuario || 'Sistema').slice(0, 30)]
    );
    res.json({ success: true, message: 'Cuenta registrada.', id_cuenta: r.insertId });
  } catch (err) {
    console.error('Error al registrar la cuenta:', err);
    res.status(500).json({ success: false, message: 'Error al registrar la cuenta.' });
  }
});

router.put('/banco/cuentas/:id', async (req, res) => {
  const c = leerCuenta(req.body);
  if (c.error) return res.status(400).json({ success: false, message: c.error });

  try {
    await dbPromesa.query(
      `UPDATE banco_cuentas
          SET ID_BANCO = ?, ALIAS = ?, NUMERO_CUENTA = ?, CLABE = ?,
              SALDO_INICIAL = ?, FECHA_INICIAL = ?
        WHERE ID_CUENTA = ?`,
      [c.idBanco, c.alias, c.numeroCuenta, c.clabe, c.saldoInicial, c.fechaInicial, req.params.id]
    );
    res.json({ success: true, message: 'Cuenta actualizada.' });
  } catch (err) {
    console.error('Error al actualizar la cuenta:', err);
    res.status(500).json({ success: false, message: 'Error al actualizar la cuenta.' });
  }
});

// Las cuentas no se borran: se dan de baja. Borrarlas dejaría
// movimientos huérfanos y un estado de cuenta que ya no cuadra.
router.put('/banco/cuentas/:id/estatus', async (req, res) => {
  const activa = req.body.status === 1 || req.body.status === '1';
  try {
    await dbPromesa.query('UPDATE banco_cuentas SET STATUS = ? WHERE ID_CUENTA = ?',
      [activa ? 1 : 0, req.params.id]);
    res.json({ success: true, message: activa ? 'Cuenta reactivada.' : 'Cuenta dada de baja.' });
  } catch (err) {
    console.error('Error al cambiar el estatus de la cuenta:', err);
    res.status(500).json({ success: false, message: 'Error al cambiar el estatus.' });
  }
});

// ═══════════════════════ MOVIMIENTOS ═══════════════════════════════════

function filtrosMovimientos(query) {
  const condiciones = [];
  const params = [];

  if (query.idCuenta) { condiciones.push('m.ID_CUENTA = ?'); params.push(query.idCuenta); }
  if (query.tipo) { condiciones.push('m.TIPO = ?'); params.push(String(query.tipo).toUpperCase()); }
  if (query.origen) { condiciones.push('m.ORIGEN = ?'); params.push(String(query.origen).toUpperCase()); }
  if (query.desde) { condiciones.push('m.FECHA >= ?'); params.push(query.desde); }
  if (query.hasta) { condiciones.push('m.FECHA <= ?'); params.push(query.hasta); }
  if (query.busqueda) {
    condiciones.push('(m.CONCEPTO LIKE ? OR m.REFERENCIA LIKE ?)');
    const like = `%${query.busqueda}%`;
    params.push(like, like);
  }

  return { where: condiciones.length ? `WHERE ${condiciones.join(' AND ')}` : '', params };
}

router.get('/banco/movimientos', async (req, res) => {
  const { where, params } = filtrosMovimientos(req.query);
  try {
    const [filas] = await dbPromesa.query(
      `SELECT m.*, c.ALIAS AS CUENTA, b.BANCO_NAME
         FROM banco_movimientos m
         INNER JOIN banco_cuentas c ON c.ID_CUENTA = m.ID_CUENTA
         INNER JOIN c_bancos b ON b.ID_BANCO = c.ID_BANCO
         ${where}
        ORDER BY m.FECHA DESC, m.ID_MOVIMIENTO DESC`,
      params
    );

    const data = filas.map(f => ({ ...f, FECHA: aISO(f.FECHA), ORIGEN_TEXTO: ETIQUETA_ORIGEN[f.ORIGEN] || f.ORIGEN }));
    const suma = (tipo) => aPesos(data.filter(m => m.TIPO === tipo).reduce((a, m) => a + aCentavos(m.MONTO), 0));
    const ingresos = suma('INGRESO');
    const egresos = suma('EGRESO');

    res.json({
      success: true,
      data,
      totales: { ingresos, egresos, diferencia: aPesos(aCentavos(ingresos) - aCentavos(egresos)) },
    });
  } catch (err) {
    console.error('Error al consultar los movimientos:', err);
    res.status(500).json({ success: false, message: 'Error al consultar los movimientos.' });
  }
});

// Alta manual. Los movimientos que vienen de otro módulo NO entran por
// aquí: entran al pagar o al cobrar, para que no se pueda inventar un
// pago sin su orden.
router.post('/banco/movimientos', subirComprobante, async (req, res) => {
  const limpiar = () => { if (req.file) borrarArchivo(`uploads/banco/${req.file.filename}`); };

  const tipo = String(req.body.tipo || '').toUpperCase();
  const concepto = String(req.body.concepto || '').trim();
  const monto = Math.round(Number(req.body.monto) * 100) / 100;
  const fecha = String(req.body.fecha || '').trim();

  if (!req.body.idCuenta) { limpiar(); return res.status(400).json({ success: false, message: 'Elige la cuenta.' }); }
  if (!TIPOS.includes(tipo)) { limpiar(); return res.status(400).json({ success: false, message: 'Di si es ingreso o egreso.' }); }
  if (!fecha) { limpiar(); return res.status(400).json({ success: false, message: 'Captura la fecha.' }); }
  if (!concepto) { limpiar(); return res.status(400).json({ success: false, message: 'Captura el concepto.' }); }
  if (!(monto > 0)) { limpiar(); return res.status(400).json({ success: false, message: 'El monto tiene que ser mayor a cero.' }); }

  try {
    const [r] = await dbPromesa.query(
      `INSERT INTO banco_movimientos
         (ID_CUENTA, FECHA, TIPO, CONCEPTO, MONTO, REFERENCIA, ORIGEN, FILE_PATH, FILE_NAME, USUARIO)
       VALUES (?, ?, ?, ?, ?, ?, 'MANUAL', ?, ?, ?)`,
      [
        req.body.idCuenta, fecha, tipo, concepto.slice(0, 255), monto,
        String(req.body.referencia || '').trim().slice(0, 100) || null,
        req.file ? `uploads/banco/${req.file.filename}` : null,
        req.file ? req.file.originalname : null,
        (req.body.usuario || 'Sistema').slice(0, 30),
      ]
    );
    res.json({ success: true, message: `${tipo === 'INGRESO' ? 'Ingreso' : 'Egreso'} registrado.`, id_movimiento: r.insertId });
  } catch (err) {
    limpiar();
    console.error('Error al registrar el movimiento:', err);
    res.status(500).json({ success: false, message: 'Error al registrar el movimiento.' });
  }
});

// Solo se borran los manuales: ver la nota 4 de la migración.
router.delete('/banco/movimientos/:id', async (req, res) => {
  try {
    const [[m]] = await dbPromesa.query(
      'SELECT ORIGEN, FILE_PATH FROM banco_movimientos WHERE ID_MOVIMIENTO = ?',
      [req.params.id]
    );
    if (!m) return res.status(404).json({ success: false, message: 'Movimiento no encontrado.' });
    if (m.ORIGEN !== 'MANUAL') {
      return res.status(400).json({
        success: false,
        message: `Este movimiento vino de ${ETIQUETA_ORIGEN[m.ORIGEN]}: hay que cancelarlo desde ahí, no desde el banco.`,
      });
    }

    await dbPromesa.query('DELETE FROM banco_movimientos WHERE ID_MOVIMIENTO = ?', [req.params.id]);
    borrarArchivo(m.FILE_PATH);
    res.json({ success: true, message: 'Movimiento borrado.' });
  } catch (err) {
    console.error('Error al borrar el movimiento:', err);
    res.status(500).json({ success: false, message: 'Error al borrar el movimiento.' });
  }
});

// ═══════════════════════ PAGOS POR APLICAR ═════════════════════════════

// Lo autorizado que todavía no sale del banco, de los dos lados:
// solicitudes SP- y órdenes OC-. Se excluye lo que ya tiene movimiento
// para que no aparezca dos veces.
router.get('/banco/por-pagar', async (req, res) => {
  try {
    const [proveedores] = await dbPromesa.query(
      `SELECT 'PAGO_PROVEEDOR' AS ORIGEN, p.ID_PAGO AS ID_ORIGEN, p.FOLIO,
              pr.NOMBRE_EMPRESARIAL AS BENEFICIARIO, p.DESCRIPCION, p.TOTAL AS MONTO,
              p.NUMERO_OC, p.OC_FILE_PATH, p.FECHA_SOLICITUD AS FECHA, p.AUTORIZADA_POR
         FROM pagos_proveedores p
         INNER JOIN proveedores pr ON pr.ID_PROVEEDOR = p.ID_PROVEEDOR
        WHERE p.ESTATUS = 'AUTORIZADA'
          AND NOT EXISTS (SELECT 1 FROM banco_movimientos m
                           WHERE m.ORIGEN = 'PAGO_PROVEEDOR' AND m.ID_ORIGEN = p.ID_PAGO)`
    );

    const [mantenimientos] = await dbPromesa.query(
      `SELECT 'MANTENIMIENTO' AS ORIGEN, m.ID_MANTENIMIENTO AS ID_ORIGEN, m.FOLIO_OC AS FOLIO,
              COALESCE(pr.NOMBRE_EMPRESARIAL, 'Sin proveedor') AS BENEFICIARIO,
              CONCAT(m.TIPO, ': ', COALESCE(m.DESCRIPCION, '')) AS DESCRIPCION,
              COALESCE(m.MONTO_REAL, m.MONTO_ESTIMADO) AS MONTO,
              m.FOLIO_OC AS NUMERO_OC, NULL AS OC_FILE_PATH,
              m.FECHA_SOLICITUD AS FECHA, m.AUTORIZADO_POR AS AUTORIZADA_POR
         FROM mantenimientos m
         LEFT JOIN proveedores pr ON pr.ID_PROVEEDOR = m.ID_PROVEEDOR
        WHERE m.FOLIO_OC IS NOT NULL
          AND m.ESTATUS <> 'CANCELADA'
          AND m.FECHA_PAGO IS NULL
          AND NOT EXISTS (SELECT 1 FROM banco_movimientos b
                           WHERE b.ORIGEN = 'MANTENIMIENTO' AND b.ID_ORIGEN = m.ID_MANTENIMIENTO)`
    );

    const data = [...proveedores, ...mantenimientos]
      .map(f => ({ ...f, FECHA: aISO(f.FECHA), ORIGEN_TEXTO: ETIQUETA_ORIGEN[f.ORIGEN] }))
      .filter(f => !req.query.origen || f.ORIGEN === String(req.query.origen).toUpperCase())
      .sort((a, b) => String(a.FECHA).localeCompare(String(b.FECHA)));

    res.json({
      success: true,
      data,
      totales: {
        numero: data.length,
        monto: aPesos(data.reduce((a, f) => a + aCentavos(f.MONTO), 0)),
      },
    });
  } catch (err) {
    console.error('Error al consultar lo que está por pagar:', err);
    res.status(500).json({ success: false, message: 'Error al consultar los pagos por aplicar.' });
  }
});

// Pagar: marca la orden en su módulo y registra el egreso, todo o nada.
router.post('/banco/por-pagar/:origen/:id/pagar', subirComprobante, async (req, res) => {
  const limpiar = () => { if (req.file) borrarArchivo(`uploads/banco/${req.file.filename}`); };

  const origen = String(req.params.origen || '').toUpperCase();
  const fecha = String(req.body.fecha || '').trim();
  const referencia = String(req.body.referencia || '').trim();
  const usuario = (req.body.usuario || 'Sistema').slice(0, 30);

  if (!['PAGO_PROVEEDOR', 'MANTENIMIENTO'].includes(origen)) {
    limpiar(); return res.status(400).json({ success: false, message: 'Origen no válido.' });
  }
  if (!req.body.idCuenta) { limpiar(); return res.status(400).json({ success: false, message: 'Elige de qué cuenta sale el pago.' }); }
  if (!fecha) { limpiar(); return res.status(400).json({ success: false, message: 'Captura la fecha del pago.' }); }
  if (!referencia) { limpiar(); return res.status(400).json({ success: false, message: 'Captura la referencia del pago.' }); }

  const conexion = await dbPromesa.getConnection();
  try {
    await conexion.beginTransaction();

    let concepto;
    let monto;

    if (origen === 'PAGO_PROVEEDOR') {
      const [[p]] = await conexion.query(
        `SELECT p.FOLIO, p.ESTATUS, p.TOTAL, p.DESCRIPCION, pr.NOMBRE_EMPRESARIAL
           FROM pagos_proveedores p
           INNER JOIN proveedores pr ON pr.ID_PROVEEDOR = p.ID_PROVEEDOR
          WHERE p.ID_PAGO = ? FOR UPDATE`,
        [req.params.id]
      );
      if (!p) { await conexion.rollback(); limpiar(); return res.status(404).json({ success: false, message: 'Solicitud no encontrada.' }); }
      if (p.ESTATUS !== 'AUTORIZADA') {
        await conexion.rollback(); limpiar();
        return res.status(400).json({
          success: false,
          message: p.ESTATUS === 'PAGADA' ? 'Esta solicitud ya está pagada.' : 'Esta solicitud no está autorizada.',
        });
      }

      await conexion.query(
        `UPDATE pagos_proveedores
            SET ESTATUS = 'PAGADA', PAGADA_POR = ?, FECHA_PAGO = ?, REFERENCIA_PAGO = ?,
                PAGO_FILE_PATH = COALESCE(?, PAGO_FILE_PATH),
                PAGO_FILE_NAME = COALESCE(?, PAGO_FILE_NAME)
          WHERE ID_PAGO = ?`,
        [
          usuario, fecha, referencia.slice(0, 100),
          req.file ? `uploads/banco/${req.file.filename}` : null,
          req.file ? req.file.originalname : null,
          req.params.id,
        ]
      );

      monto = p.TOTAL;
      concepto = `${p.FOLIO} · ${p.NOMBRE_EMPRESARIAL} · ${p.DESCRIPCION}`;
    } else {
      const [[m]] = await conexion.query(
        `SELECT m.FOLIO_OC, m.ESTATUS, m.FECHA_PAGO, m.TIPO, m.DESCRIPCION,
                COALESCE(m.MONTO_REAL, m.MONTO_ESTIMADO) AS MONTO,
                COALESCE(pr.NOMBRE_EMPRESARIAL, 'Sin proveedor') AS NOMBRE_EMPRESARIAL
           FROM mantenimientos m
           LEFT JOIN proveedores pr ON pr.ID_PROVEEDOR = m.ID_PROVEEDOR
          WHERE m.ID_MANTENIMIENTO = ? FOR UPDATE`,
        [req.params.id]
      );
      if (!m) { await conexion.rollback(); limpiar(); return res.status(404).json({ success: false, message: 'Orden no encontrada.' }); }
      if (m.ESTATUS === 'CANCELADA') {
        await conexion.rollback(); limpiar();
        return res.status(400).json({ success: false, message: 'No se puede pagar una orden cancelada.' });
      }
      if (m.FECHA_PAGO) {
        await conexion.rollback(); limpiar();
        return res.status(400).json({ success: false, message: 'Esta orden ya tiene fecha de pago.' });
      }

      await conexion.query(
        'UPDATE mantenimientos SET FECHA_PAGO = ? WHERE ID_MANTENIMIENTO = ?',
        [fecha, req.params.id]
      );

      monto = m.MONTO;
      concepto = `${m.FOLIO_OC} · ${m.NOMBRE_EMPRESARIAL} · ${m.TIPO}`;
    }

    if (!(Number(monto) > 0)) {
      await conexion.rollback(); limpiar();
      return res.status(400).json({
        success: false,
        message: 'Esa orden no tiene monto capturado: no se puede pagar en cero.',
      });
    }

    // El UNIQUE de (ORIGEN, ID_ORIGEN) es lo que de verdad impide el
    // doble pago si dos personas le dan al mismo tiempo.
    await conexion.query(
      `INSERT INTO banco_movimientos
         (ID_CUENTA, FECHA, TIPO, CONCEPTO, MONTO, REFERENCIA, ORIGEN, ID_ORIGEN, FILE_PATH, FILE_NAME, USUARIO)
       VALUES (?, ?, 'EGRESO', ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        req.body.idCuenta, fecha, concepto.slice(0, 255), monto, referencia.slice(0, 100),
        origen, req.params.id,
        req.file ? `uploads/banco/${req.file.filename}` : null,
        req.file ? req.file.originalname : null,
        usuario,
      ]
    );

    await conexion.commit();
    res.json({ success: true, message: 'Pago aplicado y egreso registrado en el banco.' });
  } catch (err) {
    await conexion.rollback(); limpiar();
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(400).json({ success: false, message: 'Esa orden ya tenía un pago registrado en el banco.' });
    }
    console.error('Error al aplicar el pago:', err);
    res.status(500).json({ success: false, message: 'Error al aplicar el pago.' });
  } finally {
    conexion.release();
  }
});

// ═══════════════════════ COBROS DE FACTURAS ════════════════════════════

// Facturas de CXC que todavía no tienen su ingreso en el banco.
router.get('/banco/por-cobrar', async (_req, res) => {
  try {
    const [filas] = await dbPromesa.query(
      `SELECT f.ID_FACTURA, f.FOLIO, f.TOTAL_FACTURA, f.FECHA_PAGO_GENERAL,
              f.FECHA_INICIO_MOVIMIENTOS, f.FECHA_FIN_MOVIMIENTOS, f.ID_STATUS
         FROM cxc_facturas f
        WHERE f.ID_STATUS <> 3
          AND NOT EXISTS (SELECT 1 FROM banco_movimientos m
                           WHERE m.ORIGEN = 'FACTURA_CXC' AND m.ID_ORIGEN = f.ID_FACTURA)
        ORDER BY f.FECHA_PAGO_GENERAL, f.ID_FACTURA`
    );

    // Una factura que en CXC ya está marcada como pagada pero no tiene su
    // movimiento en el banco se cobró antes de que existiera este módulo.
    // Se sigue listando para poder registrar el depósito, pero se marca y
    // no se cuenta en el total por cobrar: ese total solo debe traer lo
    // que de verdad está pendiente.
    const data = filas.map(f => ({
      ...f,
      FECHA_PAGO_GENERAL: aISO(f.FECHA_PAGO_GENERAL),
      FECHA_INICIO_MOVIMIENTOS: aISO(f.FECHA_INICIO_MOVIMIENTOS),
      FECHA_FIN_MOVIMIENTOS: aISO(f.FECHA_FIN_MOVIMIENTOS),
      YA_MARCADA_PAGADA: Number(f.ID_STATUS) === 2,
    }));

    const pendientes = data.filter(f => !f.YA_MARCADA_PAGADA);

    res.json({
      success: true,
      data,
      totales: {
        numero: pendientes.length,
        monto: aPesos(pendientes.reduce((a, f) => a + aCentavos(f.TOTAL_FACTURA), 0)),
        sinRegistrar: data.length - pendientes.length,
      },
    });
  } catch (err) {
    console.error('Error al consultar las facturas por cobrar:', err);
    res.status(500).json({ success: false, message: 'Error al consultar las facturas.' });
  }
});

// Aplicar el cobro: ingreso en el banco y la factura queda pagada.
router.post('/banco/por-cobrar/:id/cobrar', subirComprobante, async (req, res) => {
  const limpiar = () => { if (req.file) borrarArchivo(`uploads/banco/${req.file.filename}`); };

  const fecha = String(req.body.fecha || '').trim();
  const referencia = String(req.body.referencia || '').trim();

  if (!req.body.idCuenta) { limpiar(); return res.status(400).json({ success: false, message: 'Elige a qué cuenta entra el dinero.' }); }
  if (!fecha) { limpiar(); return res.status(400).json({ success: false, message: 'Captura la fecha del cobro.' }); }
  if (!referencia) { limpiar(); return res.status(400).json({ success: false, message: 'Captura la referencia del cobro.' }); }

  const conexion = await dbPromesa.getConnection();
  try {
    await conexion.beginTransaction();

    const [[f]] = await conexion.query(
      'SELECT FOLIO, TOTAL_FACTURA, ID_STATUS FROM cxc_facturas WHERE ID_FACTURA = ? FOR UPDATE',
      [req.params.id]
    );
    if (!f) { await conexion.rollback(); limpiar(); return res.status(404).json({ success: false, message: 'Factura no encontrada.' }); }
    if (f.ID_STATUS === 3) {
      await conexion.rollback(); limpiar();
      return res.status(400).json({ success: false, message: 'Esa factura está cancelada.' });
    }

    // Puede cobrarse menos de lo facturado (una retención, una nota de
    // crédito), así que el monto se captura y por eso no se toma solo
    // de la factura.
    const monto = Math.round(Number(req.body.monto || f.TOTAL_FACTURA) * 100) / 100;
    if (!(monto > 0)) {
      await conexion.rollback(); limpiar();
      return res.status(400).json({ success: false, message: 'El monto cobrado tiene que ser mayor a cero.' });
    }

    await conexion.query('UPDATE cxc_facturas SET ID_STATUS = 2 WHERE ID_FACTURA = ?', [req.params.id]);

    await conexion.query(
      `INSERT INTO banco_movimientos
         (ID_CUENTA, FECHA, TIPO, CONCEPTO, MONTO, REFERENCIA, ORIGEN, ID_ORIGEN, FILE_PATH, FILE_NAME, USUARIO)
       VALUES (?, ?, 'INGRESO', ?, ?, ?, 'FACTURA_CXC', ?, ?, ?, ?)`,
      [
        req.body.idCuenta, fecha, `Cobro de la factura ${f.FOLIO}`.slice(0, 255), monto,
        referencia.slice(0, 100), req.params.id,
        req.file ? `uploads/banco/${req.file.filename}` : null,
        req.file ? req.file.originalname : null,
        (req.body.usuario || 'Sistema').slice(0, 30),
      ]
    );

    await conexion.commit();
    res.json({ success: true, message: `Cobro de la factura ${f.FOLIO} registrado en el banco.` });
  } catch (err) {
    await conexion.rollback(); limpiar();
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(400).json({ success: false, message: 'Esa factura ya tenía su cobro registrado.' });
    }
    console.error('Error al aplicar el cobro:', err);
    res.status(500).json({ success: false, message: 'Error al aplicar el cobro.' });
  } finally {
    conexion.release();
  }
});

// ═══════════════════════ ESTADO DE CUENTA ══════════════════════════════

// El saldo inicial del periodo es el saldo con el que abrió la cuenta
// más todo lo que pasó ANTES del rango. Sin eso, el estado de cuenta de
// un mes empezaría en cero y no serviría para conciliar.
router.get('/banco/estado-cuenta', async (req, res) => {
  const { idCuenta, desde, hasta, formato } = req.query;
  if (!idCuenta) return res.status(400).json({ success: false, message: 'Elige la cuenta.' });

  try {
    const [[cuenta]] = await dbPromesa.query(
      `SELECT c.*, b.BANCO_NAME FROM banco_cuentas c
         INNER JOIN c_bancos b ON b.ID_BANCO = c.ID_BANCO
        WHERE c.ID_CUENTA = ?`,
      [idCuenta]
    );
    if (!cuenta) return res.status(404).json({ success: false, message: 'Cuenta no encontrada.' });

    let saldoCentavos = aCentavos(cuenta.SALDO_INICIAL);
    if (desde) {
      const [[previo]] = await dbPromesa.query(
        `SELECT COALESCE(SUM(CASE WHEN TIPO = 'INGRESO' THEN MONTO END), 0) AS INGRESOS,
                COALESCE(SUM(CASE WHEN TIPO = 'EGRESO'  THEN MONTO END), 0) AS EGRESOS
           FROM banco_movimientos WHERE ID_CUENTA = ? AND FECHA < ?`,
        [idCuenta, desde]
      );
      saldoCentavos += aCentavos(previo.INGRESOS) - aCentavos(previo.EGRESOS);
    }
    const saldoInicial = aPesos(saldoCentavos);

    const condiciones = ['ID_CUENTA = ?'];
    const params = [idCuenta];
    if (desde) { condiciones.push('FECHA >= ?'); params.push(desde); }
    if (hasta) { condiciones.push('FECHA <= ?'); params.push(hasta); }

    const [filas] = await dbPromesa.query(
      `SELECT * FROM banco_movimientos
        WHERE ${condiciones.join(' AND ')}
        ORDER BY FECHA, ID_MOVIMIENTO`,
      params
    );

    // El saldo corriente se arrastra renglón por renglón, que es lo que
    // se compara contra el estado de cuenta del banco.
    const movimientos = filas.map(f => {
      saldoCentavos += (f.TIPO === 'INGRESO' ? 1 : -1) * aCentavos(f.MONTO);
      return {
        ...f,
        FECHA: aISO(f.FECHA),
        ORIGEN_TEXTO: ETIQUETA_ORIGEN[f.ORIGEN] || f.ORIGEN,
        ABONO: f.TIPO === 'INGRESO' ? Number(f.MONTO) : null,
        CARGO: f.TIPO === 'EGRESO' ? Number(f.MONTO) : null,
        SALDO: aPesos(saldoCentavos),
      };
    });

    const resumen = {
      saldoInicial,
      ingresos: aPesos(movimientos.reduce((a, m) => a + (m.ABONO ? aCentavos(m.ABONO) : 0), 0)),
      egresos: aPesos(movimientos.reduce((a, m) => a + (m.CARGO ? aCentavos(m.CARGO) : 0), 0)),
      saldoFinal: aPesos(saldoCentavos),
      numero: movimientos.length,
    };

    if (formato === 'excel') {
      return exportarExcel(res, cuenta, { desde, hasta }, movimientos, resumen);
    }

    res.json({
      success: true,
      cuenta: { ...cuenta, FECHA_INICIAL: aISO(cuenta.FECHA_INICIAL) },
      periodo: { desde: desde || null, hasta: hasta || null },
      data: movimientos,
      resumen,
    });
  } catch (err) {
    console.error('Error al armar el estado de cuenta:', err);
    res.status(500).json({ success: false, message: 'Error al armar el estado de cuenta.' });
  }
});

async function exportarExcel(res, cuenta, periodo, movimientos, resumen) {
  const libro = new ExcelJS.Workbook();
  const hoja = libro.addWorksheet('Estado de cuenta');

  const titulo = (texto) => {
    const fila = hoja.addRow([texto]);
    fila.font = { bold: true };
    return fila;
  };

  titulo('ESTADO DE CUENTA');
  hoja.addRow([`${cuenta.ALIAS} — ${cuenta.BANCO_NAME}`]);
  if (cuenta.NUMERO_CUENTA) hoja.addRow([`Cuenta: ${cuenta.NUMERO_CUENTA}`]);
  hoja.addRow([`Periodo: ${periodo.desde || 'desde el inicio'} al ${periodo.hasta || 'hoy'}`]);
  hoja.addRow([]);

  hoja.addRow(['Saldo inicial', resumen.saldoInicial]);
  hoja.addRow(['Ingresos', resumen.ingresos]);
  hoja.addRow(['Egresos', resumen.egresos]);
  const filaFinal = hoja.addRow(['Saldo final', resumen.saldoFinal]);
  filaFinal.font = { bold: true };
  hoja.addRow([]);

  const encabezado = hoja.addRow(['Fecha', 'Concepto', 'Referencia', 'Origen', 'Cargo', 'Abono', 'Saldo']);
  encabezado.font = { bold: true };

  movimientos.forEach(m => {
    hoja.addRow([m.FECHA, m.CONCEPTO, m.REFERENCIA || '', m.ORIGEN_TEXTO, m.CARGO, m.ABONO, m.SALDO]);
  });

  hoja.columns = [
    { width: 12 }, { width: 50 }, { width: 20 }, { width: 24 },
    { width: 14 }, { width: 14 }, { width: 16 },
  ];
  ['E', 'F', 'G'].forEach(col => {
    hoja.getColumn(col).numFmt = '$#,##0.00';
  });
  hoja.getColumn('B').numFmt = '@';

  const nombre = `estado-de-cuenta-${cuenta.ALIAS.replace(/[^\w-]+/g, '-')}.xlsx`;
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename=${nombre}`);
  await libro.xlsx.write(res);
  res.end();
}

module.exports = router;
