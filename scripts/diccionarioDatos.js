#!/usr/bin/env node
// scripts/diccionarioDatos.js — Arma el diccionario de datos.
//
//     node scripts/diccionarioDatos.js            (lee la base de .env)
//     node scripts/diccionarioDatos.js --salida docs/DICCIONARIO_DATOS.md
//
// POR QUE ESTO ES UN GENERADOR Y NO UN DOCUMENTO ESCRITO A MANO
// Un diccionario escrito a mano envejece sin avisar: alguien agrega una
// columna y el documento sigue diciendo lo de antes, con la misma cara
// de seguridad. Aqui la mitad mecanica (tablas, columnas, tipos, llaves,
// indices, disparadores, conteos) se lee de la base cada vez, y lo unico
// que se escribe a mano es lo que una maquina no puede saber: para que
// sirve cada tabla y donde estan las trampas.
//
// Si agrega una tabla y no le escribe su nota aqui abajo, el documento
// la va a listar igual, marcada como SIN DESCRIBIR. Eso es a proposito:
// es preferible un hueco visible a un documento que presume estar
// completo.
'use strict';

const fs = require('fs');
const path = require('path');
require('dotenv').config();
const { dbPromesa } = require('../config/db');

// ─────────────────────────────────────────────────────────────────────
// 1. Lo escrito a mano
// ─────────────────────────────────────────────────────────────────────

// Avisos que valen para todo el documento. Van arriba porque son los que
// hacen perder una tarde a quien no los sabe.
const AVISOS = [
  ['`caja_ahorro.monto` NO es el dinero ahorrado',
   'Es el **descuento que la nómina aplica cada semana**. El dinero realmente guardado es la ' +
   'suma de `caja_ahorro_abonos.MONTO_ABONO`. Confundirlos fue un error real en producción: ' +
   'el cierre de año repartía el descuento semanal como si fuera el ahorro de todo el año. ' +
   'Lo mismo aplica a `caja_ahorro_externo.monto` y `caja_ahorro_externo_abonos`.'],

  ['Los permisos se abren solos si no hay renglón',
   'Las consultas usan `COALESCE(p.CAN_VIEW, 1) = 1`. Un rol **sin renglón** en ' +
   '`role_module_permissions` para un módulo **lo ve**. Para esconder algo no basta con no ' +
   'darlo de alta: hay que poner el renglón con `CAN_VIEW = 0`.'],

  ['El rol de un usuario NO sale de `sesiones.ID_ROLE`',
   'Sale de `dw_employees.ID_ROLE`, llegando por `users.ID_DW_EMPLOYEE`. La columna ' +
   '`sesiones.ID_ROLE` es una copia tomada al iniciar sesión y puede quedar vieja.'],

  ['`users` se une a `dw_employees` por `ID_DW_EMPLOYEE`, no por `ID_EMPLOYEE`',
   'La unión correcta es `users.ID_DW_EMPLOYEE = dw_employees.ID_DW_EMPLOYEE`. Unirlas por ' +
   '`dw_employees.ID_EMPLOYEE` **también devuelve resultados** —cuadra con parte de los ' +
   'usuarios por coincidencia de numeración— y pierde el resto sin dar ningún error. ' +
   'No hay llave foránea declarada que lo impida.'],

  ['Producción corre en UTC; la aplicación piensa en hora de México',
   'El servidor de base de producción está en UTC (MariaDB), el de desarrollo en hora local ' +
   '(MySQL 8). Toda fecha/hora guardada por el servidor queda en la hora del servidor. ' +
   '`utils/bitacora.js` mide ese desfase contra la base en vez de suponerlo.'],

  ['Veinticinco tablas de producción siguen en `latin1`',
   'Entre ellas `checks`, `payroll` y `proveedores`. Los acentos del español caben, pero un ' +
   'carácter fuera de latin1 se estropea al guardarlo. Las tablas nuevas se crean en ' +
   '`utf8mb4`. Mezclar cotejaciones en un `UNION` o un `JOIN` provoca *Illegal mix of ' +
   'collations*: por eso algunas consultas traen los nombres en una consulta aparte en vez ' +
   'de unirse a `c_system_modules`.'],
];

