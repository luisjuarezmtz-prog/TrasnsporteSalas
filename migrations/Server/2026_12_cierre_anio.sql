-- =====================================================================
-- Migración: Cierre de año de caja de ahorro y préstamos
-- Sistema: Transportes Salas
-- Fecha: 2026-12
--
-- Al terminar el año, la caja de ahorro de cada persona paga lo que deba
-- de préstamos y el año nuevo arranca limpio. Hasta ahora eso se hacía a
-- mano, préstamo por préstamo, sin que quedara constancia de cómo se
-- resolvió cada caso.
--
-- DECISIONES DE DISEÑO
--
-- 1. EL CIERRE SE GUARDA COMO UN HECHO, NO COMO UN CÁLCULO. Queda un
--    renglón por persona con lo que tenía en la caja, lo que debía, lo
--    que se le aplicó y qué se decidió con el resto. Dentro de seis
--    meses, cuando alguien pregunte por qué su préstamo cambió de folio,
--    la respuesta está aquí y no hay que reconstruirla.
--
-- 2. UN AÑO SOLO SE CIERRA UNA VEZ, Y LO IMPONE LA BASE. La llave única
--    (ANIO, AMBITO) es lo que de verdad impide cerrar dos veces. Una
--    validación en el código se la salta cualquiera que le dé doble clic
--    al botón mientras la primera petición sigue en vuelo; una llave
--    única no.
--
-- 3. SE SEPARA EMPLEADOS DE PERSONAL EXTERNO. No son lo mismo: la caja
--    del empleado es un monto capturado, la del externo se acumula por
--    abonos, y los préstamos de externos devengan intereses que hay que
--    liquidar antes de abonar. Cerrarlos juntos obligaría a mezclar dos
--    reglas distintas en una sola pantalla. Por eso el ámbito va en la
--    llave: cada uno se cierra por su lado.
--
-- 4. LA DECISIÓN DE CADA PERSONA SE GUARDA. Lo pidió así el cliente:
--    cuando la caja no alcanza, quien cierra decide caso por caso si la
--    deuda pasa al año nuevo como préstamo, si el préstamo viejo se
--    queda abierto, o si se cierra aunque quede debiendo. Guardar solo
--    el resultado perdería el porqué.
--
--    Esa tercera opción es la única que hace que la empresa deje de
--    cobrar un saldo, por eso tiene su propio total (TOTAL_CONDONADO) y
--    no se mezcla con lo arrastrado: son cosas distintas y a fin de año
--    alguien va a preguntar cuánto se perdonó.
--
-- 5. NO SE BORRA NI SE PONE EN CERO LA CAJA DEL AÑO QUE SE CIERRA. Es el
--    registro de lo que esa persona ahorró ese año. El cierre crea la
--    caja del año siguiente; la vieja se queda como historia.
--
-- 6. MONTOS EN PESOS ENTEROS. Es lo que ya usan reg_prestamos,
--    abono_prestamos y caja_ahorro. Guardar centavos aquí obligaría a
--    convertir en cada suma contra esas tablas, que es justo donde se
--    cuelan los errores de un peso.
--
-- Es seguro volver a correrlo.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Encabezado: un cierre por año y ámbito
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS cierre_anio (
  ID_CIERRE        INT AUTO_INCREMENT PRIMARY KEY,
  ANIO             INT         NOT NULL,
  -- EMPLEADOS | EXTERNOS
  AMBITO           VARCHAR(20) NOT NULL,
  USUARIO          VARCHAR(50) NULL,
  FECHA_CIERRE     DATETIME    NOT NULL,
  TOTAL_PERSONAS   INT         NOT NULL DEFAULT 0,
  TOTAL_CAJA       INT         NOT NULL DEFAULT 0,
  TOTAL_DEUDA      INT         NOT NULL DEFAULT 0,
  TOTAL_APLICADO   INT         NOT NULL DEFAULT 0,
  TOTAL_ARRASTRADO INT         NOT NULL DEFAULT 0,
  TOTAL_CONDONADO  INT         NOT NULL DEFAULT 0,
  TOTAL_ENTREGADO  INT         NOT NULL DEFAULT 0,
  -- Esta llave es la que de verdad impide cerrar el mismo año dos veces.
  UNIQUE KEY uq_cierre_anio_ambito (ANIO, AMBITO)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- La columna llegó después de la primera versión de este archivo: en la
-- base donde la tabla ya existe hay que agregarla aparte.
SET @falta := (SELECT COUNT(*) = 0 FROM information_schema.COLUMNS
                WHERE TABLE_SCHEMA = DATABASE()
                  AND TABLE_NAME = 'cierre_anio' AND COLUMN_NAME = 'TOTAL_CONDONADO');

SET @sql := IF(@falta,
  'ALTER TABLE cierre_anio ADD COLUMN TOTAL_CONDONADO INT NOT NULL DEFAULT 0 AFTER TOTAL_ARRASTRADO',
  'SELECT 1');
PREPARE st FROM @sql;
EXECUTE st;
DEALLOCATE PREPARE st;

-- ---------------------------------------------------------------------
-- 2. Detalle: qué pasó con cada persona
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS cierre_anio_detalle (
  ID_DETALLE         INT AUTO_INCREMENT PRIMARY KEY,
  ID_CIERRE          INT          NOT NULL,
  ID_PERSONA         INT          NOT NULL,
  -- El nombre se congela: si mañana cambia o se da de baja, el cierre
  -- sigue diciendo a quién se le aplicó qué.
  NOMBRE             VARCHAR(160) NULL,
  CAJA               INT          NOT NULL DEFAULT 0,
  DEUDA              INT          NOT NULL DEFAULT 0,
  APLICADO           INT          NOT NULL DEFAULT 0,
  SOBRANTE           INT          NOT NULL DEFAULT 0,
  FALTANTE           INT          NOT NULL DEFAULT 0,
  -- ARRASTRAR (pasa al año nuevo como préstamo) | DEJAR (el viejo sigue
  -- abierto) | CERRAR (se cierra el préstamo aunque quede debiendo: la
  -- empresa deja de cobrar ese saldo)
  ACCION_DEUDA       VARCHAR(20)  NULL,
  -- ENTREGAR (se le devuelve) | NUEVA_CAJA (arranca su caja del año nuevo)
  ACCION_SOBRANTE    VARCHAR(20)  NULL,
  ID_PRESTAMO_ORIGEN INT          NULL,
  ID_PRESTAMO_NUEVO  INT          NULL,
  ID_CAJA_NUEVA      INT          NULL,
  KEY idx_cierre_detalle (ID_CIERRE),
  CONSTRAINT fk_cierre_detalle FOREIGN KEY (ID_CIERRE)
    REFERENCES cierre_anio (ID_CIERRE) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ---------------------------------------------------------------------
-- 3. Permisos: módulo propio, como lo pidió el cliente
-- ---------------------------------------------------------------------
INSERT IGNORE INTO c_system_modules (MODULE_KEY, MODULE_LABEL, ORDEN)
SELECT 'grupo-cierre', 'Cierre de Año', COALESCE(MAX(ORDEN), 0) + 1 FROM c_system_modules;

INSERT IGNORE INTO c_system_submodules (ID_MODULE, SUBMODULE_KEY, SUBMODULE_LABEL, ORDEN)
SELECT m.ID_MODULE, 'cierreanio', 'Cierre de Año', 1
  FROM c_system_modules m WHERE m.MODULE_KEY = 'grupo-cierre';

-- Módulo nuevo = nadie lo ve todavía. El resto del sistema abre por
-- omisión (COALESCE(CAN_VIEW, 1) = 1), así que sin estos renglones el
-- cierre de año le aparecería de golpe a todos los roles, incluido el
-- auxiliar. Se le da explícitamente a quien ya puede ver Nómina, que es
-- la misma gente que hoy decide sobre préstamos y caja de ahorro.
INSERT IGNORE INTO role_module_permissions (ID_ROLE, ID_MODULE, CAN_VIEW)
SELECT r.ID_ROLE, m.ID_MODULE, 0
  FROM c_roles r
 CROSS JOIN c_system_modules m
 WHERE m.MODULE_KEY = 'grupo-cierre';

UPDATE role_module_permissions p
 INNER JOIN c_system_modules m ON m.ID_MODULE = p.ID_MODULE
   SET p.CAN_VIEW = 1
 WHERE m.MODULE_KEY = 'grupo-cierre'
   AND p.ID_ROLE IN (
       SELECT ID_ROLE FROM (
         SELECT rp.ID_ROLE
           FROM role_module_permissions rp
          INNER JOIN c_system_modules mm ON mm.ID_MODULE = rp.ID_MODULE
          WHERE mm.MODULE_KEY = 'grupo-nomina' AND rp.CAN_VIEW = 1
       ) AS con_nomina);

-- ---------------------------------------------------------------------
-- Comprobación
-- ---------------------------------------------------------------------
SELECT 'Cierres registrados' AS dato, COUNT(*) AS total FROM cierre_anio
UNION ALL
SELECT 'Modulo de cierre dado de alta', COUNT(*) FROM c_system_modules WHERE MODULE_KEY = 'grupo-cierre'
UNION ALL
SELECT 'Roles que pueden ver el cierre', COUNT(*)
  FROM role_module_permissions p
 INNER JOIN c_system_modules m ON m.ID_MODULE = p.ID_MODULE
 WHERE m.MODULE_KEY = 'grupo-cierre' AND p.CAN_VIEW = 1;
