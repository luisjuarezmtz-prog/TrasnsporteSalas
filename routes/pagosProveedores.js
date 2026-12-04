// routes/pagosProveedores.js — Pago a Proveedores
//
// Tres pasos, cada uno pensado para una persona distinta:
//
//   1. Solicitar  (pantalla Pago a Proveedores)
//   2. Autorizar  (pantalla Autorización de Pagos, permiso aparte)
//   3. Pagar      (pantalla Pago a Proveedores)
//
// El proveedor sale del catálogo que ya existe; no se captura a mano.
// La orden de compra NO la genera el sistema: se anexa, y sin ese anexo
// no se puede autorizar, porque es justo lo que quien autoriza necesita
// ver.
'use strict';

const express = require('express');
const router = express.Router();
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const { dbPromesa } = require('../config/db');
const { UPLOADS_DIR } = require('./checks');
const { carpetaSegura, recibirArchivo } = require('../utils/subidaArchivos');

// ── Archivos ───────────────────────────────────────────────────────────
const DOCS_DIR = path.join(UPLOADS_DIR, 'pagosproveedores');
const TOPE_MB = 10;
if (!fs.existsSync(DOCS_DIR)) fs.mkdirSync(DOCS_DIR, { recursive: true });

const TIPOS_OK = ['application/pdf', 'image/jpeg', 'image/jpg', 'image/png'];
const EXTENSIONES_OK = ['.pdf', '.jpg', '.jpeg', '.png'];

// Algunos equipos mandan el archivo como application/octet-stream aunque
// sí sea un PDF. En ese caso se mira la extensión, para no rechazarle al
// usuario un documento que sí es válido.
function esAceptado(file) {
  if (TIPOS_OK.includes(file.mimetype)) return true;
  if (file.mimetype !== 'application/octet-stream') return false;
  return EXTENSIONES_OK.includes(path.extname(file.originalname).toLowerCase());
}

function almacen(prefijo) {
  return multer({
    storage: multer.diskStorage({
      destination: carpetaSegura(DOCS_DIR),
      filename: (req, file, cb) => {
        const ext = path.extname(file.originalname);
        cb(null, `${prefijo}-${req.params.id}-${Date.now()}-${Math.round(Math.random() * 1e6)}${ext}`);
      },
    }),
    limits: { fileSize: TOPE_MB * 1024 * 1024 },
    fileFilter: (_req, file, cb) => cb(esAceptado(file) ? null : new Error('Solo se acepta PDF, JPG o PNG.'), esAceptado(file)),
  });
}

const subirOrdenCompra = recibirArchivo(almacen('oc').single('documento'), TOPE_MB);
const subirComprobante = recibirArchivo(almacen('pago').single('comprobante'), TOPE_MB);

// Un pago ya hecho no puede regresar a solicitado, y no hay forma de
// llegar a PAGADA sin pasar por AUTORIZADA.
const TRANSICIONES = {
  SOLICITADA: ['AUTORIZADA', 'RECHAZADA', 'CANCELADA'],
  AUTORIZADA: ['PAGADA', 'CANCELADA'],
  PAGADA: [],
  RECHAZADA: [],
  CANCELADA: [],
};

const ETIQUETA = {
  SOLICITADA: 'solicitada',
  AUTORIZADA: 'autorizada',
  PAGADA: 'pagada',
  RECHAZADA: 'rechazada',
  CANCELADA: 'cancelada',
};

// El IVA se calcula SIEMPRE aquí y nunca se toma de lo que mande la
// pantalla: si no, cualquiera podría pedir la autorización de un total
// que no corresponde al subtotal capturado.
//
// Las tasas son las que hay en México hoy: 16% general, 8% de la franja
// fronteriza y 0% para lo exento.
const TASAS_IVA = [16, 8, 0];

