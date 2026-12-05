-- =====================================================================
-- Migración: La nómina se paga desde Banco
-- Sistema: Transportes Salas
-- Fecha: 2026-12
--
-- La nómina ya se autoriza (STATUS_PAYROLL = 1) pero ahí se acababa: el
-- dinero salía del banco sin que el sistema se enterara, y el saldo de
-- la cuenta nunca cuadraba. Ahora la nómina autorizada aparece en Pagos
-- por Aplicar como cualquier otro egreso.
--
-- DECISIONES DE DISEÑO
--
-- 1. SE PAGA POR FOLIO, NO POR EMPLEADO. Al banco se le manda una sola
--    dispersión por periodo, no 25 transferencias sueltas. Un renglón
--    por empleado en el estado de cuenta no se parecería en nada a la
--    única línea que muestra el banco.
--
-- 2. LA DISPERSIÓN ES UNA TABLA, no una columna en payroll. El
--    movimiento del banco necesita un ID_ORIGEN entero y el folio de
--    nómina es texto; además así queda registrado de una vez cuántos
--    empleados y cuánto cubrió ESE pago, que es lo que se concilia.
--
-- 3. UN FOLIO PUEDE PAGARSE EN MÁS DE UNA EXHIBICIÓN. No por gusto: hoy
--    en la base hay folios con unos empleados autorizados y otros no
--    (NOM-20260919-7641 tiene 1 de 26). Se paga lo que está autorizado;
--    si después autorizan al resto, el folio vuelve a aparecer por la
--    diferencia. Exigir el folio completo dejaría la nómina trabada por
--    un empleado pendiente.
--
-- 4. "YA SE PAGÓ" NO ES UN ESTATUS NUEVO, es tener ID_DISPERSION. Meter
--    un STATUS_PAYROLL = 3 habría roto todas las pantallas que filtran
--    por 1 (autorizada): la nómina pagada habría desaparecido del
--    historial y de las consultas sin que nadie lo pidiera.
--
-- 5. LA NÓMINA NO PIDE CUENTA DESTINO. Un pago a proveedor va a UNA
--    cuenta y por eso se exige; una dispersión de nómina va a las
--    cuentas de todos los empleados. Pedir una sola sería mentira.
--
-- Es seguro volver a correrlo.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Las dispersiones
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS nomina_dispersiones (
  ID_DISPERSION  INT AUTO_INCREMENT PRIMARY KEY,
  FOLIO          VARCHAR(50) NOT NULL,
  NUM_EMPLEADOS  INT NOT NULL,
  MONTO          DECIMAL(14,2) NOT NULL,
  FECHA_PAGO     DATE NOT NULL,
  REFERENCIA     VARCHAR(100),
  USUARIO        VARCHAR(30),
  CREATION_DATE  TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY idx_dispersion_folio (FOLIO)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ---------------------------------------------------------------------
-- 2. Qué dispersión pagó a cada empleado
--
-- Sin llave foránea a propósito: payroll es una tabla vieja, con
-- registros de estatus mezclados, y una FK obligaría a limpiarla antes
-- de poder correr esta migración.
-- ---------------------------------------------------------------------
SET @falta_disp := (SELECT COUNT(*) = 0 FROM information_schema.COLUMNS
                     WHERE TABLE_SCHEMA = DATABASE()
                       AND TABLE_NAME = 'payroll' AND COLUMN_NAME = 'ID_DISPERSION');

SET @sql := IF(@falta_disp,
  'ALTER TABLE payroll
     ADD COLUMN ID_DISPERSION INT NULL AFTER STATUS_PAYROLL,
     ADD KEY idx_payroll_dispersion (ID_DISPERSION)',
  'SELECT 1');
PREPARE st FROM @sql;
EXECUTE st;
DEALLOCATE PREPARE st;

-- ---------------------------------------------------------------------
-- 3. Nada se da por pagado al migrar
--
-- Las nóminas viejas sí se pagaron en la vida real, pero no por el
-- banco: no existe el movimiento que las respalde. Marcarlas como
-- pagadas aquí metería egresos que nunca se capturaron y descuadraría
-- el saldo. Quedan todas sin dispersión y tesorería decide cuáles vale
-- la pena capturar hacia atrás.
-- ---------------------------------------------------------------------

-- ---------------------------------------------------------------------
-- Comprobación
-- ---------------------------------------------------------------------
SELECT 'Nominas autorizadas por pagar' AS dato,
       COUNT(DISTINCT FOLIO) AS folios,
       COUNT(*) AS empleados,
       ROUND(SUM(NET_SALARY), 2) AS monto
  FROM payroll
 WHERE STATUS_PAYROLL = 1 AND ID_DISPERSION IS NULL;
