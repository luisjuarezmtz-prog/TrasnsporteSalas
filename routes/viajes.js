// routes/viajes.js — Órdenes de compra / viajes
'use strict';

const express = require('express');
const router = express.Router();
const ExcelJS = require('exceljs');
const { db, dbPromesa } = require('../config/db');
const { transporter, REMITENTE_DEFAULT } = require('../config/mailer');

// --- RUTA 3: CONSULTAR VIAJES ---
router.get('/consultar-viajes', (req, res) => {
  const { estatus, fechaInicio, fechaFin, pagoInicio, pagoFin } = req.query;

  let query = `
        SELECT
            p.ID_PURCHASE_ORDER,
            p.PURCHASE_ORDER AS ORDEN_COMPRA,
            p.INVOICE_INTER AS FOLIO_FACTURA,
            p.ORDER_DATE AS FECHA_ORDEN,
            p.DELIVERY_DATE AS FECHA_ENTREGA,
            p.DELIVERY_TIME,
            p.PAYMENT_DATE AS FECHA_PAGO,
            COALESCE(c.CEDI_NAME, 'Sin CEDIS') AS CEDIS,
            COALESCE(tt.TYPE, 'No definido') AS TIPO_VIAJE,
            st.STATUS_NAME AS ESTATUS,
            COALESCE(p.TRAVEL_COST, 0) AS MONTO_VIAJE,
            COALESCE(p.COST_EXPENSES, 0) AS MONTO_GASTOS,
            p.NUM_TOTOPOS,
            p.NUM_TOSTADAS,
            p.TOTAL_TARIMAS,
            (SELECT emp.FIRST_NAME FROM purchases_orders_historys h
             INNER JOIN employees emp ON h.ID_EMPLOYEE = emp.ID_EMPLOYEE
             WHERE h.ID_PURCHASE_ORDER = p.ID_PURCHASE_ORDER
             ORDER BY h.ID_PURCHASE_ORDER_HISTORY DESC LIMIT 1) AS EMPLEADO,
             p.FISICO
        FROM purchases_orders p
        LEFT JOIN c_cedis c ON p.ID_CEDI = c.ID_CEDI
        LEFT JOIN c_type_of_trip tt ON c.ID_TYPE_TRIP = tt.ID_TYPE_TRIP
        LEFT JOIN status_orders st ON p.ID_STATUS_ORDER = st.ID_STATUS_ORDER
        WHERE 1=1`;

  const queryParams = [];
  if (estatus && estatus.toUpperCase() !== 'TODOS') {
    query += ` AND st.STATUS_NAME = ?`;
    queryParams.push(estatus);
  }
  if (fechaInicio && fechaFin) {
    query += ` AND p.DELIVERY_DATE BETWEEN ? AND ?`;
    queryParams.push(fechaInicio, fechaFin);
  }
  if (pagoInicio && pagoFin) {
    query += ` AND p.PAYMENT_DATE BETWEEN ? AND ?`;
    queryParams.push(pagoInicio, pagoFin);
  }

  query += ` ORDER BY p.ID_PURCHASE_ORDER DESC`;

  db.query(query, queryParams, (err, results) => {
    if (err) return res.status(500).json({ message: 'Error en la base de datos', error: err.message });
    res.json(results);
  });
});

router.put('/actualizar-viaje-Check/:id', (req, res) => {
  const { id } = req.params;
  let { fisico, usuario_logeado } = req.body;

  const queryUpdate = `
        UPDATE purchases_orders
        SET FISICO = ?
        WHERE ID_PURCHASE_ORDER = ?`;

  db.query(queryUpdate, [fisico, id], (err, result) => {
    if (err) {
      console.error('Error SQL:', err); // Se imprime en consola para depurar
      return res.status(500).json({ message: 'Error al actualizar registro' });
    }

    return res.status(200).json({
      success: true,
      message: 'Estado físico actualizado correctamente'
    });
  });
});

