-- =====================================================================
-- Migración: Vacaciones
-- Sistema: Transportes Salas
-- Fecha: 2026-12
--
-- Antes no había nada de vacaciones: ni fecha de ingreso del empleado,
-- ni días que le tocan, ni registro de quién pidió y quién autorizó.
-- Esto agrega las tres piezas.
--
-- DECISIONES DE DISEÑO
--
-- 1. FECHA_INGRESO VA EN employees, NO EN UNA TABLA APARTE. Es un dato
--    del empleado, uno solo, que no cambia. Se queda NULL en los 27
--    empleados que ya existen porque el sistema nunca lo pidió: no se
--    puede inventar. Mientras esté vacía, el empleado aparece en la
--    pantalla de vacaciones marcado como "falta fecha de ingreso" en
--    lugar de desaparecer, que es como se entera Recursos Humanos de
--    cuáles les falta capturar.
--
-- 2. LOS DÍAS SON UNA TABLA, NO UNA FÓRMULA EN EL CÓDIGO. La empresa
--    tiene su propio esquema de días por antigüedad y lo puede cambiar.
--    Si estuviera escrito en el código, cada cambio sería un despliegue.
--    Así se edita desde la pantalla.
--
-- 3. LA TABLA GUARDA "DESDE QUÉ AÑO", NO UN RENGLÓN POR AÑO. Para
--    saber cuántos días le tocan a alguien se busca el renglón más alto
--    cuyo ANIOS_DESDE no pase su antigüedad. Así "del año 21 en
--    adelante, 28 días" es un solo renglón y no ocho repetidos.
--
--    Se siembra con la tabla de la Ley Federal del Trabajo (reforma de
--    2023) para que no arranque vacía. Es el mínimo legal: si la tabla
--    de la empresa da más, se edita y ya; si diera menos, la ley manda.
--
-- 4. LOS DÍAS SE CARGAN AL AÑO DE SERVICIO, NO AL AÑO CALENDARIO. Las
--    vacaciones se ganan al cumplir años de trabajo, no cada primero de
--    enero. Si se cargaran al calendario, quien entró en octubre
--    estrenaría periodo completo en enero con tres meses de antigüedad.
--    Por eso cada solicitud guarda ANIO_SERVICIO: a qué periodo del
--    empleado se le descuentan esos días.
--
-- 5. EL ESTATUS DISTINGUE RECHAZADA DE CANCELADA. Rechazada la negó
--    quien autoriza; cancelada la retiró quien la pidió. Borrar el
--    renglón perdería esa diferencia, que es justo lo que se pregunta
--    cuando alguien reclama.
--
-- 6. SOLO LAS AUTORIZADAS DESCUENTAN SALDO. Una solicitud pendiente no
--    baja los días disponibles; se muestra aparte como "por autorizar"
--    para que quien autoriza vea ambas cosas y decida.
--
-- Es seguro volver a correrlo.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Fecha de ingreso del empleado
-- ---------------------------------------------------------------------
SET @falta := (SELECT COUNT(*) = 0 FROM information_schema.COLUMNS
                WHERE TABLE_SCHEMA = DATABASE()
                  AND TABLE_NAME = 'employees' AND COLUMN_NAME = 'FECHA_INGRESO');

SET @sql := IF(@falta,
  'ALTER TABLE employees ADD COLUMN FECHA_INGRESO DATE NULL AFTER BIRTHDAY',
  'SELECT 1');
PREPARE st FROM @sql;
EXECUTE st;
DEALLOCATE PREPARE st;

-- ---------------------------------------------------------------------
-- 2. Días de vacaciones por antigüedad (editable)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS c_vacaciones_dias (
  ID_VACACIONES_DIAS INT AUTO_INCREMENT PRIMARY KEY,
  ANIOS_DESDE        INT NOT NULL,
  DIAS               INT NOT NULL,
  UNIQUE KEY uq_vacaciones_anios (ANIOS_DESDE)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Tabla de la LFT vigente. INSERT IGNORE: si alguien ya ajustó un
-- renglón a lo de la empresa, correr esto otra vez no se lo pisa.
INSERT IGNORE INTO c_vacaciones_dias (ANIOS_DESDE, DIAS) VALUES
  (1, 12), (2, 14), (3, 16), (4, 18), (5, 20),
  (6, 22), (11, 24), (16, 26), (21, 28), (26, 30), (31, 32);

-- ---------------------------------------------------------------------
-- 3. Solicitudes de vacaciones
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS vacaciones (
  ID_VACACION        INT AUTO_INCREMENT PRIMARY KEY,
  ID_EMPLOYEE        INT          NOT NULL,
  ANIO_SERVICIO      INT          NOT NULL,
  FECHA_INICIO       DATE         NOT NULL,
  FECHA_FIN          DATE         NOT NULL,
  DIAS               INT          NOT NULL,
  MOTIVO             VARCHAR(255) NULL,
  -- 0 pendiente | 1 autorizada | 2 rechazada | 3 cancelada
  ESTATUS            TINYINT      NOT NULL DEFAULT 0,
  USUARIO_SOLICITA   VARCHAR(50)  NULL,
  FECHA_SOLICITUD    DATETIME     NOT NULL,
  USUARIO_AUTORIZA   VARCHAR(50)  NULL,
  FECHA_AUTORIZACION DATETIME     NULL,
  COMENTARIO         VARCHAR(255) NULL,
  KEY idx_vac_empleado (ID_EMPLOYEE, ANIO_SERVICIO),
  KEY idx_vac_estatus (ESTATUS)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ---------------------------------------------------------------------
-- 4. Permisos: el submódulo cuelga de Empleados
-- ---------------------------------------------------------------------
INSERT IGNORE INTO c_system_submodules (ID_MODULE, SUBMODULE_KEY, SUBMODULE_LABEL, ORDEN)
SELECT m.ID_MODULE, 'vacaciones', 'Vacaciones',
       COALESCE((SELECT MAX(s.ORDEN) FROM c_system_submodules s WHERE s.ID_MODULE = m.ID_MODULE), 0) + 1
  FROM c_system_modules m WHERE m.MODULE_KEY = 'grupo-empleados';

INSERT IGNORE INTO c_system_submodules (ID_MODULE, SUBMODULE_KEY, SUBMODULE_LABEL, ORDEN)
SELECT m.ID_MODULE, 'autorizarvacaciones', 'Autorización Vacaciones',
       COALESCE((SELECT MAX(s.ORDEN) FROM c_system_submodules s WHERE s.ID_MODULE = m.ID_MODULE), 0) + 1
  FROM c_system_modules m WHERE m.MODULE_KEY = 'grupo-empleados';

-- ---------------------------------------------------------------------
-- Comprobación
-- ---------------------------------------------------------------------
SELECT 'Empleados activos sin fecha de ingreso' AS dato, COUNT(*) AS total
  FROM employees WHERE STATUS = 1 AND FECHA_INGRESO IS NULL
UNION ALL
SELECT 'Renglones en la tabla de días', COUNT(*) FROM c_vacaciones_dias
UNION ALL
SELECT 'Solicitudes de vacaciones', COUNT(*) FROM vacaciones
UNION ALL
SELECT 'Submódulos de vacaciones dados de alta', COUNT(*)
  FROM c_system_submodules WHERE SUBMODULE_KEY IN ('vacaciones','autorizarvacaciones');