function calcularImpuestos(subtotal, tasa) {
  const iva = Math.round(subtotal * tasa) / 100;
  return { subtotal, tasa, iva, total: Math.round((subtotal + iva) * 100) / 100 };
}

// ── Calendario de pagos ────────────────────────────────────────────────
// Un recurrente cobra el TOTAL COMPLETO en cada fecha: una iguala de
// $11,600 al mes por 12 meses son $139,200, no $11,600 repartidos. No
// reparte nada.
const FRECUENCIAS = {
  SEMANAL: { etiqueta: 'Semanal', dias: 7 },
  QUINCENAL: { etiqueta: 'Quincenal', dias: 15 },
  MENSUAL: { etiqueta: 'Mensual', meses: 1 },
  BIMESTRAL: { etiqueta: 'Bimestral', meses: 2 },
  TRIMESTRAL: { etiqueta: 'Trimestral', meses: 3 },
  ANUAL: { etiqueta: 'Anual', meses: 12 },
};

const TOPE_PAGOS = 60;

// mysql2 entrega las columnas DATE como objetos Date; la pantalla espera
// el texto YYYY-MM-DD.
function fechaISO(valor) {
  if (!valor) return null;
  if (valor instanceof Date) {
    return `${valor.getFullYear()}-${String(valor.getMonth() + 1).padStart(2, '0')}-${String(valor.getDate()).padStart(2, '0')}`;
  }
  return String(valor).slice(0, 10);
}

// Se trabaja con UTC a propósito: con `new Date('2026-01-31')` el motor
// toma medianoche UTC, y si luego se leyera en hora local la fecha se
// recorrería un día hacia atrás en México.
function aISO(d) {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

// Sumar meses a un día 29, 30 o 31 se sale del mes corto: el 31 de enero
// más un mes daría 3 de marzo. Se recorta al último día del mes destino,
// que es como lo entiende cualquiera que cobra "el 31 de cada mes".
function sumarMeses(base, meses) {
  const dia = base.getUTCDate();
  const d = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + meses, 1));
  const ultimo = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(dia, ultimo));
  return d;
}

function generarFechas(fechaInicio, frecuencia, numPagos) {
  const base = new Date(`${fechaInicio}T00:00:00Z`);
  const regla = FRECUENCIAS[frecuencia];
  const fechas = [];

  for (let i = 0; i < numPagos; i++) {
    if (i === 0) { fechas.push(aISO(base)); continue; }
    // Siempre se cuenta desde la fecha de inicio y no desde la anterior:
    // acumular corrimientos haría que el pago 12 cayera en otro día.
    fechas.push(aISO(regla.meses ? sumarMeses(base, regla.meses * i) : new Date(base.getTime() + regla.dias * i * 86400000)));
  }
  return fechas;
}

// Borra y vuelve a escribir el calendario. Solo se llama mientras la
// solicitud sigue SOLICITADA: una vez autorizada, mover las fechas sería
// cambiar lo que alguien ya aprobó.
async function escribirCalendario(conexion, idPago, fechas, monto) {
  await conexion.query('DELETE FROM pagos_proveedores_fechas WHERE ID_PAGO = ?', [idPago]);
  if (!fechas.length) return;
  await conexion.query(
    'INSERT INTO pagos_proveedores_fechas (ID_PAGO, NUMERO, FECHA_PROGRAMADA, MONTO) VALUES ?',
    [fechas.map((f, i) => [idPago, i + 1, f, monto])]
  );
}

const SELECT_BASE = `
  SELECT p.*, pr.NOMBRE_EMPRESARIAL, pr.NOMBRE_PROVEEDOR, pr.RFC, pr.DIAS_CREDITO
    FROM pagos_proveedores p
    INNER JOIN proveedores pr ON pr.ID_PROVEEDOR = p.ID_PROVEEDOR`;