// --- RUTA 4: ACTUALIZAR VIAJE ---
router.put('/actualizar-viaje/:id', (req, res) => {
  const { id } = req.params;
  let {
    purchase_order, invoice_inter, order_date, delivery_date,
    delivery_time, payment_date, num_totopos, num_tostadas,
    estatus, empleado, usuario_logeado
  } = req.body;
  empleado = empleado?.trim().split(/\s+/)[0] || '';

  const cleanDate = (d) => (d && d !== '' && d !== 'null') ? new Date(d).toISOString().split('T')[0] : null;

  // ANTES esta subconsulta iba sola: si el estatus recibido no coincidía
  // EXACTO con un STATUS_NAME del catálogo, devolvía NULL y el UPDATE
  // dejaba el viaje SIN estatus, en silencio y respondiendo "actualizado
  // con éxito". Un viaje así desaparece de Consultar Viajes en cuanto se
  // filtra por cualquier estatus, porque en SQL NULL no es igual a nada
  // (le pasó a la orden de compra 247742).
  //
  // Con el COALESCE, un estatus que no exista en el catálogo ya no borra
  // el que el viaje tenía: se queda con el anterior. El renglón de abajo
  // avisa en el log cuando eso ocurre, para que no pase desapercibido.
  const queryUpdate = `
        UPDATE purchases_orders
        SET PURCHASE_ORDER = ?, INVOICE_INTER = ?, ORDER_DATE = ?,
            DELIVERY_DATE = ?, DELIVERY_TIME = ?, PAYMENT_DATE = ?,
            NUM_TOTOPOS = ?, NUM_TOSTADAS = ?, TOTAL_TARIMAS = ?,
            ID_STATUS_ORDER = COALESCE(
                (SELECT ID_STATUS_ORDER FROM status_orders WHERE TRIM(STATUS_NAME) = ? LIMIT 1),
                ID_STATUS_ORDER)
        WHERE ID_PURCHASE_ORDER = ?`;

  const totopos = parseInt(num_totopos) || 0;
  const tostadas = parseInt(num_tostadas) || 0;
  const estatusLimpio = (estatus || '').trim();

  // El catálogo tiene 5 renglones, así que esta consulta es barata y es
  // lo único que da visibilidad: sin ella, un estatus mal escrito se
  // ignora sin dejar rastro en ningún lado.
  db.query('SELECT ID_STATUS_ORDER FROM status_orders WHERE TRIM(STATUS_NAME) = ? LIMIT 1',
    [estatusLimpio], (errEstatus, filasEstatus) => {
      if (!errEstatus && filasEstatus.length === 0) {
        console.warn(
          `Viaje ${id}: el estatus "${estatusLimpio}" no existe en el catálogo; ` +
          'se conserva el estatus anterior.'
        );
      }
    });

  db.query(queryUpdate, [
    purchase_order, invoice_inter, cleanDate(order_date), cleanDate(delivery_date),
    delivery_time || null, cleanDate(payment_date), totopos, tostadas,
    (totopos + tostadas), estatusLimpio, id
  ], (err) => {
    if (err) {
      console.error(`Error al actualizar el viaje ${id}:`, err.code, err.sqlMessage || err.message);
      return res.status(500).json({ message: 'Error al actualizar registro' });
    }

    const finalizarYResponder = () => {
      const queryHist = `
                INSERT INTO purchases_orders_historys (ID_PURCHASE_ORDER, ID_EMPLOYEE, STATUS_ORDER, USERNAME, CREATION_DATE)
                VALUES (?, (SELECT ID_EMPLOYEE FROM employees WHERE TRIM(FIRST_NAME) = ? LIMIT 1),
                    (SELECT ID_STATUS_ORDER FROM status_orders WHERE TRIM(STATUS_NAME) = ? LIMIT 1), ?, NOW())`;

      // Si el historial falla no se tumba la actualizacion, que ya quedo
      // guardada; pero el error si se registra en vez de desaparecer.
      db.query(queryHist, [id, empleado.trim(), estatusLimpio, usuario_logeado || 'Sistema'], (errHist) => {
        if (errHist) {
          console.error(`Error al guardar el historial del viaje ${id}:`, errHist.code, errHist.sqlMessage || errHist.message);
        }
        res.status(200).json({ message: 'Actualizado con éxito' });
      });
    };

    const esAsignado = estatus.trim().toLowerCase() === 'asignado';
    const tieneEmpleado = empleado && empleado.trim() !== '' && empleado.trim().toLowerCase() !== 'null';

    if (esAsignado && tieneEmpleado) {
      const queryAgenda = `
                INSERT INTO agenda_eventos (ID_PURCHASE_ORDER, ORDEN_COMPRA, FECHA_ENTREGA, HORA_ENTREGA, CEDIS, EMPLEADO, ESTATUS)
                SELECT p.ID_PURCHASE_ORDER, p.PURCHASE_ORDER, p.DELIVERY_DATE, p.DELIVERY_TIME, c.CEDI_NAME, ?, ?
                FROM purchases_orders p
                LEFT JOIN c_cedis c ON p.ID_CEDI = c.ID_CEDI
                WHERE p.ID_PURCHASE_ORDER = ?
                ON DUPLICATE KEY UPDATE
                    ORDEN_COMPRA = VALUES(ORDEN_COMPRA), FECHA_ENTREGA = VALUES(FECHA_ENTREGA),
                    HORA_ENTREGA = VALUES(HORA_ENTREGA), CEDIS = VALUES(CEDIS), EMPLEADO = VALUES(EMPLEADO), ESTATUS = VALUES(ESTATUS)`;

      db.query(queryAgenda, [empleado.trim(), estatusLimpio, id], (errAg) => {
        if (errAg) {
          console.error(`Error al actualizar la agenda del viaje ${id}:`, errAg.code, errAg.sqlMessage || errAg.message);
        }
        const queryDataCorreo = `
                    SELECT COALESCE(c.CEDI_NAME, 'No especificado') AS NOMBRE_CEDIS, e.mail, e.first_name as nombre,date_format(p.delivery_date,'%Y-%m-%d') as fecha_entrega, p.delivery_time as hora_entrega
                    FROM purchases_orders p
                    LEFT JOIN c_cedis c ON p.ID_CEDI = c.ID_CEDI
                    LEFT JOIN employees e ON TRIM(e.FIRST_NAME) = ?
                    WHERE p.ID_PURCHASE_ORDER = ? LIMIT 1`;

        db.query(queryDataCorreo, [empleado.trim(), id], (errData, results) => {
          if (!errData && results.length > 0 && results[0].mail) {
            const info = results[0];
            const mailOptions = {
              from: REMITENTE_DEFAULT,
              to: info.mail,
              subject: `Nuevo viaje asignado: ${purchase_order}`,
              html: `<h2>🚚 Nuevo Viaje Asignado</h2><p>Hola ${info.nombre}, se te ha asignado la orden: <b>${purchase_order}</b></p><p>CEDIS: ${info.NOMBRE_CEDIS}</p><p><b>Entrega: ${info.fecha_entrega}</b> a las: ${info.hora_entrega}</p>`
            };
            transporter.sendMail(mailOptions);
          }
          finalizarYResponder();
        });
      });
    } else {
      finalizarYResponder();
    }
  });
});

