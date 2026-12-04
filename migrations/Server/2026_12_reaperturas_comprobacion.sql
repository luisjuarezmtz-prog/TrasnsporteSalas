-- =====================================================================
-- Migración: Solicitudes de reapertura de comprobaciones
-- Sistema: Transportes Salas
-- Fecha: 2026-12
--
-- Reabrir una comprobación cerrada era inmediato: cualquiera con acceso
-- al módulo podía reabrirla y volver a mover montos y comprobantes de
-- algo que ya se había dado por bueno. Ahora se pide y alguien más
-- autoriza.
--
-- Flujo:
--   SOLICITADA -> AUTORIZADA (la comprobación vuelve a ABIERTA)
--              -> RECHAZADA  (se queda CERRADA)
--
-- Solo puede haber UNA solicitud pendiente por comprobación a la vez;
-- eso se cuida en routes/comprobacionGastos.js, porque un índice único
-- no serviría: sí deben poder existir varias ya resueltas.
--
-- Quién autoriza se controla con el permiso del submódulo
-- 'solicitudesreapertura' en Usuarios y Roles: si un rol no lo ve, no
-- puede autorizar.
--
-- Es seguro volver a correrlo.
-- =====================================================================

CREATE TABLE IF NOT EXISTS comprobacion_reaperturas (
  ID_SOLICITUD        INT AUTO_INCREMENT PRIMARY KEY,
  ID_COMPROBACION     INT NOT NULL,
  MOTIVO              TEXT NOT NULL,
  ESTATUS             VARCHAR(15) NOT NULL DEFAULT 'PENDIENTE',
  SOLICITADA_POR      VARCHAR(30),
  FECHA_SOLICITUD     TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  RESUELTA_POR        VARCHAR(30),
  FECHA_RESOLUCION    DATETIME NULL,
  COMENTARIO          VARCHAR(255),
  KEY idx_reapertura_comprobacion (ID_COMPROBACION),
  KEY idx_reapertura_estatus (ESTATUS),
  FOREIGN KEY (ID_COMPROBACION) REFERENCES comprobacion_gastos(ID_COMPROBACION) ON DELETE CASCADE
);

-- Submódulo dentro del grupo que ya existe ------------------------------
INSERT IGNORE INTO c_system_submodules (ID_MODULE, SUBMODULE_KEY, SUBMODULE_LABEL, ORDEN)
SELECT ID_MODULE, 'solicitudesreapertura', 'Solicitudes de Reapertura', 20
  FROM c_system_modules WHERE MODULE_KEY = 'grupo-comprobacion';

INSERT IGNORE INTO role_submodule_permissions (ID_ROLE, ID_SUBMODULE, CAN_VIEW)
SELECT rmp.ID_ROLE, s.ID_SUBMODULE, 1
  FROM c_system_submodules s
  INNER JOIN c_system_modules m ON m.ID_MODULE = s.ID_MODULE
  INNER JOIN role_module_permissions rmp ON rmp.ID_MODULE = m.ID_MODULE AND rmp.CAN_VIEW = 1
 WHERE s.SUBMODULE_KEY = 'solicitudesreapertura';
