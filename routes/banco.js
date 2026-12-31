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
const ORIGENES = ['MANUAL', 'PAGO_PROVEEDOR', 'PAGO_RECURRENTE', 'MANTENIMIENTO', 'NOMINA', 'FACTURA_CXC'];

// Lo que se puede pagar desde Pagos por Aplicar.
const ORIGENES_PAGO = ['PAGO_PROVEEDOR', 'PAGO_RECURRENTE', 'MANTENIMIENTO', 'NOMINA'];

// Un pago a proveedor va a UNA cuenta y por eso se le exige; la nomina
// es una dispersion a las cuentas de todos los empleados y no hay una
// sola cuenta destino que escribir.
const EXIGEN_CUENTA_DESTINO = ['PAGO_PROVEEDOR', 'PAGO_RECURRENTE', 'MANTENIMIENTO'];

// Tope de órdenes en una sola dispersión. No es una regla del banco: es
// para que un error de selección no se convierta en cien movimientos.
const TOPE_PARTIDAS = 50;

const ETIQUETA_ORIGEN = {
  MANUAL: 'Captura manual',
  PAGO_PROVEEDOR: 'Pago a proveedor',
  PAGO_RECURRENTE: 'Pago recurrente',
  MANTENIMIENTO: 'Mantenimiento / gestoría',
  NOMINA: 'Nómina',
  FACTURA_CXC: 'Cobro de factura',
};

// Un pago a proveedor necesita saber A QUÉ CUENTA DE ÉL se deposita. Si
// el proveedor no tiene ninguna registrada el pago no procede: pagar sin
// cuenta destino deja un egreso que nadie puede conciliar después.
async function cuentasDelProveedor(ejecutor, idProveedor) {
  if (!idProveedor) return [];
  const [filas] = await ejecutor.query(
    `SELECT c.ID_CUENTA, c.TIPO_CUENTA, c.NUMERO_CUENTA, c.CLABE,
            COALESCE(b.BANCO_NAME, 'Sin banco') AS BANCO_NAME
       FROM proveedores_cuenta c
       LEFT JOIN c_bancos b ON b.ID_BANCO = c.ID_BANCO
      WHERE c.ID_PROVEEDOR = ?
      ORDER BY c.TIPO_CUENTA, c.ID_CUENTA`,
    [idProveedor]
  );
  return filas;
}