// --- RUTA 5: OBTENER DATOS DE LA AGENDA ---
router.get('/agenda', (req, res) => {
  db.query(`SELECT * FROM agenda_eventos`, (err, results) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(results);
  });
});

// --- RUTA 7: REGISTRAR NUEVO VIAJE ---
router.post('/registrar-viaje', (req, res) => {
  const {
    purchase_order, order_date, delivery_date, payment_date,
    delivery_time, num_totopos, num_tostada, id_cedi, username
  } = req.body;

  const totalTarimas = (parseInt(num_totopos) || 0) + (parseInt(num_tostada) || 0);
  const claveValor = 20626;

  const queryInsertPrincipal = `
        INSERT INTO purchases_orders
        (PURCHASE_ORDER, ORDER_DATE, DELIVERY_DATE, PAYMENT_DATE, DELIVERY_TIME,
         NUM_TOTOPOS, NUM_TOSTADAS, TOTAL_TARIMAS, ID_CEDI, ID_STATUS_ORDER,
         USERNAME, CLAVE, TRAVEL_COST, COST_EXPENSES, CREATION_DATE)
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, TRAVEL_COST, COST_EXPENSES, NOW()
        FROM c_cedis
        WHERE ID_CEDI = ?`;

  db.query(queryInsertPrincipal, [
    purchase_order, order_date, delivery_date, payment_date, delivery_time,
    num_totopos, num_tostada, totalTarimas, id_cedi, username, claveValor, id_cedi
  ], (err, result) => {
    if (err) return res.status(500).json({ message: 'Error al registrar viaje' });
    const nuevoIdViaje = result.insertId;
    const queryHistorial = `
            INSERT INTO purchases_orders_historys (ID_PURCHASE_ORDER, ID_EMPLOYEE, STATUS_ORDER, USERNAME, CREATION_DATE)
            VALUES (?, NULL, 1, ?, NOW())`;
    db.query(queryHistorial, [nuevoIdViaje, username], () => {
      res.status(200).json({ message: 'Viaje registrado con éxito', id: nuevoIdViaje });
    });
  });
});

