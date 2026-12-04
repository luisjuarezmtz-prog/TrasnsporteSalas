-- =====================================================================
-- Migración: Fecha de pago y pagos recurrentes + cuenta destino
-- Sistema: Transportes Salas
-- Fecha: 2026-12
--
-- Dos cosas que faltaban para que el banco sirviera de agenda y no
-- solo de bitácora:
--
--   a) La solicitud de pago ahora dice CUÁNDO se paga, y puede ser un
--      pago único o uno recurrente (una iguala, una renta, una póliza).
--   b) Cuando se le paga a un proveedor hay que decir a qué cuenta de
--      ÉL se le deposita, y si no tiene cuenta registrada el pago no
--      procede.
--
-- DECISIONES DE DISEÑO
--
-- 1. EL RECURRENTE COBRA EL TOTAL COMPLETO EN CADA FECHA. No reparte el
--    total entre los pagos. Es lo que pidió el negocio: una iguala de
--    $11,600 al mes por 12 meses son $139,200 de compromiso, no
--    $11,600 partidos en doce. Quien autoriza tiene que ver ese número
--    completo, y por eso la pantalla de autorización lo muestra.
--
-- 2. LAS FECHAS SE GUARDAN UNA POR UNA (pagos_proveedores_fechas) en
--    vez de recalcularse de la frecuencia cada que alguien consulta.
--    Si se recalcularan, mover una fecha porque cayó en domingo sería
--    imposible, y cambiar la frecuencia movería pagos ya hechos. Aquí
--    la frecuencia solo sirve para GENERARLAS; una vez generadas, las
--    fechas son el dato.
--
-- 3. UN PAGO ÚNICO TAMBIÉN GENERA SU RENGLÓN, uno solo. Así el banco
--    lee una sola tabla y no tiene dos caminos; menos código que se
--    puede equivocar de un lado y no del otro.
--
-- 4. SI YA SE PAGÓ O NO, NO SE GUARDA EN LA FECHA. Se deduce de que
--    exista su movimiento en el banco, igual que todo lo demás del
--    módulo. Un campo PAGADA aparte se desincroniza en cuanto alguien
--    corrige un movimiento.
--
-- 5. EL RECURRENTE ENTRA AL BANCO CON ORIGEN = 'PAGO_RECURRENTE' y
--    ID_ORIGEN = ID_FECHA (no ID_PAGO). El UNIQUE (ORIGEN, ID_ORIGEN)
--    que ya existía sigue impidiendo el pago doble, ahora por fecha.
--    Si el recurrente reusara 'PAGO_PROVEEDOR' con ID_PAGO, ese mismo
--    UNIQUE dejaría pagar solo la primera de las doce.
--
-- 6. LA CUENTA DESTINO SE GUARDA DOS VECES: el id, para poder unir, y
--    el texto (CUENTA_DESTINO) como fotografía del momento. El
--    proveedor puede cambiar su CLABE el año que entra y el movimiento
--    viejo tiene que seguir diciendo a dónde se mandó el dinero.
--
-- Es seguro volver a correrlo.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Columnas nuevas en pagos_proveedores
-- ---------------------------------------------------------------------
SET @falta_tipo := (SELECT COUNT(*) = 0 FROM information_schema.COLUMNS
                     WHERE TABLE_SCHEMA = DATABASE()
                       AND TABLE_NAME = 'pagos_proveedores' AND COLUMN_NAME = 'TIPO_PAGO');

SET @sql := IF(@falta_tipo,
  'ALTER TABLE pagos_proveedores
     ADD COLUMN TIPO_PAGO        VARCHAR(12) NOT NULL DEFAULT ''UNICO'' AFTER NUMERO_OC,
     ADD COLUMN FECHA_PROGRAMADA DATE        NULL                       AFTER TIPO_PAGO,
     ADD COLUMN FRECUENCIA       VARCHAR(12) NULL                       AFTER FECHA_PROGRAMADA,
     ADD COLUMN NUM_PAGOS        INT         NOT NULL DEFAULT 1         AFTER FRECUENCIA',
  'SELECT 1');
PREPARE st FROM @sql;
EXECUTE st;
DEALLOCATE PREPARE st;

-- ---------------------------------------------------------------------
-- 2. Calendario de pagos
--
-- MONTO se guarda por renglón aunque hoy sea siempre el TOTAL del pago:
-- si mañana se corrige el importe de una sola exhibición, las que ya se
-- pagaron tienen que conservar el suyo.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pagos_proveedores_fechas (
  ID_FECHA         INT AUTO_INCREMENT PRIMARY KEY,
  ID_PAGO          INT NOT NULL,
  NUMERO           INT NOT NULL,
  FECHA_PROGRAMADA DATE NOT NULL,
  MONTO            DECIMAL(12,2) NOT NULL,
  CREATION_DATE    TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_fecha_pago_numero (ID_PAGO, NUMERO),
  KEY idx_fecha_programada (FECHA_PROGRAMADA),
  CONSTRAINT fk_fecha_pago FOREIGN KEY (ID_PAGO)
    REFERENCES pagos_proveedores (ID_PAGO) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ---------------------------------------------------------------------
-- 3. Cuenta destino en el movimiento del banco
-- ---------------------------------------------------------------------
SET @falta_destino := (SELECT COUNT(*) = 0 FROM information_schema.COLUMNS
                        WHERE TABLE_SCHEMA = DATABASE()
                          AND TABLE_NAME = 'banco_movimientos' AND COLUMN_NAME = 'CUENTA_DESTINO');

SET @sql := IF(@falta_destino,
  'ALTER TABLE banco_movimientos
     ADD COLUMN ID_CUENTA_DESTINO INT         NULL AFTER ID_ORIGEN,
     ADD COLUMN CUENTA_DESTINO    VARCHAR(80) NULL AFTER ID_CUENTA_DESTINO',
  'SELECT 1');
PREPARE st FROM @sql;
EXECUTE st;
DEALLOCATE PREPARE st;

-- ---------------------------------------------------------------------
-- 4. Las solicitudes que ya existían
--
-- Son pagos únicos sin fecha programada: nadie se las capturó porque el
-- campo no existía. Se les genera su renglón con la fecha que se pueda
-- deducir (la de pago si ya se pagó, si no la de solicitud) para que el
-- banco las siga viendo. Inventarles una fecha futura sería peor: las
-- pondría a vencer un día que nadie acordó.
-- ---------------------------------------------------------------------
UPDATE pagos_proveedores
   SET TIPO_PAGO = 'UNICO'
 WHERE TIPO_PAGO IS NULL OR TIPO_PAGO = '';

UPDATE pagos_proveedores
   SET FECHA_PROGRAMADA = COALESCE(FECHA_PAGO, DATE(FECHA_SOLICITUD))
 WHERE FECHA_PROGRAMADA IS NULL;

INSERT INTO pagos_proveedores_fechas (ID_PAGO, NUMERO, FECHA_PROGRAMADA, MONTO)
SELECT p.ID_PAGO, 1, p.FECHA_PROGRAMADA, p.TOTAL
  FROM pagos_proveedores p
 WHERE p.FECHA_PROGRAMADA IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM pagos_proveedores_fechas f WHERE f.ID_PAGO = p.ID_PAGO);

-- ---------------------------------------------------------------------
-- Comprobación
-- ---------------------------------------------------------------------
SELECT 'Solicitudes por tipo' AS dato, TIPO_PAGO, COUNT(*) AS n
  FROM pagos_proveedores GROUP BY TIPO_PAGO;

SELECT 'Fechas programadas' AS dato, COUNT(*) AS n FROM pagos_proveedores_fechas;