// Los módulos, en el orden en que conviene leerlos.
const MODULOS = [
  { titulo: 'Gestión de Viajes',
    resumen: 'El corazón operativo: las órdenes de compra que representan cada viaje, su ' +
             'avance por estados y los movimientos que se le pagan al operador.',
    tablas: ['purchases_orders', 'purchases_orders_historys', 'status_orders', 'agenda_eventos',
             'travels_movements', 'c_type_motions', 'c_cedis', 'c_type_of_trip'] },

  { titulo: 'Control de Tarimas',
    resumen: 'Cuántas tarimas salieron, cuántas regresaron y cuántas faltan, por entrega.',
    tablas: ['pallets_registrations', 'pallets_registrations_history'] },

  { titulo: 'Empleados',
    resumen: 'El expediente de la gente de planta: datos personales, documentos, cuenta ' +
             'bancaria y vacaciones.',
    tablas: ['employees', 'dw_employees', 'employee_bank_accounts', 'employee_documents',
             'vacaciones', 'c_vacaciones_dias', 'c_document_types', 'c_employee_types',
             'c_contract_types', 'c_educations', 'c_genders'] },

  { titulo: 'Nómina y Préstamos',
    resumen: 'El cálculo semanal de nómina, su dispersión bancaria, los préstamos al personal ' +
             'de planta y la caja de ahorro.',
    tablas: ['payroll', 'payroll_status', 'nomina_dispersiones', 'reg_prestamos',
             'abono_prestamos', 'caja_ahorro', 'caja_ahorro_abonos'] },

  { titulo: 'Personal Externo',
    resumen: 'Gente que no está en nómina pero a la que se le presta dinero y se le lleva caja ' +
             'de ahorro. Espejo del módulo de empleados, con una diferencia: aquí los ' +
             'préstamos cobran interés.',
    tablas: ['personal_externo', 'personal_externo_bank_accounts', 'personal_externo_documents',
             'c_document_types_externo', 'reg_prestamos_externos', 'abono_prestamos_externos',
             'caja_ahorro_externo', 'caja_ahorro_externo_abonos'] },

  { titulo: 'Cierre de Año',
    resumen: 'La operación anual que cruza lo ahorrado contra lo que cada quien debe, y decide ' +
             'qué pasa con el sobrante y con el faltante.',
    tablas: ['cierre_anio', 'cierre_anio_detalle'] },

  { titulo: 'Flotilla — Check de Cajas',
    resumen: 'La inspección física de una caja o remolque, con su dictamen, sus componentes, ' +
             'sus llantas y el mapa de daños.',
    tablas: ['checks', 'componentes', 'llantas', 'marcas_dano', 'c_marcas_caja', 'c_tipos_caja',
             'c_tipos_transmision'] },

  { titulo: 'Flotilla — Tráileres',
    resumen: 'El padrón de unidades propias, sus documentos, sus seguros y sus verificaciones.',
    tablas: ['trailers', 'trailer_checks', 'trailer_check_componentes', 'trailer_check_marcas_dano',
             'trailer_documents', 'c_document_types_trailer', 'trailer_seguros',
             'trailer_seguro_pagos', 'trailer_seguro_documentos', 'trailer_verificaciones'] },

  { titulo: 'Flotilla — Mantenimiento',
    resumen: 'Órdenes de mantenimiento a unidades, con su desglose y sus comprobantes.',
    tablas: ['mantenimientos', 'mantenimiento_detalle', 'mantenimiento_documentos',
             'c_tipos_mantenimiento'] },

  { titulo: 'Cuentas por Cobrar',
    resumen: 'La factura que se le emite al cliente juntando los viajes de un periodo.',
    tablas: ['cxc_facturas', 'cxc_facturas_foraneos_detalle'] },

  { titulo: 'Cuentas por Pagar y Proveedores',
    resumen: 'El padrón de proveedores y el circuito de una solicitud de pago: se pide, se ' +
             'autoriza, se paga.',
    tablas: ['proveedores', 'proveedores_direccion', 'proveedores_cuenta',
             'proveedores_contacto_referencia', 'documentos_proveedores',
             'c_document_types_proveedor', 'pagos_proveedores', 'pagos_proveedores_fechas'] },

  { titulo: 'Banco',
    resumen: 'Las cuentas propias y el movimiento de dinero entre ellas y hacia afuera.',
    tablas: ['banco_cuentas', 'banco_movimientos', 'c_bancos'] },

  { titulo: 'Comprobación de Gastos',
    resumen: 'El dinero que se le adelanta a un operador para un viaje y cómo lo comprueba.',
    tablas: ['comprobacion_gastos', 'comprobacion_gastos_detalle', 'comprobacion_gastos_rubros',
             'comprobacion_reaperturas'] },

  { titulo: 'Seguridad y Administración',
    resumen: 'Quién entra, con qué sesión, y qué puede ver cada rol.',
    tablas: ['users', 'sesiones', 'c_roles', 'c_system_modules', 'c_system_submodules',
             'role_module_permissions', 'role_submodule_permissions'] },

  { titulo: 'Sistema',
    resumen: 'La bitácora de movimientos y los ajustes que se tocan desde la pantalla de ' +
             'administración.',
    tablas: ['bitacora', 'bitacora_envios', 'configuracion'] },
];