function borrarArchivo(ruta) {
  if (!ruta) return;
  const completa = path.join(UPLOADS_DIR, ruta.replace(/^uploads[\\/]/, ''));
  fs.unlink(completa, (err) => {
    if (err && err.code !== 'ENOENT') console.error('No se pudo borrar el archivo:', err.message);
  });
}

// ── CATÁLOGO DE PROVEEDORES ────────────────────────────────────────────
// Solo los que no están dados de baja (ESTATUS 3): un proveedor dado de
// baja no debería recibir pagos nuevos, pero los pagos viejos que ya lo
// traen se siguen viendo porque se consultan por el id.
router.get('/pagos-proveedores/catalogos', async (_req, res) => {
  try {
    const [proveedores] = await dbPromesa.query(
      `SELECT ID_PROVEEDOR, NOMBRE_EMPRESARIAL, NOMBRE_PROVEEDOR, RFC, DIAS_CREDITO
         FROM proveedores WHERE ESTATUS <> 3 ORDER BY NOMBRE_EMPRESARIAL`
    );
    res.json({ success: true, proveedores });
  } catch (err) {
    console.error('Error al consultar el catálogo de proveedores:', err);
    res.status(500).json({ success: false, message: 'Error al consultar los proveedores.' });
  }
});

// ── CUENTAS BANCARIAS DEL PROVEEDOR ────────────────────────────────────
// Quien paga necesita verlas; se leen del catálogo, aquí no se guardan.
router.get('/pagos-proveedores/cuentas/:idProveedor', async (req, res) => {
  try {
    const [filas] = await dbPromesa.query(
      `SELECT c.TIPO_CUENTA, b.BANCO_NAME, c.NUMERO_CUENTA, c.CLABE
         FROM proveedores_cuenta c
         LEFT JOIN c_bancos b ON b.ID_BANCO = c.ID_BANCO
        WHERE c.ID_PROVEEDOR = ?
        ORDER BY c.TIPO_CUENTA`,
      [req.params.idProveedor]
    );
    res.json({ success: true, data: filas });
  } catch (err) {
    console.error('Error al consultar las cuentas del proveedor:', err);
    res.status(500).json({ success: false, message: 'Error al consultar las cuentas.' });
  }
});

// ── LISTADO ────────────────────────────────────────────────────────────
router.get('/pagos-proveedores', async (req, res) => {
  const condiciones = [];
  const params = [];

  if (req.query.estatus) {
    condiciones.push('p.ESTATUS = ?');
    params.push(String(req.query.estatus).toUpperCase());
  }
  if (req.query.idProveedor) {
    condiciones.push('p.ID_PROVEEDOR = ?');
    params.push(req.query.idProveedor);
  }
  if (req.query.desde) {
    condiciones.push('DATE(p.FECHA_SOLICITUD) >= ?');
    params.push(req.query.desde);
  }
  if (req.query.hasta) {
    condiciones.push('DATE(p.FECHA_SOLICITUD) <= ?');
    params.push(req.query.hasta);
  }
  if (req.query.busqueda) {
    condiciones.push('(p.FOLIO LIKE ? OR p.DESCRIPCION LIKE ? OR p.NUMERO_OC LIKE ? OR pr.NOMBRE_EMPRESARIAL LIKE ?)');
    const like = `%${req.query.busqueda}%`;
    params.push(like, like, like, like);
  }

  const where = condiciones.length ? `WHERE ${condiciones.join(' AND ')}` : '';

  try {
    const [filas] = await dbPromesa.query(
      `${SELECT_BASE} ${where} ORDER BY p.FECHA_SOLICITUD DESC, p.ID_PAGO DESC`,
      params
    );

    // Los totales se sacan de lo filtrado para que cuadren con lo que se
    // está viendo en pantalla.
    // Se suma el TOTAL, que es lo que de verdad sale de la cuenta.
    const suma = (estatus) => filas
      .filter(f => f.ESTATUS === estatus)
      .reduce((acc, f) => acc + Number(f.TOTAL), 0);

    res.json({
      success: true,
      data: filas,
      totales: {
        solicitadas: { numero: filas.filter(f => f.ESTATUS === 'SOLICITADA').length, monto: suma('SOLICITADA') },
        autorizadas: { numero: filas.filter(f => f.ESTATUS === 'AUTORIZADA').length, monto: suma('AUTORIZADA') },
        pagadas: { numero: filas.filter(f => f.ESTATUS === 'PAGADA').length, monto: suma('PAGADA') },
      },
    });
  } catch (err) {
    console.error('Error al consultar los pagos a proveedores:', err);
    res.status(500).json({ success: false, message: 'Error al consultar los pagos.' });
  }
});