// Texto corto que se guarda como fotografía en el movimiento: el
// proveedor puede cambiar su CLABE el año que entra y el movimiento
// viejo tiene que seguir diciendo a dónde se mandó el dinero.
function etiquetaCuenta(c) {
  const numero = c.CLABE || c.NUMERO_CUENTA || '';
  const final = numero ? `****${String(numero).slice(-4)}` : 'sin número';
  return `${c.BANCO_NAME} ${final}`.slice(0, 80);
}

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
    // Un pago ÚNICO autorizado es un renglón: ID_ORIGEN es el ID_PAGO.
    const [unicos] = await dbPromesa.query(
      `SELECT 'PAGO_PROVEEDOR' AS ORIGEN, p.ID_PAGO AS ID_ORIGEN, p.FOLIO,
              pr.ID_PROVEEDOR, pr.NOMBRE_EMPRESARIAL AS BENEFICIARIO, p.DESCRIPCION,
              p.TOTAL AS MONTO, p.NUMERO_OC, p.OC_FILE_PATH,
              COALESCE(p.FECHA_PROGRAMADA, DATE(p.FECHA_SOLICITUD)) AS FECHA,
              p.AUTORIZADA_POR, 1 AS NUMERO, 1 AS DE_CUANTOS
         FROM pagos_proveedores p
         INNER JOIN proveedores pr ON pr.ID_PROVEEDOR = p.ID_PROVEEDOR
        WHERE p.ESTATUS = 'AUTORIZADA'
          AND p.TIPO_PAGO <> 'RECURRENTE'
          AND NOT EXISTS (SELECT 1 FROM banco_movimientos m
                           WHERE m.ORIGEN = 'PAGO_PROVEEDOR' AND m.ID_ORIGEN = p.ID_PAGO)`
    );

    // Un RECURRENTE es un renglón por cada fecha que falte de pagar, con
    // su día ya puesto. ID_ORIGEN es el ID_FECHA, no el ID_PAGO: si
    // fuera el ID_PAGO, el UNIQUE (ORIGEN, ID_ORIGEN) dejaría pagar solo
    // la primera de las doce exhibiciones.
    const [recurrentes] = await dbPromesa.query(
      `SELECT 'PAGO_RECURRENTE' AS ORIGEN, f.ID_FECHA AS ID_ORIGEN, p.FOLIO,
              pr.ID_PROVEEDOR, pr.NOMBRE_EMPRESARIAL AS BENEFICIARIO, p.DESCRIPCION,
              f.MONTO, p.NUMERO_OC, p.OC_FILE_PATH, f.FECHA_PROGRAMADA AS FECHA,
              p.AUTORIZADA_POR, f.NUMERO, p.NUM_PAGOS AS DE_CUANTOS
         FROM pagos_proveedores_fechas f
         INNER JOIN pagos_proveedores p ON p.ID_PAGO = f.ID_PAGO
         INNER JOIN proveedores pr ON pr.ID_PROVEEDOR = p.ID_PROVEEDOR
        WHERE p.ESTATUS = 'AUTORIZADA'
          AND p.TIPO_PAGO = 'RECURRENTE'
          AND NOT EXISTS (SELECT 1 FROM banco_movimientos m
                           WHERE m.ORIGEN = 'PAGO_RECURRENTE' AND m.ID_ORIGEN = f.ID_FECHA)`
    );

    const proveedores = [...unicos, ...recurrentes];

    const [mantenimientos] = await dbPromesa.query(
      `SELECT 'MANTENIMIENTO' AS ORIGEN, m.ID_MANTENIMIENTO AS ID_ORIGEN, m.FOLIO_OC AS FOLIO,
              m.ID_PROVEEDOR,
              COALESCE(pr.NOMBRE_EMPRESARIAL, 'Sin proveedor') AS BENEFICIARIO,
              CONCAT(m.TIPO, ': ', COALESCE(m.DESCRIPCION, '')) AS DESCRIPCION,
              COALESCE(m.MONTO_REAL, m.MONTO_ESTIMADO) AS MONTO,
              m.FOLIO_OC AS NUMERO_OC, NULL AS OC_FILE_PATH,
              m.FECHA_SOLICITUD AS FECHA, m.AUTORIZADO_POR AS AUTORIZADA_POR,
              1 AS NUMERO, 1 AS DE_CUANTOS
         FROM mantenimientos m
         LEFT JOIN proveedores pr ON pr.ID_PROVEEDOR = m.ID_PROVEEDOR
        WHERE m.FOLIO_OC IS NOT NULL
          AND m.ESTATUS <> 'CANCELADA'
          AND m.FECHA_PAGO IS NULL
          AND NOT EXISTS (SELECT 1 FROM banco_movimientos b
                           WHERE b.ORIGEN = 'MANTENIMIENTO' AND b.ID_ORIGEN = m.ID_MANTENIMIENTO)`
    );

    // El filtro de fecha va sobre la fecha PROGRAMADA de pago, que es la
    // que le sirve a tesorería para armar la dispersión del día o de la
    // semana. Se aplica aquí y no en el SQL porque las dos consultas de
    // arriba traen la fecha de campos distintos.
    const desde = String(req.query.desde || '').trim();
    const hasta = String(req.query.hasta || '').trim();

    // La nomina autorizada, agrupada por folio: al banco se le manda UNA
    // dispersion por periodo, no una transferencia por empleado.
    //
    // Se paga lo que esta autorizado (STATUS_PAYROLL = 1) y todavia no
    // tiene dispersion. Un folio puede traer empleados autorizados y
    // otros no: en ese caso el renglon vale solo por los autorizados y
    // el folio vuelve a aparecer por la diferencia cuando autoricen al
    // resto. Esperar el folio completo dejaria la nomina trabada por un
    // empleado pendiente.
    const [nominas] = await dbPromesa.query(
      `SELECT 'NOMINA' AS ORIGEN, p.FOLIO AS ID_ORIGEN, p.FOLIO,
              NULL AS ID_PROVEEDOR,
              CONCAT('Nómina · ', COUNT(*), ' empleado', IF(COUNT(*) = 1, '', 's')) AS BENEFICIARIO,
              CONCAT('Dispersión de nómina del ',
                     DATE_FORMAT(MIN(p.PERIOD_START), '%d/%m/%Y'), ' al ',
                     DATE_FORMAT(MAX(p.PERIOD_END), '%d/%m/%Y')) AS DESCRIPCION,
              -- NET_SALARY es FLOAT (viene de antes) y un SUM directo saca
              -- cosas como 102895.85009765625. Se redondea cada sueldo y
              -- luego se suma, igual que hace aplicarUnPago en centavos,
              -- para que la pantalla y el movimiento del banco coincidan
              -- al centavo. Cambiar la columna a DECIMAL toca los 245
              -- renglones reales y todas las pantallas de nómina: es otra
              -- adecuación, no esta.
              ROUND(SUM(ROUND(p.NET_SALARY, 2)), 2) AS MONTO,
              NULL AS NUMERO_OC, NULL AS OC_FILE_PATH,
              MAX(p.PAYMENT_DATE) AS FECHA,
              NULL AS AUTORIZADA_POR, 1 AS NUMERO, 1 AS DE_CUANTOS,
              COUNT(*) AS NUM_EMPLEADOS,
              (SELECT COUNT(*) FROM payroll t WHERE t.FOLIO = p.FOLIO) AS EMPLEADOS_FOLIO
         FROM payroll p
        WHERE p.STATUS_PAYROLL = 1
          AND p.ID_DISPERSION IS NULL
        GROUP BY p.FOLIO
       HAVING ROUND(SUM(ROUND(p.NET_SALARY, 2)), 2) > 0`
    );

    const crudos = [...proveedores, ...mantenimientos, ...nominas]
      .filter(f => !req.query.origen || f.ORIGEN === String(req.query.origen).toUpperCase())
      .filter(f => {
        const fecha = aISO(f.FECHA);
        if (desde && (!fecha || fecha < desde)) return false;
        if (hasta && (!fecha || fecha > hasta)) return false;
        return true;
      });

    // Las cuentas del proveedor se traen de una sola consulta y se
    // reparten en memoria: una consulta por renglón pondría de rodillas
    // la pantalla cuando haya cien pagos por aplicar.
    const ids = [...new Set(crudos.map(f => f.ID_PROVEEDOR).filter(Boolean))];
    const porProveedor = new Map();
    if (ids.length) {
      const [cuentas] = await dbPromesa.query(
        `SELECT c.ID_PROVEEDOR, c.ID_CUENTA, c.TIPO_CUENTA, c.NUMERO_CUENTA, c.CLABE,
                COALESCE(b.BANCO_NAME, 'Sin banco') AS BANCO_NAME
           FROM proveedores_cuenta c
           LEFT JOIN c_bancos b ON b.ID_BANCO = c.ID_BANCO
          WHERE c.ID_PROVEEDOR IN (?)
          ORDER BY c.TIPO_CUENTA, c.ID_CUENTA`,
        [ids]
      );
      cuentas.forEach(c => {
        if (!porProveedor.has(c.ID_PROVEEDOR)) porProveedor.set(c.ID_PROVEEDOR, []);
        porProveedor.get(c.ID_PROVEEDOR).push(c);
      });
    }

    const hoy = new Date().toISOString().slice(0, 10);

    const data = crudos
      .map(f => {
        const cuentas = porProveedor.get(f.ID_PROVEEDOR) || [];
        const fecha = aISO(f.FECHA);
        const exigeCuenta = EXIGEN_CUENTA_DESTINO.includes(f.ORIGEN);
        return {
          ...f,
          FECHA: fecha,
          ORIGEN_TEXTO: ETIQUETA_ORIGEN[f.ORIGEN],
          VENCIDA: Boolean(fecha) && fecha < hoy,
          POR_VENCER: Boolean(fecha) && fecha > hoy,
          CUENTAS: cuentas,
          REQUIERE_CUENTA: exigeCuenta,
          // Sin cuenta destino solo bloquea a quien sí la necesita: si
          // no, la nómina saldría marcada "SIN CUENTA" y sin poder
          // pagarse nunca, porque ningún proveedor la respalda.
          SIN_CUENTA: exigeCuenta && cuentas.length === 0,
        };
      })
      .sort((a, b) => String(a.FECHA).localeCompare(String(b.FECHA)) || a.NUMERO - b.NUMERO);

    const totales = {
      numero: data.length,
      monto: aPesos(data.reduce((a, f) => a + aCentavos(f.MONTO), 0)),
      sinCuenta: data.filter(f => f.SIN_CUENTA).length,
      vencidas: data.filter(f => f.VENCIDA).length,
    };

    if (String(req.query.formato).toLowerCase() === 'excel') {
      return exportarPorPagar(res, { desde, hasta }, data, totales);
    }

    res.json({ success: true, data, totales });
  } catch (err) {
    console.error('Error al consultar lo que está por pagar:', err);
    res.status(500).json({ success: false, message: 'Error al consultar los pagos por aplicar.' });
  }
});