// Para qué sirve cada tabla. `ojo` es la trampa, cuando la hay.
const TABLAS = {
  // ── Viajes ──
  purchases_orders: {
    que: 'Una orden de compra es, en este sistema, **un viaje**. Guarda a qué CEDIS va, cuándo ' +
         'sale, cuándo se entrega, cuándo se paga, cuánta carga lleva y en qué estado va.',
    ojo: '`ID_STATUS_ORDER` avanza a mano desde la pantalla de Viajes. En desarrollo existía un ' +
         'evento de base (`evt_actualizar_status_compras`) que cada 5 minutos marcaba como ' +
         'entregadas las que ya habían pasado su hora; **en producción ese evento no existe y ' +
         'el programador de eventos está apagado**.' },
  purchases_orders_historys: {
    que: 'El rastro de cada cambio de estado de una orden: quién lo hizo y cuándo. Es lo que ' +
         'permite reconstruir la vida de un viaje.' },
  status_orders: { que: 'Catálogo de los estados por los que pasa un viaje.' },
  agenda_eventos: {
    que: 'La vista de calendario de las entregas. Cada renglón es una entrega programada, con ' +
         'su CEDIS y su empleado.' },
  travels_movements: {
    que: 'Los movimientos que se le pagan al operador por viaje (casetas, maniobras y demás), ' +
         'que después entran a su nómina.' },
  c_type_motions: {
    que: 'Catálogo de tipos de movimiento, con el importe que cada uno paga por omisión.' },
  c_cedis: {
    que: 'Los centros de distribución a los que se viaja. Cada uno trae el costo del viaje y el ' +
         'de gastos, que es de donde salen las cifras al capturar una orden.',
    ojo: '`ID_TYPE_TRIP` distingue local de foráneo, y de eso depende cómo se factura el viaje ' +
         'en Cuentas por Cobrar.' },
  c_type_of_trip: { que: 'Catálogo de dos renglones: viaje local o foráneo.' },

  // ── Tarimas ──
  pallets_registrations: {
    que: 'El registro de tarimas de una entrega: cuántas se llevaron, cuántas ampara el vale y ' +
         'cuántas faltaron.' },
  pallets_registrations_history: {
    que: 'Cada devolución parcial de tarimas contra un registro. El faltante del registro se ' +
         'recalcula a partir de estos renglones.' },

  // ── Empleados ──
  employees: {
    que: 'El expediente del personal de planta: nombre, RFC, CURP, IMSS, domicilio, salario y ' +
         'contactos de emergencia.',
    ojo: '`FECHA_INGRESO` está **vacía en los 34 empleados de producción**, y es de donde el ' +
         'módulo de Vacaciones saca los años de servicio. Sin ella no puede calcular los días ' +
         'que corresponden. `OPERADOR` marca a quien maneja, que es a quien se le asignan viajes.' },
  dw_employees: {
    que: 'La tabla que le pone rol a un empleado. Es el puente entre `users` y `c_roles`: sin ' +
         'renglón aquí, un usuario no tiene rol.',
    ojo: 'Es el único lugar donde vive el rol de verdad. Ver el aviso sobre la unión correcta.' },
  employee_bank_accounts: { que: 'Cuenta, tarjeta y CLABE de un empleado, para la dispersión de nómina.' },
  employee_documents: { que: 'Archivos del expediente de un empleado, clasificados por tipo de documento.' },
  vacaciones: {
    que: 'Las solicitudes de vacaciones: periodo pedido, días, y el circuito de autorización.' },
  c_vacaciones_dias: {
    que: 'La tabla de la ley: a partir de cuántos años de servicio, cuántos días de vacaciones ' +
         'corresponden.',
    ojo: '`ANIOS_DESDE` es un **piso, no un valor exacto**: se busca el renglón mayor que no ' +
         'pase de los años cumplidos.' },
  c_document_types: { que: 'Catálogo de tipos de documento del expediente de empleados.' },
  c_employee_types: { que: 'Catálogo de tipos de empleado.' },
  c_contract_types: { que: 'Catálogo de tipos de contrato.' },
  c_educations: { que: 'Catálogo de niveles de estudios.' },
  c_genders: { que: 'Catálogo de sexo.' },

  // ── Nómina ──
  payroll: {
    que: 'Un renglón por empleado y por periodo: sueldo, bonos, aguinaldo, descuentos y el neto ' +
         'que se le deposita.',
    ojo: 'Los descuentos no son intercambiables: `CASHIER_DISCOUNT` es la caja de ahorro, ' +
         '`ABONO_PRESTAMO` es el abono al préstamo y `DISCOUNT_LOANS_ABSENCES` son faltas. ' +
         'Revolverlos descuadra tanto la nómina como el cierre de año.' },
  payroll_status: { que: 'Catálogo de estados de un renglón de nómina (pagado, pendiente, cancelado).' },
  nomina_dispersiones: {
    que: 'El lote con el que se pagó un grupo de renglones de nómina: folio, número de empleados, ' +
         'monto y referencia bancaria.' },
  reg_prestamos: {
    que: 'Los préstamos al personal de planta. Sin interés: lo prestado es lo que se cobra.',
    ojo: '`ESTATUS` 1 es abierto y 0 cerrado. Un disparador lo cierra solo cuando el saldo llega ' +
         'a cero; no hay que cerrarlo a mano.' },
  abono_prestamos: {
    que: 'Cada abono a un préstamo, con el saldo que quedó después de aplicarlo.',
    ojo: '`MONTO_RESTANTE` es el saldo **después** de ese abono, así que el saldo vigente es el ' +
         'del abono más reciente, no una resta. El `FOLIO` dice de dónde vino el abono: los que ' +
         'genera el cierre de año llevan `CIERRE-<año>`.' },
  caja_ahorro: {
    que: 'Dice que una persona participa en la caja de ahorro de un año, y con qué descuento ' +
         'semanal.',
    ojo: 'Ver el primer aviso del documento: `monto` es el descuento, **no** el ahorro. Además, ' +
         'la nómina busca la caja del año en curso; un empleado sin renglón de ese año ' +
         'simplemente no ahorra, y nada lo avisa.' },
  caja_ahorro_abonos: {
    que: 'Cada depósito real a la caja de ahorro de una persona. **Esta es la tabla del dinero.**' },

  // ── Externos ──
  personal_externo: { que: 'Expediente de la gente que no está en nómina pero recibe préstamos y ahorra.' },
  personal_externo_bank_accounts: { que: 'Cuenta bancaria de una persona externa.' },
  personal_externo_documents: { que: 'Archivos del expediente de una persona externa.' },
  c_document_types_externo: { que: 'Catálogo de tipos de documento para personal externo.' },
  reg_prestamos_externos: {
    que: 'Préstamos a personal externo. A diferencia de los de planta, **estos sí cobran interés**.',
    ojo: '`TASA_INTERES` es porcentaje por periodo y `PERIODICIDAD` dice de qué largo es el ' +
         'periodo. El interés se capitaliza por periodos transcurridos, no por días.' },
  abono_prestamos_externos: {
    que: 'Abonos a un préstamo externo, separando capital de interés y guardando cuántos ' +
         'periodos cubrió.' },
  caja_ahorro_externo: { que: 'Participación de una persona externa en la caja de ahorro de un año.' },
  caja_ahorro_externo_abonos: { que: 'Los depósitos reales a la caja de ahorro de un externo.' },

  // ── Cierre ──
  cierre_anio: {
    que: 'El encabezado de un cierre: año, ámbito (EMPLEADOS o EXTERNOS) y los totales de lo ' +
         'que se juntó, se aplicó, se arrastró, se condonó y se entregó.',
    ojo: 'La llave única es (ANIO, AMBITO): un año se cierra una sola vez por ámbito. Que exista ' +
         'el renglón es lo que marca el año como cerrado.' },
  cierre_anio_detalle: {
    que: 'Qué pasó con cada persona en ese cierre: cuánto tenía ahorrado, cuánto debía, cuánto ' +
         'se le aplicó, y qué se decidió con el sobrante y con el faltante.',
    ojo: '`ACCION_SOBRANTE` (NUEVA_CAJA o ENTREGAR) y `ACCION_DEUDA` (ARRASTRAR, DEJAR o CERRAR) ' +
         'son la decisión que se tomó. Ojo: el cierre **no renueva el ahorro del año siguiente** ' +
         'por su cuenta; a quien se lleva su dinero no se le abre caja nueva.' },

  // ── Check de cajas ──
  checks: {
    que: 'La inspección física de una caja: datos fiscales de la unidad, dimensiones, dictamen y ' +
         'el archivo de la tarjeta de circulación.',
    ojo: 'Es la tabla más ancha de la base (57 columnas) y en producción sigue en `latin1`. ' +
         'La columna `id_marca_caja` es **chatarra**: quedó de un intento de julio de 2026, ' +
         'nunca se llenó y ningún código la usa; la marca que sí se usa es el texto `marca_caja`.' },
  componentes: { que: 'Estado de cada componente revisado en una inspección de caja.' },
  llantas: { que: 'Estado de las llantas por posición en una inspección de caja.' },
  marcas_dano: {
    que: 'Los daños marcados sobre el dibujo de la unidad, con su coordenada y su vista.' },
  c_marcas_caja: {
    que: 'Catálogo de marcas de caja, editable desde Catálogos.',
    ojo: 'Conserva la forma de la tabla que ya existía en producción desde julio de 2026: por ' +
         'eso su llave se llama `id_marca_caja` en minúsculas y trae un `creado_en` que las ' +
         'otras dos no tienen.' },
  c_tipos_caja: { que: 'Catálogo de tipos de caja.' },
  c_tipos_transmision: { que: 'Catálogo de tipos de transmisión.' },

  // ── Tráileres ──
  trailers: { que: 'El padrón de unidades propias, con sus datos fiscales y técnicos.' },
  trailer_checks: { que: 'Revisión de un tráiler: quién lo revisó, en qué ruta y cómo salió.' },
  trailer_check_componentes: { que: 'Estado de cada componente en una revisión de tráiler.' },
  trailer_check_marcas_dano: { que: 'Daños marcados sobre el dibujo del tráiler en una revisión.' },
  trailer_documents: { que: 'Archivos del expediente de un tráiler.' },
  c_document_types_trailer: { que: 'Catálogo de tipos de documento de tráiler.' },
  trailer_seguros: {
    que: 'La póliza de un tráiler: aseguradora, vigencia, valor y plazo de pagos.',
    ojo: '`FECHA_VENCIMIENTO` es una de las fechas que vigila el aviso de vencimientos.' },
  trailer_seguro_pagos: { que: 'Las parcialidades de una póliza y cuáles ya se pagaron.' },
  trailer_seguro_documentos: { que: 'Archivos de una póliza.' },
  trailer_verificaciones: {
    que: 'Las verificaciones de la unidad, con su dictamen y su vigencia.',
    ojo: '`FECHA_VIGENCIA` también la vigila el aviso de vencimientos.' },

  // ── Mantenimiento ──
  mantenimientos: {
    que: 'Una orden de mantenimiento a una unidad: qué se le hace, quién lo autoriza, cuánto se ' +
         'estimó y cuánto costó de verdad.' },
  mantenimiento_detalle: { que: 'El desglose de conceptos de una orden de mantenimiento.' },
  mantenimiento_documentos: { que: 'Comprobantes de una orden de mantenimiento.' },
  c_tipos_mantenimiento: { que: 'Catálogo de tipos de mantenimiento, agrupados por familia.' },

  // ── CxC ──
  cxc_facturas: {
    que: 'La factura al cliente: junta los viajes de un rango de fechas y separa locales de ' +
         'foráneos, con su IVA y su IVA retenido.',
    ojo: '`ID_STATUS` marca si ya se cobró. Las cobradas salen de la lista de Por Cobrar.' },
  cxc_facturas_foraneos_detalle: {
    que: 'El desglose por CEDIS de la parte foránea de una factura.' },

  // ── CxP ──
  proveedores: { que: 'El padrón de proveedores, con sus días de crédito.' },
  proveedores_direccion: { que: 'Domicilio de un proveedor.' },
  proveedores_cuenta: { que: 'Cuentas bancarias de un proveedor.' },
  proveedores_contacto_referencia: { que: 'Contactos y referencias de un proveedor.' },
  documentos_proveedores: { que: 'Archivos del expediente de un proveedor.' },
  c_document_types_proveedor: { que: 'Catálogo de tipos de documento de proveedor.' },
  pagos_proveedores: {
    que: 'Una solicitud de pago a proveedor, con todo su circuito: quién la pidió, quién la ' +
         'autorizó, quién la pagó, y los archivos de la orden de compra y del comprobante.',
    ojo: '`TIPO_PAGO` distingue el pago único del parcializado; cuando es parcializado, las ' +
         'fechas viven en `pagos_proveedores_fechas`.' },
  pagos_proveedores_fechas: { que: 'Las parcialidades programadas de una solicitud de pago.' },

  // ── Banco ──
  banco_cuentas: {
    que: 'Las cuentas bancarias propias de la empresa, con su saldo inicial y desde qué fecha.',
    ojo: 'El saldo corriente se calcula sumando `banco_movimientos` **sobre** `SALDO_INICIAL`; ' +
         'no se guarda en ninguna columna.' },
  banco_movimientos: {
    que: 'Cada entrada y salida de una cuenta. `ORIGEN` e `ID_ORIGEN` dicen de qué módulo vino ' +
         'el movimiento, para poder rastrearlo.' },
  c_bancos: { que: 'Catálogo de bancos.' },

  // ── Comprobación ──
  comprobacion_gastos: {
    que: 'El adelanto de gastos de un viaje a un operador y el estado de su comprobación.' },
  comprobacion_gastos_detalle: { que: 'Cada comprobante que el operador entrega, con su archivo.' },
  comprobacion_gastos_rubros: {
    que: 'El desglose por rubro del gasto comprobado, con el depósito que lo respalda.' },
  comprobacion_reaperturas: {
    que: 'La solicitud de reabrir una comprobación ya cerrada, con su motivo y su resolución.' },

  // ── Seguridad ──
  users: {
    que: 'Las cuentas con las que se entra al sistema.',
    ojo: '`PASSWORD` guarda un hash de bcrypt, nunca la contraseña. El rol **no** está aquí: ' +
         'llega por `ID_DW_EMPLOYEE`.' },
  sesiones: {
    que: 'Las sesiones abiertas. La cookie del navegador lleva un token; aquí se guarda su ' +
         'huella SHA-256, no el token.',
    ojo: 'Caducan a las 12 horas y la caducidad se recorre con el uso (`LAST_SEEN`). ' +
         '`ID_ROLE` es una copia del momento del inicio de sesión: no la use para decidir permisos.' },
  c_roles: { que: 'Catálogo de roles.' },
  c_system_modules: {
    que: 'Los módulos del menú. `MODULE_KEY` es la misma llave que usa `middleware/permisos.js` ' +
         'para declarar qué endpoint pertenece a qué módulo.',
    ojo: 'En producción sigue en `latin1`, por lo que unirla a tablas `utf8mb4` revienta con ' +
         '*Illegal mix of collations*.' },
  c_system_submodules: { que: 'Las pantallas dentro de cada módulo.' },
  role_module_permissions: {
    que: 'Qué módulos ve cada rol.',
    ojo: 'Se abre solo si falta el renglón. Ver el aviso correspondiente.' },
  role_submodule_permissions: {
    que: 'Qué pantallas ve cada rol dentro de un módulo. Mismo comportamiento de apertura.' },

  // ── Sistema ──
  bitacora: {
    que: 'Un renglón por cada alta, cambio o baja del sistema, más los inicios de sesión: quién, ' +
         'qué módulo, qué ruta y sobre qué renglón.',
    ojo: 'Solo se registran los movimientos que **salieron bien**: si la respuesta fue 400 o más, ' +
         'no se anota. Las consultas (GET) tampoco se registran. `FECHA_HORA` queda en hora del ' +
         'servidor, que en producción es UTC.' },
  bitacora_envios: {
    que: 'Un renglón por día reportado. Es lo que impide que el aviso diario se mande dos veces ' +
         'aunque el cron llame cada diez minutos.',
    ojo: 'Un día **sin movimientos** no manda correo pero sí queda apartado aquí, para no volver ' +
         'a preguntar por él toda la noche.' },
  configuracion: {
    que: 'Ajustes que se tocan desde la pantalla de Catálogos: si el aviso de bitácora está ' +
         'activo, a qué hora sale, a quién y cuántos meses se conservan los movimientos.',
    ojo: 'También guarda `tareas_token`, el secreto con el que el cron del servidor pide las ' +
         'tareas programadas. **Ese renglón no se muestra en ninguna pantalla y no debe salir ' +
         'de la base.**' },
};