// Lo que comparten el alta y la edición.
function leerCaptura(body) {
  const subtotal = Number(body.subtotal);
  const tasa = body.tasaIva === undefined || body.tasaIva === '' ? 16 : Number(body.tasaIva);
  const descripcion = String(body.descripcion || '').trim();

  if (!(subtotal > 0)) return { error: 'El subtotal tiene que ser mayor a cero.' };
  if (!TASAS_IVA.includes(tasa)) return { error: 'La tasa de IVA no es válida.' };
  if (!descripcion) return { error: 'Captura la descripción del pago.' };

  const tipoPago = String(body.tipoPago || 'UNICO').toUpperCase();
  if (!['UNICO', 'RECURRENTE'].includes(tipoPago)) return { error: 'El tipo de pago no es válido.' };

  const fechaProgramada = String(body.fechaProgramada || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fechaProgramada)) {
    return { error: tipoPago === 'UNICO' ? 'Captura la fecha de pago.' : 'Captura la fecha del primer pago.' };
  }

  let frecuencia = null;
  let numPagos = 1;

  if (tipoPago === 'RECURRENTE') {
    frecuencia = String(body.frecuencia || '').toUpperCase();
    if (!FRECUENCIAS[frecuencia]) return { error: 'Elige cada cuándo se paga.' };

    numPagos = Number(body.numPagos);
    if (!Number.isInteger(numPagos) || numPagos < 2) {
      return { error: 'Un pago recurrente lleva cuando menos 2 pagos. Si es uno solo, elige pago único.' };
    }
    if (numPagos > TOPE_PAGOS) {
      return { error: `Son demasiados pagos (el tope es ${TOPE_PAGOS}). Si es un contrato abierto, levanta una solicitud por periodo.` };
    }
  }

  const importes = calcularImpuestos(Math.round(subtotal * 100) / 100, tasa);

  return {
    ...importes,
    descripcion: descripcion.slice(0, 255),
    numeroOc: String(body.numeroOc || '').trim().slice(0, 50) || null,
    tipoPago,
    fechaProgramada,
    frecuencia,
    numPagos,
    fechas: generarFechas(fechaProgramada, frecuencia || 'MENSUAL', numPagos),
  };
}

