-- =====================================================================
-- Migración: Comprobación de Gastos del Viaje
-- Sistema: Transportes Salas
-- Fecha: 2026-12
--
-- El gasto de un viaje (purchases_orders.COST_EXPENSES) se entrega al
-- chofer repartido en tres rubros, y después hay que comprobar en qué
-- se gastó. Hasta ahora eso no se registraba en ninguna parte: el viaje
-- solo tenía el monto total.
--
-- DECISIONES DE DISEÑO
--
-- 1. MONTO_GASTOS se COPIA del viaje al abrir la comprobación, no se
--    lee en vivo. Si alguien corrige el gasto del viaje después, la
--    comprobación ya firmada no debe cambiar sola por debajo; el
--    desfase se ve y se decide a mano.
--
-- 2. Los rubros van en renglones y no en columnas, porque cada uno
--    carga su propio comprobante de depósito y su propia fecha. Son
--    tres fijos (TARJETA_INTERNA, TARJETA_PERSONAL, EFECTIVO), con
--    UNIQUE para que no se dupliquen dentro de una comprobación.
--
-- 3. SOLO SE COMPRUEBA TARJETA_PERSONAL + EFECTIVO. La tarjeta interna
--    es de la empresa y se controla por su propio estado de cuenta, así
--    que exigirle al chofer que la compruebe sería pedirle dos veces lo
--    mismo. Por eso el monto a comprobar se calcula sin ella.
--
-- 4. La comprobación del chofer es una LISTA de renglones: puede ir
--    comprobando en varias exhibiciones hasta cubrir el monto, cada una
--    con su comprobante.
--
-- Es seguro volver a correrlo.
-- =====================================================================

-- 1) Encabezado: una comprobación por viaje -----------------------------
CREATE TABLE IF NOT EXISTS comprobacion_gastos (
  ID_COMPROBACION    INT AUTO_INCREMENT PRIMARY KEY,
  ID_PURCHASE_ORDER  INT NOT NULL,
  ID_EMPLOYEE        INT NULL,
  MONTO_GASTOS       DECIMAL(12,2) NOT NULL DEFAULT 0,
  ESTATUS            VARCHAR(20) NOT NULL DEFAULT 'ABIERTA',
  OBSERVACIONES      TEXT,
  USUARIO            VARCHAR(30),
  CREATION_DATE      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UPDATE_DATE        TIMESTAMP NULL DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_comprobacion_viaje (ID_PURCHASE_ORDER),
  KEY idx_comprobacion_empleado (ID_EMPLOYEE),
  KEY idx_comprobacion_estatus (ESTATUS),
  FOREIGN KEY (ID_PURCHASE_ORDER) REFERENCES purchases_orders(ID_PURCHASE_ORDER),
  FOREIGN KEY (ID_EMPLOYEE) REFERENCES employees(ID_EMPLOYEE)
);

-- 2) Reparto en los tres rubros -----------------------------------------
-- ID_EMPLOYEE aquí es a quién se le ligó ese rubro: la tarjeta interna
-- se asigna a un empleado en concreto, que puede no ser el chofer del
-- encabezado.
CREATE TABLE IF NOT EXISTS comprobacion_gastos_rubros (
  ID_RUBRO           INT AUTO_INCREMENT PRIMARY KEY,
  ID_COMPROBACION    INT NOT NULL,
  RUBRO              VARCHAR(20) NOT NULL,
  MONTO              DECIMAL(12,2) NOT NULL DEFAULT 0,
  ID_EMPLOYEE        INT NULL,
  FECHA_DEPOSITO     DATE NULL,
  REFERENCIA         VARCHAR(100),
  FILE_PATH          VARCHAR(255),
  FILE_NAME          VARCHAR(255),
  CREATION_DATE      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UPDATE_DATE        TIMESTAMP NULL DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_comprobacion_rubro (ID_COMPROBACION, RUBRO),
  FOREIGN KEY (ID_COMPROBACION) REFERENCES comprobacion_gastos(ID_COMPROBACION) ON DELETE CASCADE,
  FOREIGN KEY (ID_EMPLOYEE) REFERENCES employees(ID_EMPLOYEE)
);

-- 3) Lo que el chofer va comprobando ------------------------------------
CREATE TABLE IF NOT EXISTS comprobacion_gastos_detalle (
  ID_DETALLE         INT AUTO_INCREMENT PRIMARY KEY,
  ID_COMPROBACION    INT NOT NULL,
  FECHA              DATE NOT NULL,
  CONCEPTO           VARCHAR(255) NOT NULL,
  MONTO              DECIMAL(12,2) NOT NULL,
  FILE_PATH          VARCHAR(255),
  FILE_NAME          VARCHAR(255),
  USUARIO            VARCHAR(30),
  CREATION_DATE      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY idx_detalle_comprobacion (ID_COMPROBACION),
  FOREIGN KEY (ID_COMPROBACION) REFERENCES comprobacion_gastos(ID_COMPROBACION) ON DELETE CASCADE
);

-- 4) Módulo propio, al mismo nivel que Gestión de Viajes ----------------
-- ORDEN 15 lo deja justo debajo de Gestión de Viajes (10) y arriba de
-- Control de Tarimas (20).
INSERT IGNORE INTO c_system_modules (MODULE_KEY, MODULE_LABEL, ORDEN) VALUES
  ('grupo-comprobacion', 'Comprobación de Gastos', 15);

INSERT IGNORE INTO c_system_submodules (ID_MODULE, SUBMODULE_KEY, SUBMODULE_LABEL, ORDEN)
SELECT ID_MODULE, 'comprobaciongastos', 'Comprobación de Gastos', 10
  FROM c_system_modules WHERE MODULE_KEY = 'grupo-comprobacion';

INSERT IGNORE INTO role_module_permissions (ID_ROLE, ID_MODULE, CAN_VIEW)
SELECT r.ID_ROLE, m.ID_MODULE, 1
  FROM c_roles r
  CROSS JOIN c_system_modules m
 WHERE m.MODULE_KEY = 'grupo-comprobacion';

INSERT IGNORE INTO role_submodule_permissions (ID_ROLE, ID_SUBMODULE, CAN_VIEW)
SELECT rmp.ID_ROLE, s.ID_SUBMODULE, 1
  FROM c_system_submodules s
  INNER JOIN c_system_modules m ON m.ID_MODULE = s.ID_MODULE
  INNER JOIN role_module_permissions rmp ON rmp.ID_MODULE = m.ID_MODULE AND rmp.CAN_VIEW = 1
 WHERE s.SUBMODULE_KEY = 'comprobaciongastos';
