-- =====================================================================
-- Migración: Aguinaldo en la nómina
-- Sistema: Transportes Salas
-- Fecha: 2026-12
--
-- El aguinaldo se pagaba fuera del sistema. Ahora es un concepto más del
-- recibo: se captura a mano en Revisar Nómina y suma al neto, igual que
-- un bono, así que se autoriza y se paga por Banco como cualquier otra
-- nómina, sin un circuito aparte.
--
-- DECISIONES DE DISEÑO
--
-- 1. ES MANUAL, NO CALCULADO. Lo pidió así el cliente. La ley marca 15
--    días de salario como mínimo, pero quién recibe cuánto depende de
--    antigüedad, faltas y criterio de la dirección. Calcularlo solo
--    habría obligado a pelearse con el dato en cada excepción.
--
-- 2. DECIMAL(10,2), NO FLOAT. El resto de payroll es FLOAT y por eso
--    los totales se tienen que sumar con ROUND(SUM(ROUND(...))) para no
--    sacar centavos fantasma. Una columna nueva no tiene por qué heredar
--    ese problema. MySQL promueve la suma a decimal al mezclarla con los
--    float existentes, así que convive sin cambiar nada más.
--
-- 3. DEFAULT 0, NO NULL. El aguinaldo participa en una suma; un NULL
--    volvería NULL el neto completo de quien no lo tenga. Cero significa
--    "no le toca en este periodo", que es el caso normal once meses al
--    año.
--
-- 4. NO SE TOCA LA NÓMINA YA PAGADA. No hay backfill: los recibos
--    existentes quedan en cero. Si una nómina vieja llevaba aguinaldo
--    pagado por fuera, meterlo aquí cambiaría un neto que el banco ya
--    dispersó y la conciliación dejaría de cuadrar.
--
-- Es seguro volver a correrlo.
-- =====================================================================

SET @falta := (SELECT COUNT(*) = 0 FROM information_schema.COLUMNS
                WHERE TABLE_SCHEMA = DATABASE()
                  AND TABLE_NAME = 'payroll' AND COLUMN_NAME = 'AGUINALDO');

SET @sql := IF(@falta,
  'ALTER TABLE payroll ADD COLUMN AGUINALDO DECIMAL(10,2) NOT NULL DEFAULT 0 AFTER TOTAL_BONUSES',
  'SELECT 1');
PREPARE st FROM @sql;
EXECUTE st;
DEALLOCATE PREPARE st;

-- ---------------------------------------------------------------------
-- Comprobación
-- ---------------------------------------------------------------------
SELECT 'Recibos con aguinaldo' AS dato,
       COUNT(*) AS total,
       COALESCE(SUM(AGUINALDO), 0) AS monto
  FROM payroll
 WHERE AGUINALDO > 0;
