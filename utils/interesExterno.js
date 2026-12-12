// utils/interesExterno.js — Cálculo del interés de los préstamos de
// Personal Externo.
//
// Cada préstamo se pacta con una periodicidad (SEMANAL o MENSUAL) y una
// tasa (3% o 10%) por periodo, guardadas en reg_prestamos_externos
// (ver migrations/Server/2026_09_prestamos_externos_periodicidad.sql).
//
// El saldo crece SOLO CON EL PASO DEL TIEMPO: por cada periodo completo
// transcurrido desde el último movimiento se devenga `tasa` sobre el
// saldo vigente. El interés se guarda (se capitaliza) al registrar un
// abono; entre abonos se calcula al vuelo para mostrar el saldo real.
//
// El "último movimiento" es la fecha del último renglón de
// abono_prestamos_externos, que siempre existe: el trigger
// after_reg_prestamos_externos_insert siembra un abono en cero con la
// fecha de creación del préstamo.
//
// Se usa desde routes/prestamosExterno.js (consulta y registro de
// abonos) y desde routes/reportes.js, para que ambos muestren el mismo
// saldo.
'use strict';

const PERIODICIDADES_VALIDAS = ['SEMANAL', 'MENSUAL'];
// El 0 es "sin interés": el saldo solo baja con los abonos y no crece
// nunca. Es una tasa de verdad, no un caso aparte, para que no haya dos
// caminos distintos en el cálculo del saldo.
const TASAS_VALIDAS = [0, 3, 10];

function normalizaPeriodicidad(valor) {
  const periodicidad = String(valor || '').trim().toUpperCase();
  return PERIODICIDADES_VALIDAS.includes(periodicidad) ? periodicidad : 'SEMANAL';
}

function normalizaTasa(valor) {
  const tasa = parseFloat(valor);
  // Ojo con el 0: es una tasa valida, no un "no vino nada". Por eso se
  // compara contra la lista y no con un || que lo tiraría al 3.
  return TASAS_VALIDAS.includes(tasa) ? tasa : 3;
}

// Para las pantallas: "3% semanal", "10% mensual" o "Sin interés".
function etiquetaCondiciones(tasa, periodicidad) {
  const t = normalizaTasa(tasa);
  if (!t) return 'Sin interés';
  return t + '% ' + (normalizaPeriodicidad(periodicidad) === 'MENSUAL' ? 'mensual' : 'semanal');
}

// Periodos COMPLETOS transcurridos entre dos fechas. Los meses se cuentan
// por calendario (del 15 de enero al 15 de febrero = 1 mes) y las semanas
// por bloques de 7 días. Un periodo a medias todavía no se cobra.
function periodosTranscurridos(desde, hasta, periodicidad) {
  const inicio = new Date(desde);
  const fin = new Date(hasta);
  if (isNaN(inicio) || isNaN(fin) || fin <= inicio) return 0;

  if (periodicidad === 'MENSUAL') {
    let meses = (fin.getFullYear() - inicio.getFullYear()) * 12 + (fin.getMonth() - inicio.getMonth());
    if (fin.getDate() < inicio.getDate()) meses--;
    return Math.max(0, meses);
  }

  const dias = Math.floor((fin - inicio) / 86400000);
  return Math.max(0, Math.floor(dias / 7));
}

// Interés devengado y todavía no capitalizado, a la fecha indicada.
// Devuelve también los periodos para poder explicarlo en pantalla.
function interesDevengado(saldoBase, periodicidad, tasa, fechaUltimoMovimiento, hasta = new Date()) {
  // Sin interés no hay periodos que cobrar. Se regresan en cero para que
  // las pantallas no acaben diciendo "0% x 7 semanas", que no significa
  // nada y solo estorba.
  if (!tasa) return { periodos: 0, interes: 0 };
  const periodos = periodosTranscurridos(fechaUltimoMovimiento, hasta, periodicidad);
  if (saldoBase <= 0 || periodos <= 0) return { periodos: 0, interes: 0 };
  return { periodos, interes: Math.round(saldoBase * (tasa / 100) * periodos) };
}

// Toma una fila con SALDO_BASE / PERIODICIDAD / TASA_INTERES /
// FECHA_ULTIMO_MOVIMIENTO y le agrega el interés devengado a hoy.
function conInteresAlDia(fila) {
  const saldoBase = parseFloat(fila.SALDO_BASE) || 0;
  const periodicidad = normalizaPeriodicidad(fila.PERIODICIDAD);
  const tasa = normalizaTasa(fila.TASA_INTERES);
  const { periodos, interes } = interesDevengado(saldoBase, periodicidad, tasa, fila.FECHA_ULTIMO_MOVIMIENTO);

  return {
    ...fila,
    PERIODICIDAD: periodicidad,
    TASA_INTERES: tasa,
    SALDO_BASE: saldoBase,
    PERIODOS_PENDIENTES: periodos,
    INTERES_PENDIENTE: interes,
    MONTO_RESTANTE: saldoBase + interes
  };
}

module.exports = {
  PERIODICIDADES_VALIDAS,
  TASAS_VALIDAS,
  normalizaPeriodicidad,
  normalizaTasa,
  periodosTranscurridos,
  interesDevengado,
  conInteresAlDia,
  etiquetaCondiciones,
};
