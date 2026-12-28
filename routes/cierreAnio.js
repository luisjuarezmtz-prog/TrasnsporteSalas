// routes/cierreAnio.js — Cierre de año: la caja de ahorro paga los
// préstamos y el año nuevo arranca limpio.
//
// "Limpio" quiere decir vacío, en empleados y en externos por igual: el
// cierre no inscribe a nadie en la caja del año entrante. Lo único que
// nace es el renglón que necesita un sobrante conservado para no
// perderse, y nace en cero. Ver el comentario junto a `naceCaja`.
//
// Dos reglas que no se rompen en este archivo:
//
// 1. EL CIERRE RECALCULA TODO DEL LADO DEL SERVIDOR. La pantalla manda
//    únicamente las DECISIONES (qué hacer con el faltante y con el
//    sobrante de cada persona), nunca los montos. Si mandara los montos,
//    una pantalla abierta desde ayer cerraría el año con saldos de ayer
//    y nadie se enteraría hasta la siguiente auditoría.
//
// 2. LOS TRIGGERS YA HACEN SU PARTE Y NO SE LES DUPLICA. Al insertar un
//    préstamo, after_reg_prestamos_insert siembra el abono en cero; al
//    insertar un abono con MONTO_RESTANTE = 0,
//    actualiza_estatus_prestamo_insert cierra el préstamo solo. Aquí
//    solo se cierra a mano el préstamo que se arrastra, que es el único
//    caso que el trigger no cubre (queda saldo pero el préstamo muere).
'use strict';

const express = require('express');
const router = express.Router();
const { dbPromesa } = require('../config/db');
const { conInteresAlDia } = require('../utils/interesExterno');

const AMBITOS = ['EMPLEADOS', 'EXTERNOS'];
const ARRASTRAR = 'ARRASTRAR';
const DEJAR = 'DEJAR';
// Cerrar el prestamo aunque quede debiendo: la empresa deja de cobrar
// ese saldo. Es la unica decision del cierre que regala dinero, por eso
// lleva su propio total y la pantalla lo dice con todas sus letras.
const CERRAR = 'CERRAR';
const ENTREGAR = 'ENTREGAR';
const NUEVA_CAJA = 'NUEVA_CAJA';

// Pesos enteros, como el resto de préstamos y caja de ahorro.
const pesos = (v) => Math.round(parseFloat(v) || 0);

function validarAnio(valor) {
  const anio = parseInt(valor, 10);
  if (!Number.isInteger(anio) || anio < 2000 || anio > 2100) return null;
  return anio;
}

// =====================================================================
// Fotografía del año: qué tiene cada quien en la caja y qué debe
// =====================================================================