// Notas de columnas puntuales, cuando el nombre no basta.
const COLUMNAS = {
  'caja_ahorro.monto': 'Descuento semanal de nómina. NO es el ahorro.',
  'caja_ahorro_externo.monto': 'Compromiso de aportación. NO es el ahorro.',
  'payroll.CASHIER_DISCOUNT': 'Descuento de caja de ahorro.',
  'payroll.ABONO_PRESTAMO': 'Abono al préstamo descontado en este periodo.',
  'payroll.DISCOUNT_LOANS_ABSENCES': 'Descuento por faltas.',
  'payroll.AGUINALDO': 'Se captura a mano; no se calcula solo.',
  'payroll.ID_DISPERSION': 'Lote con el que se pagó; vacío mientras no se disperse.',
  'checks.id_marca_caja': 'Columna muerta: nunca se llenó y ningún código la lee.',
  'checks.marca_caja': 'Texto. Esta es la marca que el sistema sí usa.',
  'users.PASSWORD': 'Hash de bcrypt.',
  'users.ID_DW_EMPLOYEE': 'Apunta a dw_employees.ID_DW_EMPLOYEE (no a ID_EMPLOYEE).',
  'sesiones.TOKEN_HASH': 'SHA-256 del token de la cookie.',
  'sesiones.ID_ROLE': 'Copia del inicio de sesión. Puede estar vieja.',
  'employees.FECHA_INGRESO': 'Base del cálculo de vacaciones. Vacía en producción.',
  'employees.OPERADOR': 'Marca a quien maneja.',
  'employees.SALARY': 'Dato sensible.',
  'c_vacaciones_dias.ANIOS_DESDE': 'Piso de años de servicio, no valor exacto.',
  'reg_prestamos.ESTATUS': '1 abierto, 0 cerrado. Lo cierra un disparador.',
  'abono_prestamos.MONTO_RESTANTE': 'Saldo DESPUÉS de este abono.',
  'abono_prestamos.FOLIO': 'Los del cierre de año llevan CIERRE-<año>.',
  'reg_prestamos_externos.TASA_INTERES': 'Porcentaje por periodo.',
  'reg_prestamos_externos.PERIODICIDAD': 'Largo del periodo de interés.',
  'cierre_anio_detalle.ACCION_SOBRANTE': 'NUEVA_CAJA o ENTREGAR.',
  'cierre_anio_detalle.ACCION_DEUDA': 'ARRASTRAR, DEJAR o CERRAR.',
  'role_module_permissions.CAN_VIEW': 'Sin renglón = lo ve. Para esconder, poner 0.',
  'role_submodule_permissions.CAN_VIEW': 'Sin renglón = lo ve. Para esconder, poner 0.',
  'configuracion.CLAVE': 'Llave primaria. tareas_token es secreto.',
  'bitacora.FECHA_HORA': 'Hora del servidor (UTC en producción).',
  'bitacora.ESTADO_HTTP': 'Siempre menor a 400: lo fallido no se registra.',
  'banco_cuentas.SALDO_INICIAL': 'Punto de partida; el saldo vigente se calcula sumando movimientos.',
  'c_cedis.ID_TYPE_TRIP': 'Local o foráneo. Decide cómo se factura.',
  'purchases_orders.ID_STATUS_ORDER': 'Avanza a mano; en producción no hay evento que lo mueva solo.',
};

