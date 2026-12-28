-- =====================================================================
-- Migración: Abonos de la caja de ahorro de empleados
-- Sistema: Transportes Salas
-- Fecha: 2026-12
--
-- EL PROBLEMA QUE ARREGLA
--
-- `caja_ahorro.monto` nunca fue el dinero guardado: es el DESCUENTO que
-- se le aplica a la persona en cada nómina. Así lo usa routes/nomina.js
-- (`ch.monto AS CASHIER_DISCOUNT`, del año en curso) y así lo nombra el
-- reporte ("Monto Asignado"). El ahorro acumulado nunca se guardó en
-- ningún lado: vivía implícito en la suma de los descuentos de nómina.
--
-- El cierre de año leía esa columna como si fuera el saldo
-- (`SUM(ca.monto) AS CAJA`). En producción eso hizo que viera $30,900
-- donde la gente llevaba $786,765 ahorrados, aplicara casi nada a los
-- préstamos y condonara $160,531 que sí estaban cubiertos. El cierre se
-- revirtió; esta migración le da al cálculo dónde pararse.
--
-- DECISIONES DE DISEÑO
--
-- 1. SE COPIA LA FORMA DE EXTERNOS, QUE SÍ FUNCIONA. Allá
--    `caja_ahorro_externo.monto` es el compromiso pactado y el saldo
--    real vive en `caja_ahorro_externo_abonos`. El cierre de externos
--    calcula bien justamente porque suma abonos, no compromisos. Los
--    empleados no tenían esa tabla: la asimetría era el error.
--
-- 2. LOS DESCUENTOS DE NÓMINA NO SE COPIAN AQUÍ. El dinero que entró vía
--    nómina ya está en `payroll.CASHIER_DISCOUNT`, renglón por renglón y
--    con su folio. Duplicarlo en esta tabla abriría la puerta a que las
--    dos versiones se contradigan, y no hay forma de decidir cuál manda.
--    El saldo de un empleado es: descuentos de nómina del año + abonos
--    de esta tabla.
--
-- 3. ENTONCES, ¿PARA QUÉ SIRVE ESTA TABLA? Para el dinero que entra a la
--    caja sin pasar por la nómina. Hoy hay un solo caso: el sobrante que
--    el cierre de año arrastra al año siguiente cuando se decide
--    conservarlo. Antes ese sobrante se escribía en `monto`, que lo
--    convertía en descuento semanal: conservar $5,000 le dejaba a la
--    persona un descuento de $5,000 cada nómina.
--
-- 4. PESOS ENTEROS, COMO TODO EL MÓDULO. `caja_ahorro`, `reg_prestamos`
--    y `abono_prestamos` son INT. Una tabla nueva con decimales
--    obligaría a redondear en cada comparación del cierre.
--
-- 5. BORRADO EN CASCADA. Un abono sin su caja no significa nada, y el
--    cierre necesita poder revertirse borrando la caja que creó.
--
-- Es seguro volver a correrlo.
-- =====================================================================

CREATE TABLE IF NOT EXISTS caja_ahorro_abonos (
  ID_ABONO          INT AUTO_INCREMENT PRIMARY KEY,
  ID_CAJA_AHORRO    INT NOT NULL,
  MONTO_ABONO       INT NOT NULL,
  CONCEPTO          VARCHAR(100),
  USUARIO           VARCHAR(30),
  FECHA_CREACION    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_caja_ahorro_abonos_caja
    FOREIGN KEY (ID_CAJA_AHORRO) REFERENCES caja_ahorro (id_caja_ahorro)
    ON DELETE CASCADE
);

-- El cierre consulta los abonos por caja una y otra vez, una vez por
-- persona. Sin este índice son 20 recorridos completos de la tabla.
SET @falta := (SELECT COUNT(*) = 0 FROM information_schema.STATISTICS
                WHERE TABLE_SCHEMA = DATABASE()
                  AND TABLE_NAME = 'caja_ahorro_abonos'
                  AND INDEX_NAME = 'idx_caja_ahorro_abonos_caja');

SET @sql := IF(@falta,
  'CREATE INDEX idx_caja_ahorro_abonos_caja ON caja_ahorro_abonos (ID_CAJA_AHORRO)',
  'SELECT 1');
PREPARE st FROM @sql;
EXECUTE st;
DEALLOCATE PREPARE st;
