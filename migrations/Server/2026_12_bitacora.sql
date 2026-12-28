-- =====================================================================
-- Migración: Bitácora de movimientos y su aviso diario por correo
-- Sistema: Transportes Salas
-- Fecha: 2026-12
--
-- QUÉ RESUELVE
-- Hasta ahora el sistema no dejaba rastro de quién hizo qué. Si una
-- nómina aparecía modificada o un pago cambiaba de monto, no había
-- dónde mirar. Esto registra cada movimiento que escribe en la base
-- (altas, cambios, bajas) más los inicios de sesión, y manda un correo
-- diario con lo que pasó en el día.
--
-- DE DÓNDE SALE EL MÓDULO
-- No se marca pantalla por pantalla. middleware/permisos.js ya tiene
-- declarado cada endpoint con el módulo del menú al que pertenece, y la
-- bitácora lee esa misma tabla. Por eso un endpoint nuevo queda
-- registrado solo, sin que nadie tenga que acordarse: si alguien lo
-- declara en permisos (y si no lo declara, no funciona), la bitácora ya
-- sabe de qué módulo es.
--
-- LA HORA Y EL DÍA SON DE MÉXICO, NO DEL SERVIDOR
-- El servidor de producción corre en UTC; México va seis horas atrás.
-- Si "el día en curso" se calculara con el reloj del servidor, el
-- correo de las 8 de la noche saldría con los movimientos partidos
-- entre dos días. Por eso FECHA_HORA se guarda con el reloj de la base
-- (sea cual sea) y toda la cuenta de días y horas se hace corrigiendo
-- ese desfase; ver utils/bitacora.js, que lo mide solo comparando
-- NOW() contra UTC_TIMESTAMP(). Así el mismo código da lo correcto en
-- producción (UTC) y en desarrollo (ya en hora local).
--
-- CÓMO SE DISPARA EL CORREO
-- Con el cron de Hostinger, igual que el aviso de vencimientos: un
-- temporizador dentro del proceso no sobrevive a los reinicios del App
-- Manager. Como la hora tiene que poder cambiarse desde la pantalla de
-- administración y el cron no se entera de eso, el cron corre cada diez
-- minutos y el script decide si ya toca y si ya se mandó hoy. De ahí
-- bitacora_envios: es lo que impide que se mande dos veces y lo que
-- permite recuperar un día que se haya perdido por un apagón.
--
-- Es idempotente: se puede correr varias veces sin duplicar nada.
-- =====================================================================

-- ── El registro de movimientos ───────────────────────────────────────
-- USUARIO se guarda como texto además del id a propósito: si mañana
-- dan de baja a esa persona, la bitácora tiene que seguir diciendo
-- quién hizo el movimiento. Una bitácora que se borra sola con el
-- usuario no sirve de bitácora.
CREATE TABLE IF NOT EXISTS bitacora (
  ID_BITACORA BIGINT NOT NULL AUTO_INCREMENT,
  FECHA_HORA  DATETIME NOT NULL,
  ID_USER     INT NULL,
  USUARIO     VARCHAR(60) NULL,
  MODULO      VARCHAR(40) NULL,
  -- ALTA / CAMBIO / BAJA / ACCESO. Sale del método HTTP, así que es
  -- una aproximación: hay POST que no dan de alta nada (mandar un
  -- correo, autorizar). Lo que de verdad dice qué pasó es DESCRIPCION.
  ACCION      VARCHAR(12) NOT NULL,
  METODO      VARCHAR(8) NOT NULL,
  RUTA        VARCHAR(180) NOT NULL,
  DESCRIPCION VARCHAR(180) NULL,
  REFERENCIA  VARCHAR(80) NULL,
  ESTADO_HTTP SMALLINT NULL,
  IP          VARCHAR(45) NULL,
  PRIMARY KEY (ID_BITACORA),
  KEY idx_bitacora_fecha (FECHA_HORA),
  KEY idx_bitacora_modulo (MODULO, FECHA_HORA)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- ── Configuración del sistema (clave/valor) ──────────────────────────
-- Genérica a propósito: hoy la usa la bitácora, pero cualquier ajuste
-- que deba poder cambiarse sin redesplegar cabe aquí sin otra tabla.
CREATE TABLE IF NOT EXISTS configuracion (
  CLAVE           VARCHAR(60) NOT NULL,
  VALOR           VARCHAR(255) NOT NULL,
  DESCRIPCION     VARCHAR(255) NULL,
  ACTUALIZADO_EN  DATETIME NULL,
  ACTUALIZADO_POR VARCHAR(60) NULL,
  PRIMARY KEY (CLAVE)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- ── Qué día ya se mandó ──────────────────────────────────────────────
-- FECHA es el día de MÉXICO al que corresponde el reporte, no el día
-- del servidor. Es la llave primaria: así, aunque el cron corra seis
-- veces por hora, el correo del día sale una sola vez.
CREATE TABLE IF NOT EXISTS bitacora_envios (
  FECHA         DATE NOT NULL,
  ENVIADO_EN    DATETIME NOT NULL,
  MOVIMIENTOS   INT NOT NULL DEFAULT 0,
  DESTINATARIOS VARCHAR(255) NULL,
  PRIMARY KEY (FECHA)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- ── Valores iniciales ────────────────────────────────────────────────
-- El destinatario es el mismo al que ya llegan los avisos de nómina.
-- La hora se guarda en formato HH:MM de 24 horas, en hora de México.
INSERT IGNORE INTO configuracion (CLAVE, VALOR, DESCRIPCION, ACTUALIZADO_EN) VALUES
  ('bitacora_activo', '1',
   'Manda (1) o no (0) el correo diario de la bitacora.', NOW()),
  ('bitacora_hora', '20:00',
   'Hora de Mexico a la que sale el correo diario, en formato HH:MM.', NOW()),
  ('bitacora_destinatarios', 'admintransportesalas@gmail.com',
   'Correos que reciben el aviso diario, separados por coma.', NOW()),
  ('bitacora_meses_retencion', '24',
   'Meses de movimientos que se conservan. 0 = no borrar nunca.', NOW());