async function fotoEmpleados(conexion, anio) {
  const q = conexion || dbPromesa;

  // OJO CON `caja_ahorro.monto`: NO es el dinero guardado, es el
  // DESCUENTO que se le aplica a la persona en cada nómina. Así lo lee
  // routes/nomina.js (`ch.monto AS CASHIER_DISCOUNT`) y así lo nombra el
  // reporte ("Monto Asignado"). Sumarlo daba una caja ridículamente
  // pequeña: en producción vio $30,900 donde la gente llevaba $786,765,
  // y por eso condonó $160,531 que sí estaban cubiertos.
  //
  // Lo ahorrado de verdad son los descuentos que ya se le hicieron a la
  // persona en las nóminas del año, más lo que haya entrado a la caja
  // sin pasar por nómina (hoy: el sobrante que arrastró el cierre
  // anterior). Es la misma cuenta que hace fotoExternos, que siempre
  // estuvo bien porque allá el saldo vivía en su tabla de abonos.
  //
  // Solo cuenta la nómina AUTORIZADA: un borrador que nadie aprobó no
  // le quitó dinero a nadie, y darlo por ahorrado le pagaría préstamos
  // con dinero que nunca salió.
  //
  // Las dos sumas van como subconsultas y no como JOIN a propósito: una
  // persona puede tener más de un renglón de caja en el mismo año, y un
  // JOIN multiplicaría los descuentos de nómina por esos renglones.
  const [cajas] = await q.query(
    `SELECT ca.ID_EMPLOYEE AS ID_PERSONA,
            COALESCE((SELECT ROUND(SUM(p.CASHIER_DISCOUNT))
                        FROM payroll p
                       WHERE p.ID_EMPLOYEE = ca.ID_EMPLOYEE
                         AND YEAR(p.PERIOD_END) = ?
                         AND p.STATUS_PAYROLL = 1), 0)
          + COALESCE((SELECT SUM(ab.MONTO_ABONO)
                        FROM caja_ahorro_abonos ab
                       WHERE ab.ID_CAJA_AHORRO IN (
                               SELECT c2.id_caja_ahorro FROM caja_ahorro c2
                                WHERE c2.ID_EMPLOYEE = ca.ID_EMPLOYEE AND c2.ano = ca.ano)), 0)
            AS CAJA,
            SUM(ca.monto) AS COMPROMISO
       FROM caja_ahorro ca
      WHERE ca.ano = ?
      GROUP BY ca.ID_EMPLOYEE, ca.ano`, [anio, anio]);

  // El préstamo activo trae su saldo calculado en vivo (monto - abonos),
  // igual que lo calcula routes/prestamos.js. Por diseño del sistema
  // solo hay UNO activo por empleado: al dar de alta un préstamo nuevo
  // se unifica el saldo anterior y se cierran los viejos.
  const [prestamos] = await q.query(
    `SELECT R.ID_PRESTAMO, R.ID_EMPLEADO AS ID_PERSONA, R.FOLIO,
            (R.MONTO_PRESTAMO - COALESCE(
               (SELECT SUM(AB.MONTO_ABONO) FROM abono_prestamos AB
                 WHERE AB.ID_PRESTAMO = R.ID_PRESTAMO), 0)) AS RESTANTE
       FROM reg_prestamos R
      WHERE R.ESTATUS = 1
      ORDER BY R.ID_PRESTAMO ASC`);

  const [nombres] = await q.query(
    `SELECT ID_EMPLOYEE AS ID_PERSONA,
            TRIM(CONCAT(FIRST_NAME, ' ', PARENTAL_LAST, ' ', COALESCE(MOTHER_LAST,''))) AS NOMBRE
       FROM employees`);

  // Ya existe caja del año siguiente para alguien? No se duplica.
  const [siguiente] = await q.query(
    'SELECT DISTINCT ID_EMPLOYEE AS ID_PERSONA FROM caja_ahorro WHERE ano = ?', [anio + 1]);

  return { filas: armar(cajas, prestamos, nombres, siguiente), hayCajas: cajas.length > 0 };
}

async function fotoExternos(conexion, anio) {
  const q = conexion || dbPromesa;

  // OJO: en Personal Externo el dinero real NO es `monto` (eso es el
  // compromiso pactado) sino la suma de sus abonos. Tomar `monto` aquí
  // le acreditaría a la gente dinero que nunca depositó.
  const [cajas] = await q.query(
    `SELECT ca.ID_EXTERNO AS ID_PERSONA,
            SUM(COALESCE(ab.TOTAL, 0)) AS CAJA,
            SUM(ca.monto) AS COMPROMISO
       FROM caja_ahorro_externo ca
       LEFT JOIN (
            SELECT ID_CAJA_AHORRO_EXTERNO, SUM(MONTO_ABONO) AS TOTAL
              FROM caja_ahorro_externo_abonos
             GROUP BY ID_CAJA_AHORRO_EXTERNO
       ) ab ON ab.ID_CAJA_AHORRO_EXTERNO = ca.id_caja_ahorro_externo
      WHERE ca.ano = ?
      GROUP BY ca.ID_EXTERNO`, [anio]);

  const [crudos] = await q.query(
    `SELECT R.ID_PRESTAMO, R.ID_EXTERNO AS ID_PERSONA, R.FOLIO,
            R.PERIODICIDAD, R.TASA_INTERES,
            (R.MONTO_PRESTAMO + COALESCE(G.INTERES_ACUMULADO, 0)
                              - COALESCE(G.MONTO_ABONADO, 0)) AS SALDO_BASE,
            COALESCE(G.ULTIMO_MOVIMIENTO, R.FECHA_CREACION) AS FECHA_ULTIMO_MOVIMIENTO
       FROM reg_prestamos_externos R
       LEFT JOIN (
            SELECT ID_PRESTAMO, SUM(MONTO_ABONO) AS MONTO_ABONADO,
                   SUM(INTERES) AS INTERES_ACUMULADO,
                   MAX(FECHA_CREACION) AS ULTIMO_MOVIMIENTO
              FROM abono_prestamos_externos
             GROUP BY ID_PRESTAMO
       ) G ON G.ID_PRESTAMO = R.ID_PRESTAMO
      WHERE R.ESTATUS = 1
      ORDER BY R.ID_PRESTAMO ASC`);

  // El interés devengado y todavía no capitalizado se suma al saldo con
  // la misma función que usan la consulta de préstamos y los reportes,
  // para que las tres pantallas digan el mismo número.
  const prestamos = crudos.map(conInteresAlDia).map(p => ({
    ID_PRESTAMO: p.ID_PRESTAMO, ID_PERSONA: p.ID_PERSONA, FOLIO: p.FOLIO,
    RESTANTE: p.MONTO_RESTANTE,
    INTERES_PENDIENTE: p.INTERES_PENDIENTE, PERIODOS_PENDIENTES: p.PERIODOS_PENDIENTES,
    PERIODICIDAD: p.PERIODICIDAD, TASA_INTERES: p.TASA_INTERES
  }));

  const [nombres] = await q.query(
    `SELECT ID_EXTERNO AS ID_PERSONA,
            TRIM(CONCAT(FIRST_NAME, ' ', PARENTAL_LAST, ' ', COALESCE(MOTHER_LAST,''))) AS NOMBRE
       FROM personal_externo`);

  const [siguiente] = await q.query(
    'SELECT DISTINCT ID_EXTERNO AS ID_PERSONA FROM caja_ahorro_externo WHERE ano = ?', [anio + 1]);

  return { filas: armar(cajas, prestamos, nombres, siguiente), hayCajas: cajas.length > 0 };
}