// ─────────────────────────────────────────────────────────────────────
// 2. Lo que se lee de la base
// ─────────────────────────────────────────────────────────────────────

async function retratar() {
  const [tablas] = await dbPromesa.query(
    `SELECT TABLE_NAME, TABLE_COLLATION, ENGINE
       FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME`);
  const [cols] = await dbPromesa.query(
    `SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT, EXTRA, COLUMN_KEY
       FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()
      ORDER BY TABLE_NAME, ORDINAL_POSITION`);
  const [fks] = await dbPromesa.query(
    `SELECT TABLE_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
       FROM information_schema.KEY_COLUMN_USAGE
      WHERE TABLE_SCHEMA = DATABASE() AND REFERENCED_TABLE_NAME IS NOT NULL
      ORDER BY TABLE_NAME, COLUMN_NAME`);
  const [idx] = await dbPromesa.query(
    `SELECT TABLE_NAME, INDEX_NAME, NON_UNIQUE, SEQ_IN_INDEX, COLUMN_NAME
       FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE()
      ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX`);
  const [disp] = await dbPromesa.query(
    `SELECT TRIGGER_NAME, EVENT_OBJECT_TABLE, ACTION_TIMING, EVENT_MANIPULATION
       FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = DATABASE()`);

  const base = {};
  for (const t of tablas) {
    const n = t.TABLE_NAME;
    const [[{ filas }]] = await dbPromesa.query(`SELECT COUNT(*) AS filas FROM \`${n}\``);
    base[n] = {
      cotejacion: t.TABLE_COLLATION, motor: t.ENGINE, filas,
      columnas: cols.filter(x => x.TABLE_NAME === n),
      fks: fks.filter(x => x.TABLE_NAME === n),
      apuntan: fks.filter(x => x.REFERENCED_TABLE_NAME === n),
      indices: Object.values(idx.filter(x => x.TABLE_NAME === n).reduce((a, x) => {
        (a[x.INDEX_NAME] = a[x.INDEX_NAME] || { nombre: x.INDEX_NAME, unico: !x.NON_UNIQUE, cols: [] })
          .cols.push(x.COLUMN_NAME); return a; }, {})),
      disparadores: disp.filter(x => x.EVENT_OBJECT_TABLE === n),
    };
  }
  const [[{ base: nombre }]] = await dbPromesa.query('SELECT DATABASE() AS base');
  const [[version]] = await dbPromesa.query('SELECT VERSION() AS v');
  return { base, nombre, version: version.v };
}