// ── ALTA DE LA SOLICITUD ───────────────────────────────────────────────
router.post('/pagos-proveedores', async (req, res) => {
  const idProveedor = req.body.idProveedor;
  if (!idProveedor) {
    return res.status(400).json({ success: false, message: 'Elige el proveedor.' });
  }

  const captura = leerCaptura(req.body);
  if (captura.error) return res.status(400).json({ success: false, message: captura.error });

  try {
    const [[proveedor]] = await dbPromesa.query(
      'SELECT ID_PROVEEDOR, ESTATUS FROM proveedores WHERE ID_PROVEEDOR = ?',
      [idProveedor]
    );
    if (!proveedor) {
      return res.status(400).json({ success: false, message: 'El proveedor no existe.' });
    }
    if (String(proveedor.ESTATUS) === '3') {
      return res.status(400).json({ success: false, message: 'Ese proveedor está dado de baja.' });
    }

    // El consecutivo va sobre los folios ya emitidos. El UNIQUE de FOLIO
    // atrapa cualquier empate por concurrencia.
    const [[{ ultimo }]] = await dbPromesa.query(
      'SELECT MAX(CAST(SUBSTRING(FOLIO, 4) AS UNSIGNED)) AS ultimo FROM pagos_proveedores'
    );
    const folio = `SP-${String((ultimo || 0) + 1).padStart(5, '0')}`;

    // La solicitud y su calendario entran juntos o no entra ninguno: una
    // solicitud recurrente sin fechas no se podria pagar nunca.
    const conexion = await dbPromesa.getConnection();
    try {
      await conexion.beginTransaction();

      const [resultado] = await conexion.query(
        `INSERT INTO pagos_proveedores
           (FOLIO, ID_PROVEEDOR, SUBTOTAL, TASA_IVA, IVA, TOTAL, DESCRIPCION, NUMERO_OC,
            TIPO_PAGO, FECHA_PROGRAMADA, FRECUENCIA, NUM_PAGOS, SOLICITADA_POR)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          folio,
          idProveedor,
          captura.subtotal,
          captura.tasa,
          captura.iva,
          captura.total,
          captura.descripcion,
          captura.numeroOc,
          captura.tipoPago,
          captura.fechaProgramada,
          captura.frecuencia,
          captura.numPagos,
          (req.body.usuario || 'Sistema').slice(0, 30),
        ]
      );

      await escribirCalendario(conexion, resultado.insertId, captura.fechas, captura.total);
      await conexion.commit();

      const compromiso = Math.round(captura.total * captura.numPagos * 100) / 100;
      res.json({
        success: true,
        message: captura.tipoPago === 'RECURRENTE'
          ? `Solicitud ${folio} registrada: ${captura.numPagos} pagos de ${captura.total.toFixed(2)} (${compromiso.toFixed(2)} en total). Falta anexar la orden de compra para poder autorizarla.`
          : `Solicitud ${folio} registrada. Falta anexar la orden de compra para poder autorizarla.`,
        id_pago: resultado.insertId,
        folio,
      });
    } catch (err) {
      await conexion.rollback();
      throw err;
    } finally {
      conexion.release();
    }
  } catch (err) {
    console.error('Error al registrar la solicitud de pago:', err);
    res.status(500).json({ success: false, message: 'Error al registrar la solicitud.' });
  }
});

// ── EDICIÓN (solo mientras nadie la ha autorizado) ─────────────────────
router.put('/pagos-proveedores/:id', async (req, res) => {
  const captura = leerCaptura(req.body);
  if (captura.error) return res.status(400).json({ success: false, message: captura.error });

  try {
    const [[pago]] = await dbPromesa.query(
      'SELECT ESTATUS FROM pagos_proveedores WHERE ID_PAGO = ?',
      [req.params.id]
    );
    if (!pago) return res.status(404).json({ success: false, message: 'Solicitud no encontrada.' });
    if (pago.ESTATUS !== 'SOLICITADA') {
      return res.status(400).json({
        success: false,
        message: `Esta solicitud ya está ${ETIQUETA[pago.ESTATUS]}: ya no se puede editar.`,
      });
    }

    // Editar vuelve a generar el calendario completo. Se puede porque
    // aqui la solicitud sigue SOLICITADA: nadie ha autorizado nada y no
    // hay ningun pago hecho contra esas fechas.
    const conexion = await dbPromesa.getConnection();
    try {
      await conexion.beginTransaction();
      await conexion.query(
        `UPDATE pagos_proveedores
            SET ID_PROVEEDOR = ?, SUBTOTAL = ?, TASA_IVA = ?, IVA = ?, TOTAL = ?,
                DESCRIPCION = ?, NUMERO_OC = ?, TIPO_PAGO = ?, FECHA_PROGRAMADA = ?,
                FRECUENCIA = ?, NUM_PAGOS = ?
          WHERE ID_PAGO = ?`,
        [
          req.body.idProveedor,
          captura.subtotal,
          captura.tasa,
          captura.iva,
          captura.total,
          captura.descripcion,
          captura.numeroOc,
          captura.tipoPago,
          captura.fechaProgramada,
          captura.frecuencia,
          captura.numPagos,
          req.params.id,
        ]
      );
      await escribirCalendario(conexion, req.params.id, captura.fechas, captura.total);
      await conexion.commit();
    } catch (err) {
      await conexion.rollback();
      throw err;
    } finally {
      conexion.release();
    }
    res.json({ success: true, message: 'Solicitud actualizada.' });
  } catch (err) {
    console.error('Error al actualizar la solicitud de pago:', err);
    res.status(500).json({ success: false, message: 'Error al actualizar la solicitud.' });
  }
});

// ── ANEXO: ORDEN DE COMPRA ─────────────────────────────────────────────
router.post('/pagos-proveedores/:id/orden-compra', subirOrdenCompra, async (req, res) => {
  if (!req.file) return res.status(400).json({ success: false, message: 'No se recibió el archivo.' });

  try {
    const [[pago]] = await dbPromesa.query(
      'SELECT ESTATUS, OC_FILE_PATH FROM pagos_proveedores WHERE ID_PAGO = ?',
      [req.params.id]
    );
    if (!pago) {
      borrarArchivo(`uploads/pagosproveedores/${req.file.filename}`);
      return res.status(404).json({ success: false, message: 'Solicitud no encontrada.' });
    }
    if (pago.ESTATUS !== 'SOLICITADA') {
      borrarArchivo(`uploads/pagosproveedores/${req.file.filename}`);
      return res.status(400).json({
        success: false,
        message: `Esta solicitud ya está ${ETIQUETA[pago.ESTATUS]}: la orden de compra ya no se cambia.`,
      });
    }

    // Reemplazar el anexo no debe dejar basura en el disco.
    if (pago.OC_FILE_PATH) borrarArchivo(pago.OC_FILE_PATH);

    await dbPromesa.query(
      'UPDATE pagos_proveedores SET OC_FILE_PATH = ?, OC_FILE_NAME = ? WHERE ID_PAGO = ?',
      [`uploads/pagosproveedores/${req.file.filename}`, req.file.originalname, req.params.id]
    );
    res.json({ success: true, message: 'Orden de compra anexada.' });
  } catch (err) {
    console.error('Error al anexar la orden de compra:', err);
    res.status(500).json({ success: false, message: 'Error al anexar la orden de compra.' });
  }
});

router.delete('/pagos-proveedores/:id/orden-compra', async (req, res) => {
  try {
    const [[pago]] = await dbPromesa.query(
      'SELECT ESTATUS, OC_FILE_PATH FROM pagos_proveedores WHERE ID_PAGO = ?',
      [req.params.id]
    );
    if (!pago) return res.status(404).json({ success: false, message: 'Solicitud no encontrada.' });
    if (pago.ESTATUS !== 'SOLICITADA') {
      return res.status(400).json({
        success: false,
        message: `Esta solicitud ya está ${ETIQUETA[pago.ESTATUS]}: la orden de compra ya no se quita.`,
      });
    }

    borrarArchivo(pago.OC_FILE_PATH);
    await dbPromesa.query(
      'UPDATE pagos_proveedores SET OC_FILE_PATH = NULL, OC_FILE_NAME = NULL WHERE ID_PAGO = ?',
      [req.params.id]
    );
    res.json({ success: true, message: 'Orden de compra quitada.' });
  } catch (err) {
    console.error('Error al quitar la orden de compra:', err);
    res.status(500).json({ success: false, message: 'Error al quitar la orden de compra.' });
  }
});

// ── AUTORIZAR / RECHAZAR / CANCELAR ────────────────────────────────────
router.put('/pagos-proveedores/:id/estatus', async (req, res) => {
  const nuevo = String(req.body.estatus || '').toUpperCase();

  if (!['AUTORIZADA', 'RECHAZADA', 'CANCELADA'].includes(nuevo)) {
    return res.status(400).json({ success: false, message: 'Estatus no válido.' });
  }

  const conexion = await dbPromesa.getConnection();
  try {
    await conexion.beginTransaction();

    const [[pago]] = await conexion.query(
      'SELECT FOLIO, ESTATUS, OC_FILE_PATH FROM pagos_proveedores WHERE ID_PAGO = ? FOR UPDATE',
      [req.params.id]
    );
    if (!pago) {
      await conexion.rollback();
      return res.status(404).json({ success: false, message: 'Solicitud no encontrada.' });
    }

    const permitidos = TRANSICIONES[pago.ESTATUS] || [];
    if (!permitidos.includes(nuevo)) {
      await conexion.rollback();
      return res.status(400).json({
        success: false,
        message: `Una solicitud ${ETIQUETA[pago.ESTATUS]} ya no puede pasar a ${ETIQUETA[nuevo]}.`,
      });
    }

    // Autorizar a ciegas es justo lo que este módulo viene a evitar.
    if (nuevo === 'AUTORIZADA' && !pago.OC_FILE_PATH) {
      await conexion.rollback();
      return res.status(400).json({
        success: false,
        message: 'No se puede autorizar sin la orden de compra anexa.',
      });
    }

    await conexion.query(
      `UPDATE pagos_proveedores
          SET ESTATUS = ?, AUTORIZADA_POR = ?, FECHA_AUTORIZACION = NOW(), COMENTARIO_AUTORIZACION = ?
        WHERE ID_PAGO = ?`,
      [
        nuevo,
        (req.body.usuario || 'Sistema').slice(0, 30),
        (req.body.comentario || '').trim().slice(0, 255) || null,
        req.params.id,
      ]
    );

    await conexion.commit();
    const mensajes = {
      AUTORIZADA: `Pago ${pago.FOLIO} autorizado. Ya se puede registrar el pago.`,
      RECHAZADA: `Pago ${pago.FOLIO} rechazado.`,
      CANCELADA: `Solicitud ${pago.FOLIO} cancelada.`,
    };
    res.json({ success: true, message: mensajes[nuevo] });
  } catch (err) {
    await conexion.rollback();
    console.error('Error al cambiar el estatus del pago:', err);
    res.status(500).json({ success: false, message: 'Error al cambiar el estatus.' });
  } finally {
    conexion.release();
  }
});

// ── REGISTRAR EL PAGO ──────────────────────────────────────────────────
// Va con multipart porque el comprobante viaja en la misma operación:
// marcar como pagado y adjuntar el comprobante son el mismo acto.
router.post('/pagos-proveedores/:id/pago', subirComprobante, async (req, res) => {
  const limpiar = () => { if (req.file) borrarArchivo(`uploads/pagosproveedores/${req.file.filename}`); };

  const fecha = String(req.body.fecha || '').trim();
  const referencia = String(req.body.referencia || '').trim();

  if (!fecha) { limpiar(); return res.status(400).json({ success: false, message: 'Captura la fecha del pago.' }); }
  if (!referencia) { limpiar(); return res.status(400).json({ success: false, message: 'Captura la referencia del pago.' }); }

  const conexion = await dbPromesa.getConnection();
  try {
    await conexion.beginTransaction();

    const [[pago]] = await conexion.query(
      'SELECT FOLIO, ESTATUS, TIPO_PAGO FROM pagos_proveedores WHERE ID_PAGO = ? FOR UPDATE',
      [req.params.id]
    );
    if (!pago) {
      await conexion.rollback(); limpiar();
      return res.status(404).json({ success: false, message: 'Solicitud no encontrada.' });
    }
    if (pago.ESTATUS !== 'AUTORIZADA') {
      await conexion.rollback(); limpiar();
      return res.status(400).json({
        success: false,
        message: pago.ESTATUS === 'SOLICITADA'
          ? 'Este pago todavía no está autorizado.'
          : `Esta solicitud está ${ETIQUETA[pago.ESTATUS]}: ya no se puede pagar.`,
      });
    }

    // Un recurrente se paga fecha por fecha desde Banco. Si se cerrara
    // desde aquí quedarían las doce exhibiciones dadas por pagadas con
    // un solo movimiento, y el banco no cuadraría con la realidad.
    if (pago.TIPO_PAGO === 'RECURRENTE') {
      await conexion.rollback(); limpiar();
      return res.status(400).json({
        success: false,
        message: 'Este pago es recurrente: cada exhibición se aplica desde Banco › Pagos por Aplicar, en su fecha.',
      });
    }

    await conexion.query(
      `UPDATE pagos_proveedores
          SET ESTATUS = 'PAGADA', PAGADA_POR = ?, FECHA_PAGO = ?, REFERENCIA_PAGO = ?,
              PAGO_FILE_PATH = COALESCE(?, PAGO_FILE_PATH),
              PAGO_FILE_NAME = COALESCE(?, PAGO_FILE_NAME)
        WHERE ID_PAGO = ?`,
      [
        (req.body.usuario || 'Sistema').slice(0, 30),
        fecha,
        referencia.slice(0, 100),
        req.file ? `uploads/pagosproveedores/${req.file.filename}` : null,
        req.file ? req.file.originalname : null,
        req.params.id,
      ]
    );

    await conexion.commit();
    res.json({ success: true, message: `Pago ${pago.FOLIO} registrado como pagado.` });
  } catch (err) {
    await conexion.rollback(); limpiar();
    console.error('Error al registrar el pago:', err);
    res.status(500).json({ success: false, message: 'Error al registrar el pago.' });
  } finally {
    conexion.release();
  }
});

// ── DETALLE ────────────────────────────────────────────────────────────
// Va al final: si se declarara antes, '/pagos-proveedores/catalogos' se
// leería como un id.
router.get('/pagos-proveedores/:id', async (req, res) => {
  try {
    const [[pago]] = await dbPromesa.query(`${SELECT_BASE} WHERE p.ID_PAGO = ?`, [req.params.id]);
    if (!pago) return res.status(404).json({ success: false, message: 'Solicitud no encontrada.' });

    // Si cada exhibición ya se pagó no se guarda: se deduce de que
    // exista su movimiento en el banco. Así no hay dos verdades.
    const [calendario] = await dbPromesa.query(
      `SELECT f.ID_FECHA, f.NUMERO, f.FECHA_PROGRAMADA, f.MONTO,
              m.ID_MOVIMIENTO, m.FECHA AS FECHA_PAGADA, m.REFERENCIA, m.CUENTA_DESTINO
         FROM pagos_proveedores_fechas f
         LEFT JOIN banco_movimientos m
                ON m.ID_ORIGEN = f.ID_FECHA AND m.ORIGEN = 'PAGO_RECURRENTE'
        WHERE f.ID_PAGO = ?
        ORDER BY f.NUMERO`,
      [req.params.id]
    );

    const compromiso = calendario.reduce((a, f) => a + Math.round(Number(f.MONTO) * 100), 0) / 100;

    res.json({
      success: true,
      data: pago,
      calendario: calendario.map(f => ({
        ...f,
        FECHA_PROGRAMADA: fechaISO(f.FECHA_PROGRAMADA),
        FECHA_PAGADA: fechaISO(f.FECHA_PAGADA),
        PAGADA: Boolean(f.ID_MOVIMIENTO),
      })),
      compromiso,
    });
  } catch (err) {
    console.error('Error al consultar la solicitud de pago:', err);
    res.status(500).json({ success: false, message: 'Error al consultar la solicitud.' });
  }
});

module.exports = router;