// Une caja y préstamo en un renglón por persona. Entra quien tenga caja
// del año O préstamo activo: alguien que debe y no ahorró también
// necesita que se decida qué pasa con su deuda.
function armar(cajas, prestamos, nombres, cajasSiguiente) {
  const porNombre = new Map(nombres.map(n => [n.ID_PERSONA, n.NOMBRE]));
  const yaTieneSiguiente = new Set(cajasSiguiente.map(x => x.ID_PERSONA));
  const filas = new Map();

  const tomar = (id) => {
    if (!filas.has(id)) {
      filas.set(id, {
        ID_PERSONA: id, NOMBRE: porNombre.get(id) || ('ID ' + id),
        CAJA: 0, DEUDA: 0, PRESTAMOS: [],
        YA_TIENE_CAJA_SIGUIENTE: yaTieneSiguiente.has(id)
      });
    }
    return filas.get(id);
  };

  for (const c of cajas) {
    const f = tomar(c.ID_PERSONA);
    f.CAJA = pesos(c.CAJA);
    if (c.COMPROMISO !== undefined) f.COMPROMISO = pesos(c.COMPROMISO);
  }

  for (const p of prestamos) {
    const restante = pesos(p.RESTANTE);
    if (restante <= 0) continue;
    const f = tomar(p.ID_PERSONA);
    f.PRESTAMOS.push({ ...p, RESTANTE: restante });
    f.DEUDA += restante;
  }

  return [...filas.values()].map(f => {
    const aplicado = Math.min(f.CAJA, f.DEUDA);
    return {
      ...f,
      APLICADO: aplicado,
      FALTANTE: Math.max(0, f.DEUDA - f.CAJA),
      SOBRANTE: Math.max(0, f.CAJA - f.DEUDA)
    };
  }).sort((a, b) => a.NOMBRE.localeCompare(b.NOMBRE, 'es'));
}

// =====================================================================
// Consultas
// =====================================================================

// Qué años ya se cerraron, para que la pantalla no ofrezca repetirlos.
router.get('/cierre-anio/estado', async (req, res) => {
  try {
    const [filas] = await dbPromesa.query(
      `SELECT ID_CIERRE, ANIO, AMBITO, USUARIO, FECHA_CIERRE, TOTAL_PERSONAS,
              TOTAL_CAJA, TOTAL_DEUDA, TOTAL_APLICADO, TOTAL_ARRASTRADO,
              TOTAL_CONDONADO, TOTAL_ENTREGADO
         FROM cierre_anio ORDER BY ANIO DESC, AMBITO ASC`);
    res.json({ success: true, data: filas });
  } catch (error) {
    console.error('Error al consultar cierres de año:', error);
    res.status(500).json({ success: false, message: 'Error en el servidor' });
  }
});