// ─────────────────────────────────────────────────────────────────────
// 3. El armado
// ─────────────────────────────────────────────────────────────────────

const esc = s => String(s).replace(/\|/g, '\\|');
const ancla = s => s.toLowerCase().replace(/[^a-z0-9áéíóúñ\s-]/g, '').trim().replace(/\s+/g, '-');

function tipoLegible(c) {
  // int(11) y int son el mismo tipo dicho de dos maneras (MariaDB y
  // MySQL 8). Se muestra la corta para que el documento se lea igual
  // venga de donde venga.
  return c.COLUMN_TYPE.replace(/\b(tinyint|smallint|mediumint|int|bigint)\(\d+\)/g, '$1');
}

function tablaDeColumnas(info, nombreTabla) {
  const l = ['| Columna | Tipo | Nulo | Llave | Notas |', '|---|---|---|---|---|'];
  for (const c of info.columnas) {
    const fk = info.fks.find(f => f.COLUMN_NAME === c.COLUMN_NAME);
    const marcas = [];
    if (c.COLUMN_KEY === 'PRI') marcas.push('PK');
    if (c.COLUMN_KEY === 'UNI') marcas.push('única');
    if (fk) marcas.push(`→ \`${fk.REFERENCED_TABLE_NAME}.${fk.REFERENCED_COLUMN_NAME}\``);
    const notas = [];
    if (/auto_increment/i.test(c.EXTRA)) notas.push('se numera sola');
    if (c.COLUMN_DEFAULT !== null && String(c.COLUMN_DEFAULT).toUpperCase() !== 'NULL')
      notas.push(`por omisión \`${String(c.COLUMN_DEFAULT).replace(/^'|'$/g, '')}\``);
    const propia = COLUMNAS[`${nombreTabla}.${c.COLUMN_NAME}`];
    if (propia) notas.push(`**${propia}**`);
    l.push(`| \`${c.COLUMN_NAME}\` | ${tipoLegible(c)} | ${c.IS_NULLABLE === 'YES' ? 'sí' : 'no'} | ` +
           `${marcas.join(' ') || ''} | ${esc(notas.join('; '))} |`);
  }
  return l.join('\n');
}

