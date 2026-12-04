-- =====================================================================
-- Migración: Pago a Proveedores
-- Sistema: Transportes Salas
-- Fecha: 2026-12
--
-- Los pagos a proveedores se venían pidiendo por fuera del sistema
-- (correo, WhatsApp, papel), así que no había manera de saber qué se
-- pidió, quién lo autorizó ni si ya se pagó. Este módulo lo registra.
--
-- DECISIONES DE DISEÑO
--
-- 1. El proveedor NO se captura a mano: se toma del catálogo que ya
--    existe (tabla proveedores). Sin proveedor dado de alta no se puede
--    solicitar un pago, igual que en seguros de tráiler.
--
-- 2. La ORDEN DE COMPRA aquí es un ANEXO, no un documento que el
--    sistema genere. Es distinto a Mantenimientos, donde la orden de
--    compra ES el paso de autorización y el sistema emite el folio.
--    Aquí la orden ya existe fuera y solo se adjunta, así que se guarda
--    como archivo más su número. Lo que sí emite el sistema es el folio
--    de la SOLICITUD (SP-00001), para poder referirse a ella.
--
-- 3. No se puede autorizar un pago sin la orden de compra anexa. Esa es
--    la razón de ser del anexo: quien autoriza tiene que poder verla.
--
-- 4. Ciclo de vida, con un paso por persona distinta:
--
--       SOLICITADA ──> AUTORIZADA ──> PAGADA
--            │              │
--            ├──> RECHAZADA │
--            └──> CANCELADA <┘
--
--    RECHAZADA, PAGADA y CANCELADA son finales. Un pago ya hecho no
--    puede regresar a solicitado ni saltarse la autorización; eso se
--    cuida en routes/pagosProveedores.js con una tabla de transiciones.
--
-- 5. Quién autoriza se controla con el permiso del submódulo
--    'autorizarpagos' en Usuarios y Roles, que es una pantalla aparte:
--    si un rol no lo ve, no puede autorizar aunque sí pueda solicitar.
--    Es el mismo arreglo que ya usa Nómina (generar / autorizar).
--
-- 6. Los dos submódulos cuelgan de Cuentas por Cobrar porque ahí vive
--    el catálogo de Proveedores. Si más adelante se quiere un grupo
--    propio de Cuentas por Pagar, basta mover las dos filas de
--    c_system_submodules a otro ID_MODULE.
--
-- Es seguro volver a correrlo.
-- =====================================================================

CREATE TABLE IF NOT EXISTS pagos_proveedores (
  ID_PAGO                  INT AUTO_INCREMENT PRIMARY KEY,
  FOLIO                    VARCHAR(20) NOT NULL,
  ID_PROVEEDOR             INT NOT NULL,
  MONTO                    DECIMAL(12,2) NOT NULL,
  DESCRIPCION              VARCHAR(255) NOT NULL,

  -- Anexo de la orden de compra
  NUMERO_OC                VARCHAR(50)  NULL,
  OC_FILE_PATH             VARCHAR(255) NULL,
  OC_FILE_NAME             VARCHAR(255) NULL,

  ESTATUS                  VARCHAR(20) NOT NULL DEFAULT 'SOLICITADA',

  SOLICITADA_POR           VARCHAR(30)  NULL,
  FECHA_SOLICITUD          TIMESTAMP DEFAULT CURRENT_TIMESTAMP,

  AUTORIZADA_POR           VARCHAR(30)  NULL,
  FECHA_AUTORIZACION       DATETIME     NULL,
  COMENTARIO_AUTORIZACION  VARCHAR(255) NULL,

  -- Registro del pago
  PAGADA_POR               VARCHAR(30)  NULL,
  FECHA_PAGO               DATE         NULL,
  REFERENCIA_PAGO          VARCHAR(100) NULL,
  PAGO_FILE_PATH           VARCHAR(255) NULL,
  PAGO_FILE_NAME           VARCHAR(255) NULL,

  UPDATE_DATE              TIMESTAMP NULL DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP,

  UNIQUE KEY uq_pago_folio (FOLIO),
  KEY idx_pago_proveedor (ID_PROVEEDOR),
  KEY idx_pago_estatus (ESTATUS),
  KEY idx_pago_fecha (FECHA_SOLICITUD),
  FOREIGN KEY (ID_PROVEEDOR) REFERENCES proveedores(ID_PROVEEDOR)
);

-- Submódulos ------------------------------------------------------------
-- Van después de Proveedores (ORDEN 30), que es el catálogo del que se
-- alimentan.
INSERT IGNORE INTO c_system_submodules (ID_MODULE, SUBMODULE_KEY, SUBMODULE_LABEL, ORDEN)
SELECT ID_MODULE, 'pagosproveedores', 'Pago a Proveedores', 40
  FROM c_system_modules WHERE MODULE_KEY = 'grupo-cxc';

INSERT IGNORE INTO c_system_submodules (ID_MODULE, SUBMODULE_KEY, SUBMODULE_LABEL, ORDEN)
SELECT ID_MODULE, 'autorizarpagos', 'Autorización de Pagos', 50
  FROM c_system_modules WHERE MODULE_KEY = 'grupo-cxc';

-- Los roles que ya ven Cuentas por Cobrar heredan los dos submódulos.
-- Si la autorización debe quedar en menos manos, se quita 'autorizarpagos'
-- a los roles que correspondan desde Usuarios y Roles.
INSERT IGNORE INTO role_submodule_permissions (ID_ROLE, ID_SUBMODULE, CAN_VIEW)
SELECT rmp.ID_ROLE, s.ID_SUBMODULE, 1
  FROM c_system_submodules s
  INNER JOIN c_system_modules m ON m.ID_MODULE = s.ID_MODULE
  INNER JOIN role_module_permissions rmp ON rmp.ID_MODULE = m.ID_MODULE AND rmp.CAN_VIEW = 1
 WHERE s.SUBMODULE_KEY IN ('pagosproveedores', 'autorizarpagos');