async function exportarViajes(query, params, res, nombreHoja = 'Viajes') {
  db.query(query, params, async (err, rows) => {
    if (err) return res.status(500).send('Error al obtener datos');
    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet(nombreHoja);
    worksheet.addRow(['ID', 'Orden', 'Factura', 'F. Orden', 'F. Entrega', 'CEDIS', 'Estatus', 'Monto', 'Gasto', 'Empleado']);
    rows.forEach(row => worksheet.addRow(Object.values(row)));
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename=Reporte.xlsx');
    await workbook.xlsx.write(res);
    res.end();
  });
}

const SQL_EXPORTAR_VIAJES = `SELECT p.ID_PURCHASE_ORDER AS 'ID', p.PURCHASE_ORDER AS 'Orden', p.INVOICE_INTER AS 'Factura',
                    p.ORDER_DATE AS 'F_Orden', p.DELIVERY_DATE AS 'F_Entrega', c.CEDI_NAME AS 'CEDIS',
                    s.STATUS_NAME AS 'Estatus' , p.TRAVEL_COST AS 'Monto', p.COST_EXPENSES AS 'Gasto',
                    (SELECT emp.FIRST_NAME FROM purchases_orders_historys h
             INNER JOIN employees emp ON h.ID_EMPLOYEE = emp.ID_EMPLOYEE
             WHERE h.ID_PURCHASE_ORDER = p.ID_PURCHASE_ORDER
             ORDER BY h.ID_PURCHASE_ORDER_HISTORY DESC LIMIT 1) AS EMPLEADO
                    FROM purchases_orders p
                    LEFT JOIN c_cedis c ON p.ID_CEDI = c.ID_CEDI
                    LEFT JOIN status_orders s ON p.ID_STATUS_ORDER = s.ID_STATUS_ORDER WHERE 1=1`;

// --- RUTA 8: EXPORTAR A EXCEL (por fecha de entrega) ---
router.get('/exportar-excel', async (req, res) => {
  try {
    const { fechaInicio, fechaFin } = req.query;
    const query = `${SQL_EXPORTAR_VIAJES} AND p.DELIVERY_DATE BETWEEN ? AND ?`;
    await exportarViajes(query, [fechaInicio, fechaFin], res);
  } catch (e) { res.status(500).send('Error'); }
});

