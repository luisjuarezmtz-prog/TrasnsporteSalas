-- =====================================================================
-- Migración: Marca, tipo y transmisión de caja pasan a Catálogos
-- Sistema: Transportes Salas
-- Fecha: 2026-12
--
-- EL PROBLEMA
-- Los tres combos del Check de Cajas (Marca de Caja, Tipo de caja y
-- Tipo de Caja (transmisión)) traían sus opciones escritas a mano
-- dentro de public/checkcajas.html. Agregar una marca nueva obligaba a
-- tocar el HTML y volver a desplegar el sistema, cosa que nadie de
-- oficina puede hacer. Este script crea los tres catálogos para que se
-- administren desde la pantalla de Catálogos del Sistema, igual que
-- Bancos o Cedis.
--
-- OJO: EN PRODUCCIÓN YA EXISTÍA c_marcas_caja
-- En julio de 2026 alguien empezó esta misma idea y la dejó a medias:
-- creó c_marcas_caja (columnas `nombre` y `activo`, en latin1) con las
-- mismas seis marcas, y le agregó a `checks` una columna id_marca_caja
-- con llave foránea. Ningún código del sistema llegó a usar ninguna de
-- las dos: el formulario siguió con su lista escrita a mano.
--
-- Este script NO vuelve a crear esa tabla ni la borra: la conserva con
-- sus seis renglones y sus ids, y solo le renombra las columnas a la
-- convención del resto del sistema (STATUS en vez de `activo`), que es
-- lo que espera el administrador genérico de catálogos
-- (routes/catalogosAdmin.js). La llave foránea va sobre el id, que no
-- se toca, así que sigue válida.
--
-- `checks.id_marca_caja` se deja como está: está vacía en todos los
-- renglones y el sistema guarda el texto, no el id (ver abajo). Borrar
-- una columna con llave foránea es irreversible y no hacía falta para
-- esto; si algún día se limpia, va en su propio script.
--
-- LO QUE **NO** CAMBIA
-- La tabla `checks` sigue guardando TEXTO, no el id del catálogo:
--   checks.marca / checks.marca_caja  <- nombre de la marca
--   checks.tipo_caja                  <- 'SECA', 'REFRIGERADA', ...
--   checks.tipo_caja_transmision      <- 'MECÁNICA', ...
-- Se dejó así a propósito. Pasar a ids obligaría a convertir los checks
-- viejos y a tocar el PDF y el correo, y la ganancia sería nula: estos
-- catálogos son listas de palabras, no entidades con datos propios. El
-- efecto práctico es que dar de baja una marca del catálogo deja de
-- ofrecerla en el formulario, pero NO borra ni altera los checks que ya
-- la tenían: siguen mostrándola.
--
-- OJO CON EL LARGO DE LOS NOMBRES
-- El ancho de cada columna de nombre está puesto a propósito igual al
-- de la columna más angosta de `checks` donde ese valor termina:
--   marca         varchar(50)   <- por eso MARCA_CAJA_NAME es varchar(50)
--   marca_caja    varchar(60)      (las dos guardan lo mismo; manda la
--                                   más angosta, si no MySQL truncaría)
--   tipo_caja     varchar(20)   <- TIPO_CAJA_NAME varchar(20)
--   tipo_caja_transmision varchar(40) <- TIPO_TRANSMISION_NAME varchar(40)
-- Si algún día se amplía una de esas columnas, ampliar también la del
-- catálogo; al revés, nunca dejar el catálogo más ancho que `checks`.
--
-- OJO CON LA COLLATION
-- Las tres tablas quedan en utf8mb4_0900_ai_ci, la MISMA, porque el
-- endpoint /api/catalogos-caja las junta con UNION ALL y mezclar
-- collations ahí truena con "Illegal mix of collations".
-- Aparte: en producción la tabla `checks` todavía es latin1. Los
-- acentos del español caben en latin1, así que 'MECÁNICA' viaja bien,
-- pero una marca con un carácter fuera de latin1 se guardaría mal.
-- Convertir `checks` es otra decisión y va en su propio script.
--
-- Es idempotente: se puede correr varias veces sin duplicar nada.
-- =====================================================================

