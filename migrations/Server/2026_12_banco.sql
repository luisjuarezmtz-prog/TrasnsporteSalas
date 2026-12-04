-- =====================================================================
-- Migración: Módulo de Banco (ingresos y egresos)
-- Sistema: Transportes Salas
-- Fecha: 2026-12
--
-- Hasta ahora el dinero se veía por pedazos: lo que se le debe a los
-- proveedores en un lado, lo que se le cobra al cliente en otro, y el
-- saldo real del banco en ninguno. Este módulo es el libro de la
-- cuenta: todo lo que entra y todo lo que sale, con su comprobante.
--
-- DECISIONES DE DISEÑO
--
-- 1. EL MONTO SIEMPRE ES POSITIVO. Lo que decide si suma o resta es
--    TIPO (INGRESO / EGRESO). Guardar egresos en negativo se ve muy
--    práctico hasta que alguien captura un egreso en positivo y el
--    saldo queda mal sin que nadie lo note.
--
-- 2. EL SALDO NO SE GUARDA, SE CALCULA: saldo inicial de la cuenta más
--    ingresos menos egresos. Un saldo guardado se desincroniza en
--    cuanto un movimiento se corrige o se borra, y entonces hay dos
--    verdades.
--
-- 3. CADA MOVIMIENTO DICE DE DÓNDE VINO (ORIGEN + ID_ORIGEN):
--      MANUAL           -> capturado a mano
--      PAGO_PROVEEDOR   -> pago de una solicitud SP- (pagos_proveedores)
--      MANTENIMIENTO    -> pago de una orden OC- (mantenimientos)
--      FACTURA_CXC      -> cobro de una factura (cxc_facturas)
--
--    El UNIQUE sobre (ORIGEN, ID_ORIGEN) impide pagar dos veces la
--    misma orden. Los manuales llevan ID_ORIGEN NULL y MySQL no aplica
--    el UNIQUE a los nulos, que es justo lo que se necesita: puede
--    haber tantos movimientos manuales como haga falta.
--
-- 4. UN MOVIMIENTO QUE VIENE DE OTRO MÓDULO NO SE BORRA DESDE AQUÍ. Si
--    se borrara, la orden seguiría diciendo "pagada" y el dinero habría
--    desaparecido del banco. Solo se borran los manuales.
--
-- Es seguro volver a correrlo.
-- =====================================================================

-- 1) Cuentas de la empresa ---------------------------------------------
CREATE TABLE IF NOT EXISTS banco_cuentas (
  ID_CUENTA        INT AUTO_INCREMENT PRIMARY KEY,
  ID_BANCO         INT NOT NULL,
  ALIAS            VARCHAR(60) NOT NULL,
  NUMERO_CUENTA    VARCHAR(30),
  CLABE            VARCHAR(30),
  SALDO_INICIAL    DECIMAL(14,2) NOT NULL DEFAULT 0,
  FECHA_INICIAL    DATE NOT NULL,
  STATUS           TINYINT NOT NULL DEFAULT 1,
  USUARIO          VARCHAR(30),
  CREATION_DATE    TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UPDATE_DATE      TIMESTAMP NULL DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_cuenta_banco (ID_BANCO),
  KEY idx_cuenta_status (STATUS),
  FOREIGN KEY (ID_BANCO) REFERENCES c_bancos(ID_BANCO)
);

-- 2) Movimientos --------------------------------------------------------
CREATE TABLE IF NOT EXISTS banco_movimientos (
  ID_MOVIMIENTO    INT AUTO_INCREMENT PRIMARY KEY,
  ID_CUENTA        INT NOT NULL,
  FECHA            DATE NOT NULL,
  TIPO             VARCHAR(10) NOT NULL,
  CONCEPTO         VARCHAR(255) NOT NULL,
  MONTO            DECIMAL(14,2) NOT NULL,
  REFERENCIA       VARCHAR(100),
  ORIGEN           VARCHAR(20) NOT NULL DEFAULT 'MANUAL',
  ID_ORIGEN        INT NULL,
  FILE_PATH        VARCHAR(255),
  FILE_NAME        VARCHAR(255),
  USUARIO          VARCHAR(30),
  CREATION_DATE    TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UPDATE_DATE      TIMESTAMP NULL DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_movimiento_origen (ORIGEN, ID_ORIGEN),
  KEY idx_movimiento_cuenta (ID_CUENTA),
  KEY idx_movimiento_fecha (FECHA),
  KEY idx_movimiento_tipo (TIPO),
  FOREIGN KEY (ID_CUENTA) REFERENCES banco_cuentas(ID_CUENTA)
);

-- 3) Módulo y submódulos ------------------------------------------------
-- ORDEN 49 lo deja pegado a Cuentas por Pagar (48), que es de donde le
-- llegan los egresos.
INSERT IGNORE INTO c_system_modules (MODULE_KEY, MODULE_LABEL, ORDEN) VALUES
  ('grupo-banco', 'Banco', 49);

INSERT IGNORE INTO c_system_submodules (ID_MODULE, SUBMODULE_KEY, SUBMODULE_LABEL, ORDEN)
SELECT m.ID_MODULE, s.CLAVE, s.ETIQUETA, s.ORDEN
  FROM c_system_modules m
  JOIN (
    SELECT 'bancocuentas'      AS CLAVE, 'Cuentas Bancarias'  AS ETIQUETA, 10 AS ORDEN
    UNION ALL SELECT 'bancomovimientos',  'Ingresos y Egresos',   20
    UNION ALL SELECT 'bancopagos',        'Pagos por Aplicar',    30
    UNION ALL SELECT 'bancoestadocuenta', 'Estado de Cuenta',     40
  ) s
 WHERE m.MODULE_KEY = 'grupo-banco';

-- El banco lo ve quien ya maneja el dinero: los roles que tienen
-- Cuentas por Pagar. Si hace falta que lo vea alguien más (o menos), se
-- ajusta en Usuarios y Roles; a propósito NO se le da a todos los roles.
INSERT IGNORE INTO role_module_permissions (ID_ROLE, ID_MODULE, CAN_VIEW)
SELECT rmp.ID_ROLE, banco.ID_MODULE, 1
  FROM role_module_permissions rmp
  INNER JOIN c_system_modules cxp ON cxp.ID_MODULE = rmp.ID_MODULE AND cxp.MODULE_KEY = 'grupo-cxp'
  CROSS JOIN c_system_modules banco
 WHERE banco.MODULE_KEY = 'grupo-banco' AND rmp.CAN_VIEW = 1;

INSERT IGNORE INTO role_submodule_permissions (ID_ROLE, ID_SUBMODULE, CAN_VIEW)
SELECT rmp.ID_ROLE, s.ID_SUBMODULE, 1
  FROM c_system_submodules s
  INNER JOIN c_system_modules m ON m.ID_MODULE = s.ID_MODULE
  INNER JOIN role_module_permissions rmp ON rmp.ID_MODULE = m.ID_MODULE AND rmp.CAN_VIEW = 1
 WHERE m.MODULE_KEY = 'grupo-banco';
