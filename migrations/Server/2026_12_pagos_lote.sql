-- =====================================================================
-- Migración: Pago mixto (varias órdenes en una sola transferencia)
-- Sistema: Transportes Salas
-- Fecha: 2026-12
--
-- En la práctica tesorería no paga orden por orden: junta lo que se va
-- a pagar ese día y manda una sola dispersión al banco. Esta migración
-- le da nombre a ese acto.
--
-- DECISIONES DE DISEÑO
--
-- 1. UN LOTE NO ES UN MOVIMIENTO, ES UNA ETIQUETA. Cada orden sigue
--    generando SU PROPIO movimiento, con su ORIGEN e ID_ORIGEN. Si el
--    lote fuera un solo movimiento por la suma, el UNIQUE
--    (ORIGEN, ID_ORIGEN) dejaría de proteger contra el pago doble y no
--    habría forma de saber qué orden quedó cubierta con qué dinero.
--    FOLIO_LOTE solo amarra entre sí los movimientos que salieron en la
--    misma transferencia, para poder conciliarlos contra la única línea
--    que el banco va a mostrar.
--
-- 2. ES NULO EN TODO LO DEMÁS. Un pago suelto o una captura manual no
--    pertenecen a ningún lote y no tienen por qué inventarse uno.
--
-- 3. NO LLEVA TABLA PROPIA. Un lote no tiene datos que no estén ya en
--    sus movimientos: la cuenta, la fecha, la referencia y el usuario
--    son los mismos en todos. Una tabla aparte solo daría dos lugares
--    donde la misma verdad se puede desincronizar.
--
-- Es seguro volver a correrlo.
-- =====================================================================

SET @falta_lote := (SELECT COUNT(*) = 0 FROM information_schema.COLUMNS
                     WHERE TABLE_SCHEMA = DATABASE()
                       AND TABLE_NAME = 'banco_movimientos' AND COLUMN_NAME = 'FOLIO_LOTE');

SET @sql := IF(@falta_lote,
  'ALTER TABLE banco_movimientos
     ADD COLUMN FOLIO_LOTE VARCHAR(20) NULL AFTER REFERENCIA,
     ADD KEY idx_folio_lote (FOLIO_LOTE)',
  'SELECT 1');
PREPARE st FROM @sql;
EXECUTE st;
DEALLOCATE PREPARE st;

-- ---------------------------------------------------------------------
-- Comprobación
-- ---------------------------------------------------------------------
SELECT 'Movimientos en lote' AS dato, COUNT(FOLIO_LOTE) AS n FROM banco_movimientos;
