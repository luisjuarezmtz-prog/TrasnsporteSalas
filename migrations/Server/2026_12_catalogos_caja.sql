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
-- Es idempotente: se puede correr varias veces sin duplicar nada.
-- =====================================================================

-- ── Marcas de caja ───────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS c_marcas_caja (
  ID_MARCA_CAJA   INT NOT NULL AUTO_INCREMENT,
  MARCA_CAJA_NAME VARCHAR(50) NOT NULL,
  STATUS          TINYINT(1) NOT NULL DEFAULT 1,
  PRIMARY KEY (ID_MARCA_CAJA),
  UNIQUE KEY uq_marca_caja (MARCA_CAJA_NAME)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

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