-- ── Marcas de caja ───────────────────────────────────────────────────
-- Si la tabla no existe (desarrollo, o una instalación nueva) nace ya
-- con la forma correcta. Si existe (producción) no se toca aquí: la
-- ajustan los bloques de abajo.
CREATE TABLE IF NOT EXISTS c_marcas_caja (
  ID_MARCA_CAJA   INT NOT NULL AUTO_INCREMENT,
  MARCA_CAJA_NAME VARCHAR(50) NOT NULL,
  STATUS          TINYINT(1) NOT NULL DEFAULT 1,
  PRIMARY KEY (ID_MARCA_CAJA),
  UNIQUE KEY uq_marca_caja (MARCA_CAJA_NAME)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- `nombre` -> MARCA_CAJA_NAME (solo donde siga llamándose `nombre`).
-- El UNIQUE que tenía encima se va con la columna, con su nombre viejo
-- (uq_nombre). No se renombra el índice: cuesta un ALTER más y no lo
-- lee nadie, así que en producción se llama distinto que en una
-- instalación nueva. Si eso estorba algún día, es un RENAME INDEX.
SET @sql = (SELECT IF(
  EXISTS(SELECT 1 FROM information_schema.COLUMNS
          WHERE TABLE_SCHEMA = DATABASE()
            AND TABLE_NAME = 'c_marcas_caja' AND COLUMN_NAME = 'nombre'),
  'ALTER TABLE c_marcas_caja CHANGE nombre MARCA_CAJA_NAME VARCHAR(50) NOT NULL',
  'SELECT 1'));
PREPARE st FROM @sql;
EXECUTE st;
DEALLOCATE PREPARE st;

-- `activo` -> STATUS. El administrador genérico de catálogos lee y
-- escribe STATUS en todas las tablas; sin esto, esta sería la única
-- excepción y habría que meterle un caso especial al código.
SET @sql = (SELECT IF(
  EXISTS(SELECT 1 FROM information_schema.COLUMNS
          WHERE TABLE_SCHEMA = DATABASE()
            AND TABLE_NAME = 'c_marcas_caja' AND COLUMN_NAME = 'activo'),
  'ALTER TABLE c_marcas_caja CHANGE activo STATUS TINYINT(1) NOT NULL DEFAULT 1',
  'SELECT 1'));
PREPARE st FROM @sql;
EXECUTE st;
DEALLOCATE PREPARE st;

-- latin1 -> utf8mb4, para que las tres tablas puedan unirse.
SET @sql = (SELECT IF(
  EXISTS(SELECT 1 FROM information_schema.TABLES
          WHERE TABLE_SCHEMA = DATABASE()
            AND TABLE_NAME = 'c_marcas_caja'
            AND TABLE_COLLATION <> 'utf8mb4_0900_ai_ci'),
  'ALTER TABLE c_marcas_caja CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci',
  'SELECT 1'));
PREPARE st FROM @sql;
EXECUTE st;
DEALLOCATE PREPARE st;

-- ── Tipos de caja ────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS c_tipos_caja (
  ID_TIPO_CAJA   INT NOT NULL AUTO_INCREMENT,
  TIPO_CAJA_NAME VARCHAR(20) NOT NULL,
  STATUS         TINYINT(1) NOT NULL DEFAULT 1,
  PRIMARY KEY (ID_TIPO_CAJA),
  UNIQUE KEY uq_tipo_caja (TIPO_CAJA_NAME)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- ── Tipos de transmisión ─────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS c_tipos_transmision (
  ID_TIPO_TRANSMISION   INT NOT NULL AUTO_INCREMENT,
  TIPO_TRANSMISION_NAME VARCHAR(40) NOT NULL,
  STATUS                TINYINT(1) NOT NULL DEFAULT 1,
  PRIMARY KEY (ID_TIPO_TRANSMISION),
  UNIQUE KEY uq_tipo_transmision (TIPO_TRANSMISION_NAME)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- ── Semilla: exactamente las opciones que ya traía el formulario ─────
-- En producción las seis marcas ya estaban desde julio, así que el
-- INSERT IGNORE no agrega nada y conserva los ids originales.
INSERT IGNORE INTO c_marcas_caja (MARCA_CAJA_NAME, STATUS) VALUES
  ('UTILITY', 1), ('WABASH', 1), ('GREAT DANE', 1),
  ('STOUGHTON', 1), ('HYUNDAI', 1), ('OTRA', 1);

INSERT IGNORE INTO c_tipos_caja (TIPO_CAJA_NAME, STATUS) VALUES
  ('SECA', 1), ('REFRIGERADA', 1), ('OTRA', 1);

INSERT IGNORE INTO c_tipos_transmision (TIPO_TRANSMISION_NAME, STATUS) VALUES
  ('AUTOMÁTICA', 1), ('MECÁNICA', 1), ('AUTOMATIZADA', 1);

-- ── Semilla: rescatar lo que ya esté capturado en los checks ─────────
-- Si algún check guardó un valor que no está en la lista de arriba
-- (porque el HTML cambió en algún momento, o porque se escribió a mano
-- en la base), aquí se da de alta para que el combo lo siga ofreciendo
-- y no se vea en blanco al abrir ese check para editarlo. El LEFT es
-- por si el valor excede el ancho de la columna del catálogo.
INSERT IGNORE INTO c_marcas_caja (MARCA_CAJA_NAME, STATUS)
SELECT DISTINCT LEFT(TRIM(v), 50), 1 FROM (
  SELECT marca AS v FROM checks
  UNION SELECT marca_caja FROM checks
) t WHERE v IS NOT NULL AND TRIM(v) <> '';

INSERT IGNORE INTO c_tipos_caja (TIPO_CAJA_NAME, STATUS)
SELECT DISTINCT LEFT(TRIM(tipo_caja), 20), 1 FROM checks
WHERE tipo_caja IS NOT NULL AND TRIM(tipo_caja) <> '';

INSERT IGNORE INTO c_tipos_transmision (TIPO_TRANSMISION_NAME, STATUS)
SELECT DISTINCT LEFT(TRIM(tipo_caja_transmision), 40), 1 FROM checks
WHERE tipo_caja_transmision IS NOT NULL AND TRIM(tipo_caja_transmision) <> '';
