-- =====================================================================
-- Migración: Sesiones de servidor (autenticación real de la API)
-- Sistema: Transportes Salas
-- Fecha: 2026-12
--
-- Hasta ahora la API no tenía autenticación: /api/empleados, /api/usuarios
-- y el resto de los 211 endpoints respondían a cualquiera que supiera la
-- URL, sin iniciar sesión. El login existía, pero solo guardaba el usuario
-- y el rol en localStorage del navegador, que el propio usuario puede
-- editar. El servidor nunca se enteraba de quién llamaba.
--
-- DECISIONES DE DISEÑO
--
-- 1. SESIÓN EN BASE DE DATOS, NO JWT. Un JWT firmado no se puede revocar:
--    si dan de baja a un usuario, su token seguiría sirviendo hasta que
--    expirara. Con la sesión en tabla, dar de baja o cambiar el rol tiene
--    efecto en la siguiente petición. También sobrevive a los reinicios
--    del servidor, cosa que una sesión en memoria no haría (cada
--    despliegue sacaría a todos).
--
-- 2. SE GUARDA EL HASH DEL TOKEN, NO EL TOKEN. Si alguien llegara a leer
--    esta tabla no podría suplantar a nadie: del hash no se regresa al
--    token. Es el mismo criterio que con las contraseñas.
--
-- 3. SE GUARDA ID_ROLE EN LA SESIÓN pero NO se confía en él para los
--    permisos: se relee de dw_employees en cada petición. La copia aquí
--    es solo para diagnóstico. Así, cambiarle el rol a alguien aplica de
--    inmediato y no al volver a entrar.
--
-- 4. EXPIRACIÓN DESLIZANTE DE 12 HORAS. Cubre una jornada completa sin
--    pedir contraseña otra vez, y una sesión olvidada en una máquina
--    compartida se cierra sola al día siguiente.
--
-- Es seguro volver a correrlo.
-- =====================================================================

CREATE TABLE IF NOT EXISTS sesiones (
  ID_SESION     INT AUTO_INCREMENT PRIMARY KEY,
  TOKEN_HASH    CHAR(64)    NOT NULL,
  ID_USER       INT         NOT NULL,
  USERNAME      VARCHAR(50) NOT NULL,
  ID_ROLE       INT         NULL,
  CREATION_DATE DATETIME    NOT NULL,
  LAST_SEEN     DATETIME    NOT NULL,
  EXPIRES_AT    DATETIME    NOT NULL,
  IP            VARCHAR(45) NULL,
  USER_AGENT    VARCHAR(255) NULL,
  UNIQUE KEY uq_sesion_token (TOKEN_HASH),
  KEY idx_sesion_user (ID_USER),
  KEY idx_sesion_expira (EXPIRES_AT)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ---------------------------------------------------------------------
-- Comprobación
-- ---------------------------------------------------------------------
SELECT 'Sesiones activas' AS dato, COUNT(*) AS total
  FROM sesiones WHERE EXPIRES_AT > NOW();
