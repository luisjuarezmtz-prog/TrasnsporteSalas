-- =====================================================================
-- Migración: Módulo de Cuentas por Pagar
-- Sistema: Transportes Salas
-- Fecha: 2026-12
--
-- Proveedores vivía dentro de "Cuentas por Cobrar", que es justo lo
-- contrario de lo que es: un proveedor es a quien LE debemos. Al
-- sumarse Pago a Proveedores y su autorización, los tres quedan donde
-- les toca, en su propio módulo.
--
-- Se MUEVEN, no se duplican: los submódulos conservan su ID_SUBMODULE,
-- así que los permisos por rol que ya estaban dados siguen apuntando a
-- la misma fila y nadie pierde ni gana acceso por el cambio.
--
-- ORDEN 48 lo deja entre Cuentas por Cobrar (45) y Flotilla (50).
--
-- ORDEN DE EJECUCIÓN: da igual si este archivo corre antes o después de
-- 2026_12_pagos_proveedores.sql. Aquel busca el módulo 'grupo-cxp' y
-- solo cae en 'grupo-cxc' si todavía no existe; este reacomoda los tres
-- submódulos vengan de donde vengan.
--
-- Es seguro volver a correrlo.
-- =====================================================================

INSERT IGNORE INTO c_system_modules (MODULE_KEY, MODULE_LABEL, ORDEN) VALUES
  ('grupo-cxp', 'Cuentas por Pagar', 48);

-- Quien hoy ve Cuentas por Cobrar ve también el módulo nuevo: si no, al
-- mover Proveedores se quedarían sin el catálogo de un día para otro.
INSERT IGNORE INTO role_module_permissions (ID_ROLE, ID_MODULE, CAN_VIEW)
SELECT rmp.ID_ROLE, nuevo.ID_MODULE, 1
  FROM role_module_permissions rmp
  INNER JOIN c_system_modules viejo ON viejo.ID_MODULE = rmp.ID_MODULE AND viejo.MODULE_KEY = 'grupo-cxc'
  CROSS JOIN c_system_modules nuevo
 WHERE nuevo.MODULE_KEY = 'grupo-cxp' AND rmp.CAN_VIEW = 1;

-- El acomodo de los tres --------------------------------------------
SET @cxp := (SELECT ID_MODULE FROM c_system_modules WHERE MODULE_KEY = 'grupo-cxp');

UPDATE c_system_submodules SET ID_MODULE = @cxp, ORDEN = 10 WHERE SUBMODULE_KEY = 'proveedores';
UPDATE c_system_submodules SET ID_MODULE = @cxp, ORDEN = 20 WHERE SUBMODULE_KEY = 'pagosproveedores';
UPDATE c_system_submodules SET ID_MODULE = @cxp, ORDEN = 30 WHERE SUBMODULE_KEY = 'autorizarpagos';