// Vista previa: lo que PASARÍA si se cerrara. No escribe nada.
router.get('/cierre-anio/previo', async (req, res) => {
  const anio = validarAnio(req.query.anio);
  const ambito = String(req.query.ambito || '').toUpperCase();

  if (!anio) return res.status(400).json({ success: false, message: 'Año inválido.' });
  if (!AMBITOS.includes(ambito)) {
    return res.status(400).json({ success: false, message: 'El ámbito debe ser EMPLEADOS o EXTERNOS.' });
  }

  try {
    const [ya] = await dbPromesa.query(
      'SELECT ID_CIERRE, FECHA_CIERRE, USUARIO FROM cierre_anio WHERE ANIO = ? AND AMBITO = ?', [anio, ambito]);

    const foto = ambito === 'EMPLEADOS'
      ? await fotoEmpleados(null, anio)
      : await fotoExternos(null, anio);
    const filas = foto.filas;

    res.json({
      success: true,
      anio, ambito,
      cerrado: ya.length > 0,
      hay_cajas: foto.hayCajas,
      cierre: ya[0] || null,
      data: filas.map(f => ({
        ID_PERSONA: f.ID_PERSONA, NOMBRE: f.NOMBRE,
        CAJA: f.CAJA, COMPROMISO: f.COMPROMISO,
        DEUDA: f.DEUDA, APLICADO: f.APLICADO,
        FALTANTE: f.FALTANTE, SOBRANTE: f.SOBRANTE,
        FOLIOS: f.PRESTAMOS.map(p => p.FOLIO),
        YA_TIENE_CAJA_SIGUIENTE: f.YA_TIENE_CAJA_SIGUIENTE
      })),
      totales: filas.reduce((a, f) => ({
        personas: a.personas + 1,
        caja: a.caja + f.CAJA,
        deuda: a.deuda + f.DEUDA,
        aplicado: a.aplicado + f.APLICADO,
        faltante: a.faltante + f.FALTANTE,
        sobrante: a.sobrante + f.SOBRANTE
      }), { personas: 0, caja: 0, deuda: 0, aplicado: 0, faltante: 0, sobrante: 0 })
    });
  } catch (error) {
    console.error('Error al calcular el previo del cierre:', error);
    res.status(500).json({ success: false, message: 'Error en el servidor' });
  }
});

router.get('/cierre-anio/:id/detalle', async (req, res) => {
  try {
    const [cab] = await dbPromesa.query('SELECT * FROM cierre_anio WHERE ID_CIERRE = ?', [req.params.id]);
    if (!cab.length) return res.status(404).json({ success: false, message: 'Ese cierre no existe.' });
    const [det] = await dbPromesa.query(
      'SELECT * FROM cierre_anio_detalle WHERE ID_CIERRE = ? ORDER BY NOMBRE ASC', [req.params.id]);
    res.json({ success: true, cierre: cab[0], data: det });
  } catch (error) {
    console.error('Error al consultar el detalle del cierre:', error);
    res.status(500).json({ success: false, message: 'Error en el servidor' });
  }
});

// =====================================================================
// Ejecutar el cierre
// =====================================================================

async function siguienteConsecutivo(conexion, tabla) {
  const [r] = await conexion.query('SELECT MAX(ID_PRESTAMO) AS ultimo FROM ' + tabla);
  return (r[0].ultimo || 0) + 1;
}