// --- RUTA 24: EXPORTAR A EXCEL (por fecha de pago) ---
router.get('/exportar-excel-pago', async (req, res) => {
  try {
    const { fechaInicio, fechaFin } = req.query;
    const query = `${SQL_EXPORTAR_VIAJES} AND p.PAYMENT_DATE BETWEEN ? AND ?`;
    await exportarViajes(query, [fechaInicio, fechaFin], res);
  } catch (e) { res.status(500).send('Error'); }
});

// --- RUTA 23: VALIDA ORDEN DE COMPRA ---
router.get('/valida-orden-compra', (req, res) => {
  const id_compra = req.query.id_compra;
  const query = 'select PURCHASE_ORDER from purchases_orders where PURCHASE_ORDER = ?';
  db.query(query, [id_compra], (err, results) => {
    if (err) return res.status(500).json({ error: err.message });
    if (results.length === 0) {
      res.json({ existe: false });
    } else {
      res.json({ existe: true });
    }
  });
});

// --- RUTA 18: DASHBOARD — resumen agregado de viajes para "Resumen General" ---
// Ingresos/gastos excluyen viajes CANCELADO, mismo criterio que ya usa
// consultarviajes.html al sumar sus totales en el cliente.
router.get('/dashboard-resumen', async (req, res) => {
  const { fechaInicio, fechaFin } = req.query;
  if (!fechaInicio || !fechaFin) {
    return res.status(400).json({ success: false, message: 'Faltan fechaInicio/fechaFin.' });
  }
  const rango = [fechaInicio, fechaFin];

  try {
    const [
      [totalesRows],
      [porEstatus],
      [porTipo],
      [porDia],
      [porCedi],
      [porEmpleado],
      [nominaRows],
      [nominaPorDia],
      [movimientosRows],
      [movimientosPorDia],
      [proveedoresRows],
      [proveedoresPorDia]
    ] = await Promise.all([
      dbPromesa.query(
        `SELECT
            COUNT(*) AS viajes,
            COALESCE(SUM(CASE WHEN COALESCE(st.STATUS_NAME,'') != 'CANCELADO' THEN p.TRAVEL_COST ELSE 0 END), 0) AS ingresos,
            COALESCE(SUM(CASE WHEN COALESCE(st.STATUS_NAME,'') != 'CANCELADO' THEN p.COST_EXPENSES ELSE 0 END), 0) AS gastos
         FROM purchases_orders p
         LEFT JOIN status_orders st ON p.ID_STATUS_ORDER = st.ID_STATUS_ORDER
         WHERE p.DELIVERY_DATE BETWEEN ? AND ?`,
        rango
      ),
      dbPromesa.query(
        `SELECT st.STATUS_NAME AS estatus, COUNT(p.ID_PURCHASE_ORDER) AS total
         FROM purchases_orders p
         LEFT JOIN status_orders st ON p.ID_STATUS_ORDER = st.ID_STATUS_ORDER
         WHERE p.DELIVERY_DATE BETWEEN ? AND ?
         GROUP BY st.ID_STATUS_ORDER, st.STATUS_NAME
         ORDER BY st.ID_STATUS_ORDER ASC`,
        rango
      ),
      dbPromesa.query(
        `SELECT COALESCE(tt.TYPE, 'No definido') AS tipo, COUNT(p.ID_PURCHASE_ORDER) AS total
         FROM purchases_orders p
         LEFT JOIN c_cedis c ON p.ID_CEDI = c.ID_CEDI
         LEFT JOIN c_type_of_trip tt ON c.ID_TYPE_TRIP = tt.ID_TYPE_TRIP
         WHERE p.DELIVERY_DATE BETWEEN ? AND ?
         GROUP BY tt.ID_TYPE_TRIP, tt.TYPE`,
        rango
      ),
      dbPromesa.query(
        `SELECT DATE_FORMAT(p.DELIVERY_DATE, '%Y-%m-%d') AS fecha,
            COALESCE(SUM(CASE WHEN COALESCE(st.STATUS_NAME,'') != 'CANCELADO' THEN p.TRAVEL_COST ELSE 0 END), 0) AS ingresos,
            COALESCE(SUM(CASE WHEN COALESCE(st.STATUS_NAME,'') != 'CANCELADO' THEN p.COST_EXPENSES ELSE 0 END), 0) AS gastos
         FROM purchases_orders p
         LEFT JOIN status_orders st ON p.ID_STATUS_ORDER = st.ID_STATUS_ORDER
         WHERE p.DELIVERY_DATE BETWEEN ? AND ?
         GROUP BY p.DELIVERY_DATE
         ORDER BY p.DELIVERY_DATE ASC`,
        rango
      ),
      dbPromesa.query(
        `SELECT COALESCE(c.CEDI_NAME, 'Sin CEDIS') AS cedi, COUNT(p.ID_PURCHASE_ORDER) AS total
         FROM purchases_orders p
         LEFT JOIN c_cedis c ON p.ID_CEDI = c.ID_CEDI
         WHERE p.DELIVERY_DATE BETWEEN ? AND ?
         GROUP BY c.ID_CEDI, c.CEDI_NAME
         ORDER BY total DESC
         LIMIT 5`,
        rango
      ),
      // Empleado asignado = el más reciente en purchases_orders_historys
      // para esa orden (mismo criterio que la subconsulta EMPLEADO de
      // GET /consultar-viajes). Los viajes sin empleado asignado todavía
      // (ID_EMPLOYEE NULL, p.ej. recién capturados) quedan fuera por el
      // INNER JOIN, ya que no hay a quién atribuírselos.
      dbPromesa.query(
        `SELECT emp.FIRST_NAME AS empleado, COUNT(*) AS total
         FROM purchases_orders p
         INNER JOIN purchases_orders_historys h ON h.ID_PURCHASE_ORDER = p.ID_PURCHASE_ORDER
           AND h.ID_PURCHASE_ORDER_HISTORY = (
             SELECT MAX(h2.ID_PURCHASE_ORDER_HISTORY) FROM purchases_orders_historys h2
             WHERE h2.ID_PURCHASE_ORDER = p.ID_PURCHASE_ORDER
           )
         INNER JOIN employees emp ON h.ID_EMPLOYEE = emp.ID_EMPLOYEE
         WHERE p.DELIVERY_DATE BETWEEN ? AND ?
         GROUP BY emp.ID_EMPLOYEE, emp.FIRST_NAME
         ORDER BY total DESC
         LIMIT 5`,
        rango
      ),
      // NÓMINA: se cuenta NET_SALARY, que es lo que realmente se dispersa
      // (los descuentos de caja, intereses y ventas se quedan en la
      // empresa, no son salida de dinero). Se toma por PAYMENT_DATE, y se
      // incluyen TODOS los folios del periodo sin importar en qué punto
      // del flujo de autorización estén: la nómina ya está comprometida
      // como gasto aunque todavía no se autorice.
      dbPromesa.query(
        `SELECT COALESCE(SUM(NET_SALARY), 0) AS nomina
         FROM payroll
         WHERE PAYMENT_DATE BETWEEN ? AND ?`,
        rango
      ),
      dbPromesa.query(
        `SELECT DATE_FORMAT(PAYMENT_DATE, '%Y-%m-%d') AS fecha,
            COALESCE(SUM(NET_SALARY), 0) AS nomina
         FROM payroll
         WHERE PAYMENT_DATE BETWEEN ? AND ?
         GROUP BY PAYMENT_DATE
         ORDER BY PAYMENT_DATE ASC`,
        rango
      ),
      // MOVIMIENTOS DE VIAJE: lo que se le paga al operador por cada
      // IDA/VUELTA. Es costo -- routes/cxc.js ya lo trata como tal y lo
      // nombra COSTO -- así que resta para la utilidad real. Se filtra
      // por MOVEMENT_DATE, igual que el panel de Movimientos.
      dbPromesa.query(
        `SELECT COALESCE(SUM(AMOUNT), 0) AS movimientos
         FROM travels_movements
         WHERE MOVEMENT_DATE BETWEEN ? AND ?`,
        rango
      ),
      dbPromesa.query(
        `SELECT DATE_FORMAT(MOVEMENT_DATE, '%Y-%m-%d') AS fecha,
            COALESCE(SUM(AMOUNT), 0) AS movimientos
         FROM travels_movements
         WHERE MOVEMENT_DATE BETWEEN ? AND ?
         GROUP BY MOVEMENT_DATE
         ORDER BY MOVEMENT_DATE ASC`,
        rango
      ),
      // CUENTAS POR PAGAR YA PAGADAS. Hay dos caminos de pago y los dos
      // cuentan, porque si solo se tomara el primero las igualas y
      // arrendamientos -- que son justo el gasto fijo del mes --
      // quedarian invisibles en la utilidad:
      //   1. Pago UNICO: la solicitud misma pasa a PAGADA y guarda su
      //      FECHA_PAGO.
      //   2. Pago RECURRENTE: la solicitud se queda AUTORIZADA para
      //      siempre y cada exhibicion se aplica desde Banco. Que una
      //      exhibicion este pagada no se guarda en su renglon: se
      //      deduce de que exista su movimiento de banco, igual que lo
      //      hace el detalle en routes/pagosProveedores.js. La fecha
      //      que cuenta es la del movimiento, no la programada.
      //
      // Se suma SUBTOTAL, no TOTAL: el ingreso de este mismo resumen es
      // TRAVEL_COST, que es el subtotal de la factura (routes/cxc.js le
      // suma el IVA encima para facturar). Restar el total con IVA
      // contra un ingreso sin IVA inflaria el gasto un 16% y la
      // utilidad saldria mas baja de lo que es.
      //
      // Cada exhibicion de un recurrente cobra el documento completo, no
      // una parte, asi que su monto sin IVA es el SUBTOTAL del padre tal
      // cual, sin tener que despejar el impuesto.
      dbPromesa.query(
        `SELECT COALESCE(SUM(monto), 0) AS proveedores,
                COALESCE(SUM(impuesto), 0) AS proveedoresIva
           FROM (
             SELECT p.SUBTOTAL AS monto, p.IVA AS impuesto
               FROM pagos_proveedores p
              WHERE p.ESTATUS = 'PAGADA'
                AND p.FECHA_PAGO BETWEEN ? AND ?
             UNION ALL
             SELECT p.SUBTOTAL AS monto, p.IVA AS impuesto
               FROM pagos_proveedores_fechas f
               INNER JOIN pagos_proveedores p ON p.ID_PAGO = f.ID_PAGO
               INNER JOIN banco_movimientos m
                       ON m.ID_ORIGEN = f.ID_FECHA AND m.ORIGEN = 'PAGO_RECURRENTE'
              WHERE m.FECHA BETWEEN ? AND ?
           ) t`,
        [...rango, ...rango]
      ),
      dbPromesa.query(
        `SELECT fecha, COALESCE(SUM(monto), 0) AS proveedores
           FROM (
             SELECT DATE_FORMAT(p.FECHA_PAGO, '%Y-%m-%d') AS fecha, p.SUBTOTAL AS monto
               FROM pagos_proveedores p
              WHERE p.ESTATUS = 'PAGADA'
                AND p.FECHA_PAGO BETWEEN ? AND ?
             UNION ALL
             SELECT DATE_FORMAT(m.FECHA, '%Y-%m-%d') AS fecha, p.SUBTOTAL AS monto
               FROM pagos_proveedores_fechas f
               INNER JOIN pagos_proveedores p ON p.ID_PAGO = f.ID_PAGO
               INNER JOIN banco_movimientos m
                       ON m.ID_ORIGEN = f.ID_FECHA AND m.ORIGEN = 'PAGO_RECURRENTE'
              WHERE m.FECHA BETWEEN ? AND ?
           ) t
          GROUP BY fecha
          ORDER BY fecha ASC`,
        [...rango, ...rango]
      )
    ]);

    // Las dos series vienen de tablas y fechas distintas (DELIVERY_DATE
    // de los viajes, PAYMENT_DATE de la nómina), así que se cruzan por
    // día: cualquier fecha que exista en una u otra aparece en la
    // gráfica, con 0 en la serie que no tuvo movimiento ese día.
    const diaVacio = (fecha) => ({ fecha, ingresos: 0, gastos: 0, nomina: 0, movimientos: 0, proveedores: 0 });

    const dias = new Map();
    for (const fila of porDia) {
      dias.set(fila.fecha, {
        ...diaVacio(fila.fecha),
        ingresos: parseFloat(fila.ingresos) || 0,
        gastos: parseFloat(fila.gastos) || 0
      });
    }
    for (const fila of nominaPorDia) {
      const dia = dias.get(fila.fecha) || diaVacio(fila.fecha);
      dia.nomina = parseFloat(fila.nomina) || 0;
      dias.set(fila.fecha, dia);
    }
    for (const fila of movimientosPorDia) {
      const dia = dias.get(fila.fecha) || diaVacio(fila.fecha);
      dia.movimientos = parseFloat(fila.movimientos) || 0;
      dias.set(fila.fecha, dia);
    }
    for (const fila of proveedoresPorDia) {
      const dia = dias.get(fila.fecha) || diaVacio(fila.fecha);
      dia.proveedores = parseFloat(fila.proveedores) || 0;
      dias.set(fila.fecha, dia);
    }
    const porDiaConNomina = [...dias.values()].sort((a, b) => a.fecha.localeCompare(b.fecha));

    const totales = totalesRows[0] || { viajes: 0, ingresos: 0, gastos: 0 };
    const gastosViajes = parseFloat(totales.gastos) || 0;
    const nomina = parseFloat((nominaRows[0] || {}).nomina) || 0;
    const movimientos = parseFloat((movimientosRows[0] || {}).movimientos) || 0;
    const proveedores = parseFloat((proveedoresRows[0] || {}).proveedores) || 0;
    const proveedoresIva = parseFloat((proveedoresRows[0] || {}).proveedoresIva) || 0;

    res.json({
      success: true,
      totales: {
        viajes: totales.viajes || 0,
        ingresos: parseFloat(totales.ingresos) || 0,
        gastos: gastosViajes,
        nomina,
        movimientos,
        proveedores,
        // Se regresa aparte para poder decirlo en la pantalla: no entra
        // en la utilidad, pero sí salió del banco, y la diferencia entre
        // el gasto y lo que se pagó tiene que poder explicarse.
        proveedoresIva,
        // Gasto real del periodo: lo que costaron los viajes, más la
        // nómina, más lo que se le pagó a los operadores por los
        // movimientos de viaje, más las cuentas por pagar que ya se
        // pagaron (sin IVA, para compararse contra un ingreso sin IVA).
        gastosTotales: gastosViajes + nomina + movimientos + proveedores
      },
      porEstatus,
      porTipo,
      porDia: porDiaConNomina,
      porCedi,
      porEmpleado
    });
  } catch (err) {
    console.error('Error al generar resumen de viajes:', err);
    res.status(500).json({ success: false, message: 'Error al generar el resumen.' });
  }
});

module.exports = router;