function seccionTabla(nombre, info) {
  const nota = TABLAS[nombre];
  const p = [];
  p.push(`### \`${nombre}\`\n`);
  p.push(nota ? nota.que : '> **SIN DESCRIBIR.** Esta tabla no tiene nota en ' +
                '`scripts/diccionarioDatos.js`. Agréguela ahí.');
  p.push('');
  if (nota && nota.ojo) p.push(`> **Ojo.** ${nota.ojo}\n`);
  p.push(`*${info.filas} renglón(es) · ${info.columnas.length} columnas · ${info.cotejacion}*\n`);
  p.push(tablaDeColumnas(info, nombre));
  p.push('');

  const idxReales = info.indices.filter(i => i.nombre !== 'PRIMARY');
  if (idxReales.length) {
    p.push('**Índices:** ' + idxReales.map(i =>
      `\`${i.nombre}\` (${i.cols.join(', ')})${i.unico ? ' *única*' : ''}`).join(' · ') + '\n');
  }
  if (info.apuntan.length) {
    p.push('**Le apuntan:** ' + info.apuntan.map(f =>
      `\`${f.TABLE_NAME}.${f.COLUMN_NAME}\``).join(', ') + '\n');
  }
  if (info.disparadores.length) {
    p.push('**Disparadores:** ' + info.disparadores.map(d =>
      `\`${d.TRIGGER_NAME}\` (${d.ACTION_TIMING} ${d.EVENT_MANIPULATION})`).join(' · ') + '\n');
  }
  return p.join('\n');
}

function armar(retrato) {
  const { base, version } = retrato;
  const hoy = new Date().toISOString().slice(0, 10);
  const total = Object.keys(base).length;
  const totalCols = Object.values(base).reduce((a, t) => a + t.columnas.length, 0);
  const totalFks = Object.values(base).reduce((a, t) => a + t.fks.length, 0);

  const d = [];
  d.push('# Diccionario de datos — Transportes Salas\n');
  // No se escribe el nombre de la base: el de produccion lleva dentro
  // el identificador de la cuenta de hosting, y este documento se
  // versiona. El motor basta para saber contra cual se genero.
  d.push(`Generado el ${hoy} contra ${version}.`);
  d.push(`**${total} tablas · ${totalCols} columnas · ${totalFks} llaves foráneas.**\n`);
  d.push('Este documento se genera; no se edita a mano. Para rehacerlo:\n');
  d.push('```\nnode scripts/diccionarioDatos.js\n```\n');
  d.push('La estructura (tablas, columnas, tipos, llaves, índices, disparadores y conteos) se ' +
         'lee de la base cada vez. Las descripciones y los avisos están escritos a mano dentro ' +
         'de `scripts/diccionarioDatos.js`: si agrega una tabla y no le escribe su nota ahí, ' +
         'aparecerá marcada como **SIN DESCRIBIR**.\n');
  d.push('Los conteos de renglones son del momento en que se generó y cambian solos.\n');

  d.push('---\n');
  d.push('## Antes de usar esta base, lea esto\n');
  d.push('Seis cosas que no se deducen mirando el esquema y que han costado errores reales.\n');
  AVISOS.forEach(([t, c], i) => d.push(`**${i + 1}. ${t}**\n\n${c}\n`));

  d.push('---\n');
  d.push('## Índice\n');
  for (const m of MODULOS) {
    d.push(`- **[${m.titulo}](#${ancla(m.titulo)})** — ${m.tablas.length} tablas`);
  }
  d.push('');

  const cubiertas = new Set();
  for (const m of MODULOS) {
    d.push('---\n');
    d.push(`## ${m.titulo}\n`);
    d.push(`${m.resumen}\n`);
    for (const t of m.tablas) {
      cubiertas.add(t);
      if (!base[t]) { d.push(`### \`${t}\`\n\n> **NO EXISTE EN LA BASE.** Quedó listada en el ` +
                             'generador pero la tabla ya no está.\n'); continue; }
      d.push(seccionTabla(t, base[t]));
    }
  }

  const sueltas = Object.keys(base).filter(t => !cubiertas.has(t));
  if (sueltas.length) {
    d.push('---\n');
    d.push('## Tablas sin módulo\n');
    d.push('Existen en la base pero nadie las puso en un módulo del generador. ' +
           'Probablemente sean nuevas.\n');
    sueltas.forEach(t => d.push(seccionTabla(t, base[t])));
  }

  // Apéndices
  d.push('---\n');
  d.push('## Apéndice A — Tablas vacías\n');
  const vacias = Object.entries(base).filter(([, v]) => v.filas === 0).map(([k]) => k);
  d.push(`${vacias.length} de ${total} tablas están vacías. Una tabla vacía no es ` +
         'necesariamente un error: puede ser un módulo que todavía no se usa.\n');
  d.push(vacias.map(t => `\`${t}\``).join(', ') + '\n');

  d.push('## Apéndice B — Mapa de llaves foráneas\n');
  d.push('| Desde | Hacia |', '|---|---|');
  Object.entries(base).forEach(([t, v]) => v.fks.forEach(f =>
    d.push(`| \`${t}.${f.COLUMN_NAME}\` | \`${f.REFERENCED_TABLE_NAME}.${f.REFERENCED_COLUMN_NAME}\` |`)));
  d.push('');

  d.push('## Apéndice C — Disparadores\n');
  const tds = Object.entries(base).flatMap(([t, v]) =>
    v.disparadores.map(x => `- \`${x.TRIGGER_NAME}\` — ${x.ACTION_TIMING} ${x.EVENT_MANIPULATION} en \`${t}\``));
  d.push(tds.length ? tds.join('\n') + '\n'
    : '> **No hay ninguno.** Si esto se generó contra desarrollo, revise que la última ' +
      'resiembra haya traído los disparadores: un volcado de solo tablas y datos los pierde.\n');

  d.push('## Apéndice D — Cotejaciones\n');
  const porCot = {};
  Object.entries(base).forEach(([t, v]) => (porCot[v.cotejacion] = porCot[v.cotejacion] || []).push(t));
  Object.entries(porCot).sort((a, b) => b[1].length - a[1].length).forEach(([c, ts]) => {
    d.push(`**${c}** — ${ts.length} tabla(s)\n`);
    d.push(ts.map(t => `\`${t}\``).join(', ') + '\n');
  });

  return d.join('\n');
}