router.post('/cierre-anio', async (req, res) => {
  const anio = validarAnio(req.body.anio);
  const ambito = String(req.body.ambito || '').toUpperCase();
  const usuario = req.sesion ? req.sesion.username : 'Sistema';

  if (!anio) return res.status(400).json({ success: false, message: 'Año inválido.' });
  if (!AMBITOS.includes(ambito)) {
    return res.status(400).json({ success: false, message: 'El ámbito debe ser EMPLEADOS o EXTERNOS.' });
  }

  // Solo decisiones, nunca montos: los montos se recalculan aquí dentro.
  const decisiones = new Map();
  for (const d of (Array.isArray(req.body.decisiones) ? req.body.decisiones : [])) {
    const acc = String(d.accion_deuda || '').toUpperCase();
    decisiones.set(parseInt(d.id_persona, 10), {
      deuda: [DEJAR, CERRAR].includes(acc) ? acc : ARRASTRAR,
      sobrante: d.accion_sobrante === ENTREGAR ? ENTREGAR : NUEVA_CAJA
    });
  }

  const conexion = await dbPromesa.getConnection();
  try {
    await conexion.beginTransaction();

    const foto = ambito === 'EMPLEADOS'
      ? await fotoEmpleados(conexion, anio)
      : await fotoExternos(conexion, anio);
    const filas = foto.filas;

    // Sin una sola caja de ese año no hay nada que cerrar, aunque haya
    // préstamos activos. Los préstamos no tienen año: si no se exigiera
    // esto, "cerrar 2019" convertiría todos los préstamos vivos de hoy en
    // folios nuevos sin que nadie hubiera ahorrado un peso.
    if (!foto.hayCajas) {
      await conexion.rollback();
      return res.status(400).json({
        success: false,
        message: 'No hay ninguna caja de ahorro de ' + anio + ': ese año no tiene nada que cerrar.'
      });
    }

    if (!filas.length) {
      await conexion.rollback();
      return res.status(400).json({
        success: false,
        message: 'No hay cajas de ahorro de ' + anio + ' ni préstamos activos que cerrar.'
      });
    }

    // La llave única (ANIO, AMBITO) es la que impide el doble cierre:
    // si dos peticiones entran a la vez, la segunda truena aquí.
    let idCierre;
    try {
      const [ins] = await conexion.query(
        `INSERT INTO cierre_anio (ANIO, AMBITO, USUARIO, FECHA_CIERRE) VALUES (?, ?, ?, NOW())`,
        [anio, ambito, usuario]);
      idCierre = ins.insertId;
    } catch (e) {
      await conexion.rollback();
      if (e.code === 'ER_DUP_ENTRY') {
        return res.status(409).json({
          success: false,
          message: 'El año ' + anio + ' ya se cerró para ' +
            (ambito === 'EMPLEADOS' ? 'empleados' : 'personal externo') + '.'
        });
      }
      throw e;
    }

    const esEmpleados = ambito === 'EMPLEADOS';
    const tablaPrestamos = esEmpleados ? 'reg_prestamos' : 'reg_prestamos_externos';
    const prefijo = esEmpleados ? 'PREST-' : 'PREXT-';
    let consecutivo = await siguienteConsecutivo(conexion, tablaPrestamos);

    const folioCierre = 'CIERRE-' + anio;
    const totales = { personas: 0, caja: 0, deuda: 0, aplicado: 0, arrastrado: 0, condonado: 0, entregado: 0 };

    for (const f of filas) {
      const d = decisiones.get(f.ID_PERSONA) || { deuda: ARRASTRAR, sobrante: NUEVA_CAJA };
      let restanteCaja = f.CAJA;
      let aplicadoTotal = 0;
      let idPrestamoOrigen = null;
      let idPrestamoNuevo = null;
      let idCajaNueva = null;
      let faltanteTotal = 0;

      // 1. La caja paga los prestamos, del mas viejo al mas nuevo.
      //
      // OJO: en la base hay empleados con DOS O TRES prestamos activos a
      // la vez. Son herencia de antes de que el alta de prestamos
      // unificara saldos; desde entonces el sistema sostiene que solo hay
      // uno activo por persona, pero los viejos siguen ahi.
      const pendientes = [];
      for (const p of f.PRESTAMOS) {
        const aplicado = Math.min(restanteCaja, p.RESTANTE);
        const queda = p.RESTANTE - aplicado;
        restanteCaja -= aplicado;
        aplicadoTotal += aplicado;
        faltanteTotal += queda;
        idPrestamoOrigen = idPrestamoOrigen || p.ID_PRESTAMO;

        if (aplicado > 0) {
          if (esEmpleados) {
            // MONTO_RESTANTE = 0 hace que el trigger cierre el prestamo.
            await conexion.query(
              `INSERT INTO abono_prestamos (ID_PRESTAMO, MONTO_ABONO, MONTO_RESTANTE, USUARIO, FECHA_CREACION, FOLIO)
               VALUES (?, ?, ?, ?, NOW(), ?)`,
              [p.ID_PRESTAMO, aplicado, queda, usuario, folioCierre]);
          } else {
            // En externos el abono capitaliza de paso el interes
            // devengado, igual que el abono manual de la pantalla.
            await conexion.query(
              `INSERT INTO abono_prestamos_externos
                 (ID_PRESTAMO, MONTO_ABONO, INTERES, PERIODOS, MONTO_RESTANTE, USUARIO, FECHA_CREACION, FOLIO)
               VALUES (?, ?, ?, ?, ?, ?, NOW(), ?)`,
              [p.ID_PRESTAMO, aplicado, p.INTERES_PENDIENTE || 0, p.PERIODOS_PENDIENTES || 0,
               queda, usuario, folioCierre]);
          }
        }

        if (queda > 0) pendientes.push(p);
      }

      // 2. Lo que no alcanzo a pagarse: decision de quien cierra.
      //
      // Al arrastrar se cierra TODO lo que quedo debiendo y nace UN SOLO
      // prestamo por el total. Crear uno por cada prestamo viejo dejaria
      // a la persona con dos o tres activos otra vez, que es justo el
      // desorden que el alta de prestamos se dedica a evitar.
      // ARRASTRAR y CERRAR cierran igual los prestamos viejos; lo que
      // los separa es que solo ARRASTRAR abre uno nuevo por el saldo.
      if (faltanteTotal > 0 && (d.deuda === ARRASTRAR || d.deuda === CERRAR)) {
        await conexion.query(
          'UPDATE ' + tablaPrestamos + ' SET ESTATUS = 0 WHERE ID_PRESTAMO IN (?)',
          [pendientes.map(p => p.ID_PRESTAMO)]);
      }

      if (faltanteTotal > 0 && d.deuda === ARRASTRAR) {
        const folioNuevo = prefijo + String(consecutivo++).padStart(5, '0');
        let nuevo;
        if (esEmpleados) {
          [nuevo] = await conexion.query(
            `INSERT INTO reg_prestamos (FOLIO, ID_EMPLEADO, MONTO_PRESTAMO, ESTATUS, USUARIO, FECHA_CREACION)
             VALUES (?, ?, ?, 1, ?, NOW())`,
            [folioNuevo, f.ID_PERSONA, faltanteTotal, usuario]);
        } else {
          // Hereda periodicidad y tasa del prestamo mas antiguo que sigue
          // debiendo: el cierre reagrupa la deuda, no renegocia sus
          // condiciones.
          [nuevo] = await conexion.query(
            `INSERT INTO reg_prestamos_externos
               (FOLIO, ID_EXTERNO, MONTO_PRESTAMO, PERIODICIDAD, TASA_INTERES, ESTATUS, USUARIO, FECHA_CREACION)
             VALUES (?, ?, ?, ?, ?, 1, ?, NOW())`,
            [folioNuevo, f.ID_PERSONA, faltanteTotal,
             pendientes[0].PERIODICIDAD, pendientes[0].TASA_INTERES, usuario]);
        }
        idPrestamoNuevo = nuevo.insertId;
      }

      // 3. Caja del año nuevo. Se crea siempre que no exista ya, para
      //    que el año entrante arranque con su renglón listo: con el
      //    sobrante dentro si se decidió conservarlo, o en cero si se le
      //    entregó el dinero a la persona.
      const sobrante = restanteCaja;
      const guardaSobrante = sobrante > 0 && d.sobrante === NUEVA_CAJA;
      const montoNuevaCaja = guardaSobrante ? sobrante : 0;

      // EMPLEADOS: el año nuevo arranca VACÍO. El cierre no inscribe a
      // nadie; quién ahorra el año entrante y cuánto se decide dando de
      // alta su caja, como cualquier alta. Antes el cierre copiaba el
      // descuento del año que cerraba, y la pantalla amanecía con 20
      // renglones que nadie registró.
      //
      // La única excepción es el sobrante que se decidió conservar: ese
      // dinero necesita dónde vivir, y su lugar es un renglón del año
      // nuevo con sus abonos colgando. Nace con DESCUENTO EN CERO, para
      // que guardar el sobrante no inscriba a nadie de rebote.
      //
      // EXTERNOS se comporta igual. Ahí `monto` es el compromiso pactado
      // y no lo lee ninguna nómina, así que renovarlo no le descontaba
      // nada a nadie por sorpresa; pero igual llenaba la pantalla de
      // gente que nadie dio de alta, y la decisión de quién sigue
      // ahorrando es de quien da el alta, no del cierre.
      //
      // OJO con borrar esto: la nómina busca la caja del año en curso
      // (`ch.ano = YEAR(CURDATE())`). Un empleado sin renglón ese año no
      // ahorra, y nada lo avisa: la nómina sale normal, solo sin ese
      // descuento.
      const naceCaja = montoNuevaCaja > 0;

      if (naceCaja && !f.YA_TIENE_CAJA_SIGUIENTE) {
        const [cn] = await conexion.query(
          esEmpleados
            ? 'INSERT INTO caja_ahorro (ID_EMPLOYEE, monto, ano) VALUES (?, ?, ?)'
            : 'INSERT INTO caja_ahorro_externo (ID_EXTERNO, monto, ano) VALUES (?, ?, ?)',
          [f.ID_PERSONA, 0, anio + 1]);
        idCajaNueva = cn.insertId;

        if (montoNuevaCaja > 0) {
          await conexion.query(
            esEmpleados
              ? `INSERT INTO caja_ahorro_abonos (ID_CAJA_AHORRO, MONTO_ABONO, CONCEPTO, USUARIO, FECHA_CREACION)
                 VALUES (?, ?, ?, ?, NOW())`
              : `INSERT INTO caja_ahorro_externo_abonos (ID_CAJA_AHORRO_EXTERNO, MONTO_ABONO, USUARIO, FECHA_CREACION)
                 VALUES (?, ?, ?, NOW())`,
            esEmpleados
              ? [idCajaNueva, montoNuevaCaja, 'Sobrante del cierre ' + anio, usuario]
              : [idCajaNueva, montoNuevaCaja, usuario]);
        }
      }

      await conexion.query(
        `INSERT INTO cierre_anio_detalle
           (ID_CIERRE, ID_PERSONA, NOMBRE, CAJA, DEUDA, APLICADO, SOBRANTE, FALTANTE,
            ACCION_DEUDA, ACCION_SOBRANTE, ID_PRESTAMO_ORIGEN, ID_PRESTAMO_NUEVO, ID_CAJA_NUEVA)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [idCierre, f.ID_PERSONA, f.NOMBRE, f.CAJA, f.DEUDA, aplicadoTotal, sobrante, faltanteTotal,
         faltanteTotal > 0 ? d.deuda : null,
         sobrante > 0 ? d.sobrante : null,
         idPrestamoOrigen, idPrestamoNuevo, idCajaNueva]);

      totales.personas += 1;
      totales.caja += f.CAJA;
      totales.deuda += f.DEUDA;
      totales.aplicado += aplicadoTotal;
      if (faltanteTotal > 0 && d.deuda === ARRASTRAR) totales.arrastrado += faltanteTotal;
      if (faltanteTotal > 0 && d.deuda === CERRAR) totales.condonado += faltanteTotal;
      if (sobrante > 0 && d.sobrante === ENTREGAR) totales.entregado += sobrante;
    }

    await conexion.query(
      `UPDATE cierre_anio SET TOTAL_PERSONAS = ?, TOTAL_CAJA = ?, TOTAL_DEUDA = ?,
              TOTAL_APLICADO = ?, TOTAL_ARRASTRADO = ?, TOTAL_CONDONADO = ?, TOTAL_ENTREGADO = ?
        WHERE ID_CIERRE = ?`,
      [totales.personas, totales.caja, totales.deuda, totales.aplicado,
       totales.arrastrado, totales.condonado, totales.entregado, idCierre]);

    await conexion.commit();

    res.json({
      success: true, id_cierre: idCierre, totales,
      message: 'Cierre de ' + anio + ' terminado: ' + totales.personas +
        ' personas, $' + totales.aplicado.toLocaleString('es-MX') + ' aplicados a préstamos.'
    });
  } catch (error) {
    await conexion.rollback();
    console.error('Error al ejecutar el cierre de año:', error);
    res.status(500).json({ success: false, message: 'Error al ejecutar el cierre. No se guardó nada.' });
  } finally {
    conexion.release();
  }
});

module.exports = router;