// Pagar: marca la orden en su módulo y registra el egreso, todo o nada.
// Un error que SÍ se le puede enseñar al usuario. Todo lo demás se
// registra y sale como "Error al aplicar el pago", sin filtrar detalles
// internos a la pantalla.
class ErrorDePago extends Error {
  constructor(mensaje, extra = {}) {
    super(mensaje);
    this.publico = true;
    Object.assign(this, extra);
  }
}

// Aplica UN pago dentro de una transacción YA ABIERTA. No hace commit ni
// rollback: de eso se encarga quien la abrió, que es lo que permite que
// un lote completo se deshaga si una sola de sus órdenes falla.
//
// Lanza ErrorDePago cuando el motivo es del negocio.
async function aplicarUnPago(conexion, d) {
  const { origen, id, idCuenta, fecha, referencia, usuario, archivo, folioLote } = d;
  const rutaArchivo = archivo ? archivo.ruta : null;
  const nombreArchivo = archivo ? archivo.nombre : null;

  let concepto;
  let monto;
  let idProveedor = null;
  let folio = '';
  // Casi siempre el movimiento apunta al id que llegó. La nómina es la
  // excepción: llega el folio (texto) y el movimiento tiene que apuntar
  // a la dispersión que se crea aquí, porque ID_ORIGEN es entero.
  let idOrigen = id;
  // Lo que hay que hacer DESPUÉS de insertar el movimiento. El
  // recurrente solo se cierra cuando ya no le queda ninguna fecha
  // pendiente, y eso no se puede saber antes de insertar esta.
  let alTerminar = null;

  if (origen === 'PAGO_RECURRENTE') {
    const [[f]] = await conexion.query(
      `SELECT f.ID_FECHA, f.ID_PAGO, f.NUMERO, f.MONTO,
              p.FOLIO, p.ESTATUS, p.DESCRIPCION, p.NUM_PAGOS,
              pr.ID_PROVEEDOR, pr.NOMBRE_EMPRESARIAL
         FROM pagos_proveedores_fechas f
         INNER JOIN pagos_proveedores p ON p.ID_PAGO = f.ID_PAGO
         INNER JOIN proveedores pr ON pr.ID_PROVEEDOR = p.ID_PROVEEDOR
        WHERE f.ID_FECHA = ? FOR UPDATE`,
      [id]
    );
    if (!f) throw new ErrorDePago('Esa fecha de pago no existe.', { estado: 404 });
    if (f.ESTATUS !== 'AUTORIZADA') {
      throw new ErrorDePago(f.ESTATUS === 'PAGADA'
        ? `${f.FOLIO} ya quedó pagada por completo.`
        : `${f.FOLIO} está ${String(f.ESTATUS).toLowerCase()}: no se puede pagar.`);
    }

    folio = f.FOLIO;
    idProveedor = f.ID_PROVEEDOR;
    monto = f.MONTO;
    concepto = `${f.FOLIO} (${f.NUMERO}/${f.NUM_PAGOS}) · ${f.NOMBRE_EMPRESARIAL} · ${f.DESCRIPCION}`;

    alTerminar = async () => {
      const [[{ faltan }]] = await conexion.query(
        `SELECT COUNT(*) AS faltan
           FROM pagos_proveedores_fechas fe
          WHERE fe.ID_PAGO = ?
            AND NOT EXISTS (SELECT 1 FROM banco_movimientos m
                             WHERE m.ORIGEN = 'PAGO_RECURRENTE' AND m.ID_ORIGEN = fe.ID_FECHA)`,
        [f.ID_PAGO]
      );
      if (faltan > 0) return `Pago ${f.NUMERO} de ${f.NUM_PAGOS} de ${f.FOLIO} aplicado. Faltan ${faltan}.`;

      await conexion.query(
        `UPDATE pagos_proveedores
            SET ESTATUS = 'PAGADA', PAGADA_POR = ?, FECHA_PAGO = ?, REFERENCIA_PAGO = ?
          WHERE ID_PAGO = ?`,
        [usuario, fecha, referencia.slice(0, 100), f.ID_PAGO]
      );
      return `Último pago de ${f.FOLIO} aplicado: la solicitud queda pagada por completo.`;
    };
  } else if (origen === 'NOMINA') {
    // Aquí el "id" es el FOLIO de la nómina.
    //
    // El FOR UPDATE sobre los renglones autorizados es lo que impide el
    // doble pago: el UNIQUE (ORIGEN, ID_ORIGEN) no sirve de candado
    // porque cada intento crearía una dispersión nueva con otro id. Si
    // dos personas le dan al mismo tiempo, la segunda espera el lock y
    // al entrar ya no encuentra renglones sin dispersión.
    const folioNomina = String(id || '').trim();
    const [renglones] = await conexion.query(
      `SELECT ID_PAYROLL, NET_SALARY, PERIOD_START, PERIOD_END
         FROM payroll
        WHERE FOLIO = ? AND STATUS_PAYROLL = 1 AND ID_DISPERSION IS NULL
        FOR UPDATE`,
      [folioNomina]
    );

    if (renglones.length === 0) {
      // Dos motivos muy distintos y conviene distinguirlos: o el folio
      // no existe, o ya se pagó, o le falta autorización.
      const [[resumen]] = await conexion.query(
        `SELECT COUNT(*) AS total,
                SUM(ID_DISPERSION IS NOT NULL) AS pagados,
                SUM(STATUS_PAYROLL <> 1 OR STATUS_PAYROLL IS NULL) AS sinAutorizar
           FROM payroll WHERE FOLIO = ?`,
        [folioNomina]
      );
      if (!resumen || resumen.total === 0) {
        throw new ErrorDePago('Esa nómina no existe.', { estado: 404 });
      }
      if (Number(resumen.sinAutorizar) === Number(resumen.total)) {
        throw new ErrorDePago(`La nómina ${folioNomina} todavía no está autorizada.`);
      }
      throw new ErrorDePago(`La nómina ${folioNomina} ya se pagó.`);
    }

    folio = folioNomina;
    monto = aPesos(renglones.reduce((a, r) => a + aCentavos(r.NET_SALARY), 0));

    const [disp] = await conexion.query(
      `INSERT INTO nomina_dispersiones
         (FOLIO, NUM_EMPLEADOS, MONTO, FECHA_PAGO, REFERENCIA, USUARIO)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [folioNomina, renglones.length, monto, fecha, referencia.slice(0, 100), usuario]
    );
    idOrigen = disp.insertId;

    // Se marcan por id y no por folio: si alguien autoriza a otro
    // empleado mientras esto corre, ese renglón no debe quedar marcado
    // como pagado por una dispersión que no lo incluyó.
    await conexion.query(
      'UPDATE payroll SET ID_DISPERSION = ? WHERE ID_PAYROLL IN (?)',
      [idOrigen, renglones.map(r => r.ID_PAYROLL)]
    );

    concepto = `${folioNomina} · Nómina · ${renglones.length} empleado` +
               `${renglones.length === 1 ? '' : 's'}`;

    alTerminar = async () => {
      const [[{ faltan }]] = await conexion.query(
        `SELECT COUNT(*) AS faltan FROM payroll
          WHERE FOLIO = ? AND ID_DISPERSION IS NULL`,
        [folioNomina]
      );
      const base = `Nómina ${folioNomina} pagada: ${renglones.length} empleado` +
                   `${renglones.length === 1 ? '' : 's'}.`;
      return faltan > 0
        ? `${base} Quedan ${faltan} sin autorizar, que no entraron en esta dispersión.`
        : base;
    };
  } else if (origen === 'PAGO_PROVEEDOR') {
    const [[p]] = await conexion.query(
      `SELECT p.FOLIO, p.ESTATUS, p.TOTAL, p.DESCRIPCION, p.TIPO_PAGO,
              pr.ID_PROVEEDOR, pr.NOMBRE_EMPRESARIAL
         FROM pagos_proveedores p
         INNER JOIN proveedores pr ON pr.ID_PROVEEDOR = p.ID_PROVEEDOR
        WHERE p.ID_PAGO = ? FOR UPDATE`,
      [id]
    );
    if (!p) throw new ErrorDePago('Solicitud no encontrada.', { estado: 404 });
    if (p.ESTATUS !== 'AUTORIZADA') {
      throw new ErrorDePago(p.ESTATUS === 'PAGADA'
        ? `${p.FOLIO} ya está pagada.`
        : `${p.FOLIO} no está autorizada.`);
    }
    if (p.TIPO_PAGO === 'RECURRENTE') {
      throw new ErrorDePago(`${p.FOLIO} es recurrente: se paga fecha por fecha, no de una sola vez.`);
    }

    await conexion.query(
      `UPDATE pagos_proveedores
          SET ESTATUS = 'PAGADA', PAGADA_POR = ?, FECHA_PAGO = ?, REFERENCIA_PAGO = ?,
              PAGO_FILE_PATH = COALESCE(?, PAGO_FILE_PATH),
              PAGO_FILE_NAME = COALESCE(?, PAGO_FILE_NAME)
        WHERE ID_PAGO = ?`,
      [usuario, fecha, referencia.slice(0, 100), rutaArchivo, nombreArchivo, id]
    );

    folio = p.FOLIO;
    idProveedor = p.ID_PROVEEDOR;
    monto = p.TOTAL;
    concepto = `${p.FOLIO} · ${p.NOMBRE_EMPRESARIAL} · ${p.DESCRIPCION}`;
  } else {
    const [[m]] = await conexion.query(
      `SELECT m.FOLIO_OC, m.ESTATUS, m.FECHA_PAGO, m.TIPO, m.DESCRIPCION, m.ID_PROVEEDOR,
              COALESCE(m.MONTO_REAL, m.MONTO_ESTIMADO) AS MONTO,
              COALESCE(pr.NOMBRE_EMPRESARIAL, 'Sin proveedor') AS NOMBRE_EMPRESARIAL
         FROM mantenimientos m
         LEFT JOIN proveedores pr ON pr.ID_PROVEEDOR = m.ID_PROVEEDOR
        WHERE m.ID_MANTENIMIENTO = ? FOR UPDATE`,
      [id]
    );
    if (!m) throw new ErrorDePago('Orden no encontrada.', { estado: 404 });
    if (m.ESTATUS === 'CANCELADA') throw new ErrorDePago(`${m.FOLIO_OC} está cancelada: no se puede pagar.`);
    if (m.FECHA_PAGO) throw new ErrorDePago(`${m.FOLIO_OC} ya tiene fecha de pago.`);

    await conexion.query(
      'UPDATE mantenimientos SET FECHA_PAGO = ? WHERE ID_MANTENIMIENTO = ?',
      [fecha, id]
    );

    folio = m.FOLIO_OC;
    idProveedor = m.ID_PROVEEDOR;
    monto = m.MONTO;
    concepto = `${m.FOLIO_OC} · ${m.NOMBRE_EMPRESARIAL} · ${m.TIPO}`;
  }

  if (!(Number(monto) > 0)) {
    throw new ErrorDePago(`${folio} no tiene monto capturado: no se puede pagar en cero.`);
  }

  // ── A QUÉ CUENTA DEL PROVEEDOR SE LE DEPOSITA ───────────────────────
  // Se valida aquí, aunque la pantalla ya lo haya revisado: quien pega
  // la petición a mano se salta la pantalla, no esto. Como todo va en
  // una transacción, los UPDATE de arriba se deshacen al lanzar.
  //
  // La nómina no pasa por aquí: va a las cuentas de todos los empleados
  // y no hay una sola cuenta que anotar. Queda con CUENTA_DESTINO nula y
  // el detalle de a quién se le pagó vive en la dispersión.
  let elegida = null;
  if (EXIGEN_CUENTA_DESTINO.includes(origen)) {
    const cuentas = await cuentasDelProveedor(conexion, idProveedor);
    if (cuentas.length === 0) {
      throw new ErrorDePago(
        `El proveedor de ${folio} no tiene ninguna cuenta bancaria registrada. Captúrasela en Proveedores y vuelve a intentar.`,
        { sinCuenta: true }
      );
    }

    // Con una sola cuenta no hay nada que elegir y se toma esa; con
    // varias, la pantalla manda cuál. Una cuenta que no sea de ese
    // proveedor se rechaza: el id viaja por la petición.
    elegida = d.idCuentaDestino
      ? cuentas.find(c => String(c.ID_CUENTA) === String(d.idCuentaDestino))
      : (cuentas.length === 1 ? cuentas[0] : null);

    if (!elegida) {
      throw new ErrorDePago(d.idCuentaDestino
        ? `La cuenta destino que se mandó para ${folio} no es de ese proveedor.`
        : `Elige a cuál de las cuentas del proveedor se le deposita ${folio}.`);
    }
  }

  // El UNIQUE de (ORIGEN, ID_ORIGEN) es lo que de verdad impide el doble
  // pago si dos personas le dan al mismo tiempo.
  await conexion.query(
    `INSERT INTO banco_movimientos
       (ID_CUENTA, FECHA, TIPO, CONCEPTO, MONTO, REFERENCIA, FOLIO_LOTE, ORIGEN, ID_ORIGEN,
        ID_CUENTA_DESTINO, CUENTA_DESTINO, FILE_PATH, FILE_NAME, USUARIO)
     VALUES (?, ?, 'EGRESO', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      idCuenta, fecha, concepto.slice(0, 255), monto, referencia.slice(0, 100), folioLote || null,
      origen, idOrigen,
      elegida ? elegida.ID_CUENTA : null,
      elegida ? etiquetaCuenta(elegida) : null,
      rutaArchivo, nombreArchivo, usuario,
    ]
  );

  const cierre = alTerminar ? await alTerminar() : null;

  return {
    folio,
    monto: Number(monto),
    cuenta: elegida ? etiquetaCuenta(elegida) : null,
    mensaje: cierre || `Pago de ${folio} aplicado.`,
  };
}

// Lo que comparten el pago suelto y el pago mixto.
// El comprobante se exige AQUI y no en cada ruta porque esta funcion es
// la puerta por la que pasan los dos caminos que sacan dinero (el pago
// suelto y la dispersion en lote). Si manana se agrega un tercero, la
// regla ya lo cubre sin que nadie se acuerde de copiarla.
//
// Se exige solo al pagar. El cobro valida aparte, a proposito: cuando el
// dinero entra, el respaldo suele llegar despues en el estado de cuenta,
// y exigirlo ahi frenaria la captura sin que nadie pueda hacer nada.
//
// Y se revisa en el servidor, no solo en la pantalla: la validacion del
// navegador se brinca con cualquier cliente que hable HTTP, y lo que se
// esta protegiendo es que no quede un egreso registrado sin con que
// comprobarlo cuando llegue la conciliacion.
function leerDatosDelPago(body, archivo) {
  const fecha = String(body.fecha || '').trim();
  const referencia = String(body.referencia || '').trim();

  if (!body.idCuenta) return { error: 'Elige de qué cuenta sale el pago.' };
  if (!fecha) return { error: 'Captura la fecha del pago.' };
  if (!referencia) return { error: 'Captura la referencia del pago.' };
  if (!archivo) return { error: 'Adjunta el comprobante del pago: sin comprobante no se puede aplicar.' };

  return {
    idCuenta: body.idCuenta,
    fecha,
    referencia,
    usuario: (body.usuario || 'Sistema').slice(0, 30),
  };
}

function respuestaDeError(res, err, limpiar) {
  limpiar();
  if (err && err.publico) {
    return res.status(err.estado || 400).json({
      success: false, message: err.message, sinCuenta: err.sinCuenta,
    });
  }
  if (err && err.code === 'ER_DUP_ENTRY') {
    return res.status(400).json({ success: false, message: 'Una de esas órdenes ya tenía su pago registrado en el banco.' });
  }
  console.error('Error al aplicar el pago:', err);
  return res.status(500).json({ success: false, message: 'Error al aplicar el pago.' });
}

// ── PAGO SUELTO ────────────────────────────────────────────────────────
router.post('/banco/por-pagar/:origen/:id/pagar', subirComprobante, async (req, res) => {
  const limpiar = () => { if (req.file) borrarArchivo(`uploads/banco/${req.file.filename}`); };

  const origen = String(req.params.origen || '').toUpperCase();
  if (!ORIGENES_PAGO.includes(origen)) {
    limpiar(); return res.status(400).json({ success: false, message: 'Origen no válido.' });
  }

  const base = leerDatosDelPago(req.body, req.file);
  if (base.error) { limpiar(); return res.status(400).json({ success: false, message: base.error }); }

  const conexion = await dbPromesa.getConnection();
  try {
    await conexion.beginTransaction();
    const r = await aplicarUnPago(conexion, {
      ...base,
      origen,
      id: req.params.id,
      idCuentaDestino: req.body.idCuentaDestino,
      archivo: req.file ? { ruta: `uploads/banco/${req.file.filename}`, nombre: req.file.originalname } : null,
    });
    await conexion.commit();
    res.json({
      success: true,
      message: r.cuenta ? `${r.mensaje} Depósito a ${r.cuenta}.` : r.mensaje,
    });
  } catch (err) {
    await conexion.rollback();
    return respuestaDeError(res, err, limpiar);
  } finally {
    conexion.release();
  }
});

// ── PAGO MIXTO ─────────────────────────────────────────────────────────
// Varias órdenes en una sola dispersión. Es TODO O NADA a propósito: una
// transferencia que se aplicó a medias deja órdenes dadas por pagadas
// con dinero que nunca salió, y eso no se nota hasta la conciliación.
//
// Cada orden conserva SU movimiento; el lote solo los amarra entre sí
// para poder cuadrarlos contra la única línea que mostrará el banco.
router.post('/banco/por-pagar/lote', subirComprobante, async (req, res) => {
  const limpiar = () => { if (req.file) borrarArchivo(`uploads/banco/${req.file.filename}`); };

  const base = leerDatosDelPago(req.body, req.file);
  if (base.error) { limpiar(); return res.status(400).json({ success: false, message: base.error }); }

  let partidas;
  try {
    partidas = JSON.parse(req.body.partidas || '[]');
  } catch {
    limpiar(); return res.status(400).json({ success: false, message: 'No se entendió la lista de órdenes a pagar.' });
  }

  if (!Array.isArray(partidas) || partidas.length === 0) {
    limpiar(); return res.status(400).json({ success: false, message: 'Elige al menos una orden para pagar.' });
  }
  if (partidas.length > TOPE_PARTIDAS) {
    limpiar();
    return res.status(400).json({
      success: false,
      message: `Son demasiadas órdenes en un solo pago (el tope es ${TOPE_PARTIDAS}). Pártelo en dos dispersiones.`,
    });
  }
  if (partidas.some(p => !ORIGENES_PAGO.includes(String(p.origen || '').toUpperCase()))) {
    limpiar(); return res.status(400).json({ success: false, message: 'Una de las órdenes trae un origen no válido.' });
  }

  // La misma orden dos veces en el mismo lote la atraparía el UNIQUE,
  // pero con un mensaje que no dice nada. Mejor decirlo aquí.
  const llaves = partidas.map(p => `${String(p.origen).toUpperCase()}#${p.id}`);
  if (new Set(llaves).size !== llaves.length) {
    limpiar(); return res.status(400).json({ success: false, message: 'Hay una orden repetida en la selección.' });
  }

  const conexion = await dbPromesa.getConnection();
  try {
    await conexion.beginTransaction();

    // El consecutivo se lee dentro de la transacción; si dos lotes
    // salieran al mismo tiempo el peor caso es que compartan folio, y el
    // folio del lote no es llave de nada: solo sirve para agrupar.
    const [[{ ultimo }]] = await conexion.query(
      'SELECT MAX(CAST(SUBSTRING(FOLIO_LOTE, 6) AS UNSIGNED)) AS ultimo FROM banco_movimientos'
    );
    const folioLote = `LOTE-${String((ultimo || 0) + 1).padStart(5, '0')}`;

    const archivo = req.file
      ? { ruta: `uploads/banco/${req.file.filename}`, nombre: req.file.originalname }
      : null;

    const aplicados = [];
    for (const p of partidas) {
      aplicados.push(await aplicarUnPago(conexion, {
        ...base,
        origen: String(p.origen).toUpperCase(),
        id: p.id,
        idCuentaDestino: p.idCuentaDestino,
        archivo,
        folioLote,
      }));
    }

    await conexion.commit();

    const total = aplicados.reduce((a, r) => a + aCentavos(r.monto), 0);
    const destinos = new Set(aplicados.map(r => r.cuenta).filter(Boolean));
    const aCuentas = destinos.size ? ` a ${destinos.size} cuenta(s) de proveedor` : '';
    res.json({
      success: true,
      folioLote,
      message: `${folioLote}: ${aplicados.length} órdenes pagadas por ${aPesos(total).toFixed(2)}${aCuentas}.`,
      detalle: aplicados.map(r => `${r.folio}${r.cuenta ? ` · ${r.cuenta}` : ''}`),
    });
  } catch (err) {
    await conexion.rollback();
    return respuestaDeError(res, err, limpiar);
  } finally {
    conexion.release();
  }
});

// ═══════════════════════ COBROS DE FACTURAS ════════════════════════════

// Facturas de CXC que todavía no tienen su ingreso en el banco.
router.get('/banco/por-cobrar', async (req, res) => {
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
    // NO se lista: para tesorería ya está cobrada y lo único que le falta
    // es un apunte contable que puede no llegar nunca, así que dejarla a la
    // vista sólo ensucia la pantalla con trabajo que nadie va a hacer.
    //
    // Pero no se esconde para siempre: `incluirPagadas` las trae de vuelta.
    // Si alguien marca una factura como pagada desde CXC y después quiere
    // registrar el depósito, tiene que poder encontrarla; sin esa salida,
    // el único camino sería regresarle el estatus a mano en la base.
    const incluirPagadas = ['1', 'true', 'si', 'sí']
      .includes(String(req.query.incluirPagadas || '').trim().toLowerCase());
    const desde = String(req.query.desde || '').trim();
    const hasta = String(req.query.hasta || '').trim();

    const todas = filas.map(f => ({
      ...f,
      FECHA_PAGO_GENERAL: aISO(f.FECHA_PAGO_GENERAL),
      FECHA_INICIO_MOVIMIENTOS: aISO(f.FECHA_INICIO_MOVIMIENTOS),
      FECHA_FIN_MOVIMIENTOS: aISO(f.FECHA_FIN_MOVIMIENTOS),
      YA_MARCADA_PAGADA: Number(f.ID_STATUS) === 2,
    })).filter(f => {
      if (desde && (!f.FECHA_PAGO_GENERAL || f.FECHA_PAGO_GENERAL < desde)) return false;
      if (hasta && (!f.FECHA_PAGO_GENERAL || f.FECHA_PAGO_GENERAL > hasta)) return false;
      return true;
    });

    const pendientes = todas.filter(f => !f.YA_MARCADA_PAGADA);
    const data = incluirPagadas ? todas : pendientes;

    // `sinRegistrar` se cuenta sobre todas, no sobre las que se devuelven:
    // es justo el aviso de cuántas quedaron fuera de la vista, y si se
    // contara sobre `data` valdría cero siempre que estén ocultas, que es
    // cuando más falta hace decirlo.
    const totales = {
      numero: pendientes.length,
      monto: aPesos(pendientes.reduce((a, f) => a + aCentavos(f.TOTAL_FACTURA), 0)),
      sinRegistrar: todas.length - pendientes.length,
    };

    if (String(req.query.formato).toLowerCase() === 'excel') {
      return exportarPorCobrar(res, { desde, hasta }, data, totales);
    }

    res.json({ success: true, data, totales });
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

// Lo que comparten las tres exportaciones.
function hojaConTitulo(libro, nombre, titulo, periodo) {
  const hoja = libro.addWorksheet(nombre);
  const fila = hoja.addRow([titulo]);
  fila.font = { bold: true };
  hoja.addRow([`Periodo: ${periodo.desde || 'desde el inicio'} al ${periodo.hasta || 'sin tope'}`]);
  hoja.addRow([`Generado: ${new Date().toLocaleString('es-MX')}`]);
  hoja.addRow([]);
  return hoja;
}

async function enviarLibro(res, libro, nombre) {
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename=${nombre}`);
  await libro.xlsx.write(res);
  res.end();
}

// Se exporta lo que se está viendo, con los mismos filtros: un Excel que
// no cuadra con la pantalla no sirve para revisarlo con nadie.
async function exportarPorPagar(res, periodo, data, totales) {
  const libro = new ExcelJS.Workbook();
  const hoja = hojaConTitulo(libro, 'Por pagar', 'ÓRDENES AUTORIZADAS POR PAGAR', periodo);

  hoja.addRow(['Órdenes', totales.numero]);
  const filaTotal = hoja.addRow(['Importe total', totales.monto]);
  filaTotal.font = { bold: true };
  hoja.addRow(['Vencidas', totales.vencidas]);
  hoja.addRow(['Sin cuenta del proveedor', totales.sinCuenta]);
  hoja.addRow([]);

  const encabezado = hoja.addRow([
    'Folio', 'Origen', 'Exhibición', 'Programado', 'Estado', 'Beneficiario',
    'Cuenta destino', 'Concepto', 'Orden de compra', 'Autorizó', 'Importe',
  ]);
  encabezado.font = { bold: true };

  data.forEach(f => {
    hoja.addRow([
      f.FOLIO || '',
      f.ORIGEN_TEXTO,
      f.DE_CUANTOS > 1 ? `${f.NUMERO} de ${f.DE_CUANTOS}` : 'Única',
      f.FECHA || '',
      f.SIN_CUENTA ? 'SIN CUENTA' : (f.VENCIDA ? 'Vencido' : 'Al corriente'),
      f.BENEFICIARIO,
      // Con varias cuentas no se puede adelantar cuál se va a usar; se
      // ponen todas para que quien revisa sepa qué opciones hay.
      !f.REQUIERE_CUENTA
        ? 'Dispersión a los empleados'
        : (f.CUENTAS || []).map(c => `${c.BANCO_NAME} ${c.CLABE || c.NUMERO_CUENTA || 's/n'}`.trim()).join(' / ') || 'Sin cuenta registrada',
      f.DESCRIPCION || '',
      f.NUMERO_OC || '',
      f.AUTORIZADA_POR || '',
      Number(f.MONTO),
    ]);
  });

  hoja.columns = [
    { width: 14 }, { width: 22 }, { width: 12 }, { width: 13 }, { width: 14 },
    { width: 30 }, { width: 34 }, { width: 40 }, { width: 18 }, { width: 16 }, { width: 14 },
  ];
  hoja.getColumn('K').numFmt = '$#,##0.00';
  hoja.getColumn('A').numFmt = '@';

  await enviarLibro(res, libro, 'por-pagar.xlsx');
}

async function exportarPorCobrar(res, periodo, data, totales) {
  const libro = new ExcelJS.Workbook();
  const hoja = hojaConTitulo(libro, 'Por cobrar', 'FACTURAS POR REGISTRAR SU COBRO', periodo);

  hoja.addRow(['Facturas pendientes', totales.numero]);
  const filaTotal = hoja.addRow(['Importe pendiente', totales.monto]);
  filaTotal.font = { bold: true };
  hoja.addRow(['Ya pagadas sin depósito registrado', totales.sinRegistrar]);
  hoja.addRow([]);

  const encabezado = hoja.addRow(['Folio', 'Periodo facturado', 'Fecha de pago', 'Estatus en CXC', 'Total']);
  encabezado.font = { bold: true };

  data.forEach(f => {
    hoja.addRow([
      f.FOLIO,
      `${f.FECHA_INICIO_MOVIMIENTOS || ''} a ${f.FECHA_FIN_MOVIMIENTOS || ''}`,
      f.FECHA_PAGO_GENERAL || '',
      f.YA_MARCADA_PAGADA ? 'Pagada sin depósito' : 'Pendiente',
      Number(f.TOTAL_FACTURA),
    ]);
  });

  hoja.columns = [{ width: 24 }, { width: 26 }, { width: 14 }, { width: 22 }, { width: 16 }];
  hoja.getColumn('E').numFmt = '$#,##0.00';
  hoja.getColumn('A').numFmt = '@';

  await enviarLibro(res, libro, 'por-cobrar.xlsx');
}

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

  hoja.addRow([`Generado: ${new Date().toLocaleString('es-MX')}`]);
  hoja.addRow([]);

  hoja.addRow(['Saldo inicial', resumen.saldoInicial]);
  hoja.addRow(['Ingresos', resumen.ingresos]);
  hoja.addRow(['Egresos', resumen.egresos]);
  const filaFinal = hoja.addRow(['Saldo final', resumen.saldoFinal]);
  filaFinal.font = { bold: true };
  hoja.addRow(['Movimientos', resumen.numero]);
  hoja.addRow([]);

  // El lote va en su columna: es lo que permite cuadrar varios renglones
  // de aquí contra la única línea que muestra el banco por una
  // dispersión.
  //
  // ESTAS COLUMNAS SON LAS MISMAS QUE LAS DEL PDF, a propósito: este
  // Excel lo arma el servidor y el PDF lo arma la pantalla
  // (exportarPdf en public/bancoestadocuenta.html), así que es fácil
  // que se separen. Si se agrega o quita una columna aquí, hay que
  // hacerlo allá también.
  const encabezado = hoja.addRow([
    'Fecha', 'Concepto', 'Cuenta destino', 'Referencia', 'Lote', 'Origen', 'Cargo', 'Abono', 'Saldo',
  ]);
  encabezado.font = { bold: true };

  movimientos.forEach(m => {
    hoja.addRow([
      m.FECHA, m.CONCEPTO, m.CUENTA_DESTINO || '', m.REFERENCIA || '', m.FOLIO_LOTE || '',
      m.ORIGEN_TEXTO, m.CARGO, m.ABONO, m.SALDO,
    ]);
  });

  hoja.columns = [
    { width: 12 }, { width: 50 }, { width: 28 }, { width: 20 }, { width: 14 },
    { width: 24 }, { width: 14 }, { width: 14 }, { width: 16 },
  ];
  // Las de dinero se recorrieron a G, H e I al entrar "Cuenta destino".
  ['G', 'H', 'I'].forEach(col => {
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