// Devuelve el esquema YA FUSIONADO con las descripciones escritas a
// mano. Es lo que consume scripts/diccionarioExcel.py: asi la hoja de
// calculo y el Markdown salen de la misma fuente y no pueden decir
// cosas distintas.
function paraJson(retrato) {
  const { base, version } = retrato;
  const mods = [];
  const cubiertas = new Set();
  for (const m of MODULOS) {
    const tablas = [];
    for (const t of m.tablas) {
      cubiertas.add(t);
      if (!base[t]) continue;
      const info = base[t];
      const nota = TABLAS[t] || {};
      tablas.push({
        nombre: t, que: nota.que || '', ojo: nota.ojo || '',
        filas: info.filas, cotejacion: info.cotejacion,
        columnas: info.columnas.map(c => {
          const fk = info.fks.find(f => f.COLUMN_NAME === c.COLUMN_NAME);
          const notas = [];
          if (/auto_increment/i.test(c.EXTRA)) notas.push('se numera sola');
          if (c.COLUMN_DEFAULT !== null && String(c.COLUMN_DEFAULT).toUpperCase() !== 'NULL')
            notas.push('por omisión ' + String(c.COLUMN_DEFAULT).replace(/^'|'$/g, ''));
          const propia = COLUMNAS[`${t}.${c.COLUMN_NAME}`];
          if (propia) notas.push(propia);
          return {
            nombre: c.COLUMN_NAME, tipo: tipoLegible(c), nulo: c.IS_NULLABLE === 'YES',
            llave: c.COLUMN_KEY === 'PRI' ? 'PK' : (c.COLUMN_KEY === 'UNI' ? 'única' : ''),
            apunta: fk ? `${fk.REFERENCED_TABLE_NAME}.${fk.REFERENCED_COLUMN_NAME}` : '',
            propia: propia || '', notas: notas.join('; ') };
        }),
        indices: info.indices.filter(i => i.nombre !== 'PRIMARY')
          .map(i => ({ nombre: i.nombre, unico: i.unico, cols: i.cols.join(', ') })),
        disparadores: info.disparadores.map(d => ({
          nombre: d.TRIGGER_NAME, cuando: `${d.ACTION_TIMING} ${d.EVENT_MANIPULATION}` })),
      });
    }
    mods.push({ titulo: m.titulo, resumen: m.resumen, tablas });
  }
  const fks = [];
  Object.entries(base).forEach(([t, v]) => v.fks.forEach(f => fks.push({
    desdeTabla: t, desdeColumna: f.COLUMN_NAME,
    haciaTabla: f.REFERENCED_TABLE_NAME, haciaColumna: f.REFERENCED_COLUMN_NAME })));

  return {
    generado: new Date().toISOString().slice(0, 10), version,
    totales: {
      tablas: Object.keys(base).length,
      columnas: Object.values(base).reduce((a, t) => a + t.columnas.length, 0),
      fks: fks.length,
      vacias: Object.values(base).filter(t => t.filas === 0).length,
    },
    avisos: AVISOS.map(([t, c]) => ({ titulo: t, cuerpo: c })),
    modulos: mods,
    fks,
    sinModulo: Object.keys(base).filter(t => !cubiertas.has(t)),
  };
}

(async () => {
  const i = process.argv.indexOf('--salida');
  const salida = i > -1 ? process.argv[i + 1] : path.join('docs', 'DICCIONARIO_DATOS.md');
  const retrato = await retratar();

  const faltan = Object.keys(retrato.base).filter(t => !TABLAS[t]);
  const texto = armar(retrato);

  fs.mkdirSync(path.dirname(salida), { recursive: true });
  fs.writeFileSync(salida, texto, 'utf8');

  // --json escribe los mismos datos en crudo, para la hoja de calculo.
  const j = process.argv.indexOf('--json');
  if (j > -1) {
    const archivoJson = process.argv[j + 1];
    fs.mkdirSync(path.dirname(archivoJson), { recursive: true });
    fs.writeFileSync(archivoJson, JSON.stringify(paraJson(retrato), null, 1), 'utf8');
    console.log(`datos en crudo -> ${archivoJson}`);
  }
  console.log(`${Object.keys(retrato.base).length} tablas -> ${salida} ` +
              `(${texto.split('\n').length} líneas)`);
  if (faltan.length) console.log('SIN DESCRIBIR: ' + faltan.join(', '));
  process.exit(0);
})().catch(e => { console.error('ERROR', e.message); process.exit(1); });
