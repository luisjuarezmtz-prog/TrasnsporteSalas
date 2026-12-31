# Diccionario de datos — Transportes Salas

Generado el 2026-12-28 contra 12.3.4-MariaDB-log.
**86 tablas · 773 columnas · 73 llaves foráneas.**

Este documento se genera; no se edita a mano. Para rehacerlo:

```
node scripts/diccionarioDatos.js
```

La estructura (tablas, columnas, tipos, llaves, índices, disparadores y conteos) se lee de la base cada vez. Las descripciones y los avisos están escritos a mano dentro de `scripts/diccionarioDatos.js`: si agrega una tabla y no le escribe su nota ahí, aparecerá marcada como **SIN DESCRIBIR**.

Los conteos de renglones son del momento en que se generó y cambian solos.

---

## Antes de usar esta base, lea esto

Seis cosas que no se deducen mirando el esquema y que han costado errores reales.

**1. `caja_ahorro.monto` NO es el dinero ahorrado**

Es el **descuento que la nómina aplica cada semana**. El dinero realmente guardado es la suma de `caja_ahorro_abonos.MONTO_ABONO`. Confundirlos fue un error real en producción: el cierre de año repartía el descuento semanal como si fuera el ahorro de todo el año. Lo mismo aplica a `caja_ahorro_externo.monto` y `caja_ahorro_externo_abonos`.

**2. Los permisos se abren solos si no hay renglón**

Las consultas usan `COALESCE(p.CAN_VIEW, 1) = 1`. Un rol **sin renglón** en `role_module_permissions` para un módulo **lo ve**. Para esconder algo no basta con no darlo de alta: hay que poner el renglón con `CAN_VIEW = 0`.

**3. El rol de un usuario NO sale de `sesiones.ID_ROLE`**

Sale de `dw_employees.ID_ROLE`, llegando por `users.ID_DW_EMPLOYEE`. La columna `sesiones.ID_ROLE` es una copia tomada al iniciar sesión y puede quedar vieja.

**4. `users` se une a `dw_employees` por `ID_DW_EMPLOYEE`, no por `ID_EMPLOYEE`**

La unión correcta es `users.ID_DW_EMPLOYEE = dw_employees.ID_DW_EMPLOYEE`. Unirlas por `dw_employees.ID_EMPLOYEE` **también devuelve resultados** —cuadra con parte de los usuarios por coincidencia de numeración— y pierde el resto sin dar ningún error. No hay llave foránea declarada que lo impida.

**5. Producción corre en UTC; la aplicación piensa en hora de México**

El servidor de base de producción está en UTC (MariaDB), el de desarrollo en hora local (MySQL 8). Toda fecha/hora guardada por el servidor queda en la hora del servidor. `utils/bitacora.js` mide ese desfase contra la base en vez de suponerlo.

**6. Veinticinco tablas de producción siguen en `latin1`**

Entre ellas `checks`, `payroll` y `proveedores`. Los acentos del español caben, pero un carácter fuera de latin1 se estropea al guardarlo. Las tablas nuevas se crean en `utf8mb4`. Mezclar cotejaciones en un `UNION` o un `JOIN` provoca *Illegal mix of collations*: por eso algunas consultas traen los nombres en una consulta aparte en vez de unirse a `c_system_modules`.

---

## Índice

- **[Gestión de Viajes](#gestión-de-viajes)** — 8 tablas
- **[Control de Tarimas](#control-de-tarimas)** — 2 tablas
- **[Empleados](#empleados)** — 11 tablas
- **[Nómina y Préstamos](#nómina-y-préstamos)** — 7 tablas
- **[Personal Externo](#personal-externo)** — 8 tablas
- **[Cierre de Año](#cierre-de-año)** — 2 tablas
- **[Flotilla — Check de Cajas](#flotilla-check-de-cajas)** — 7 tablas
- **[Flotilla — Tráileres](#flotilla-tráileres)** — 10 tablas
- **[Flotilla — Mantenimiento](#flotilla-mantenimiento)** — 4 tablas
- **[Cuentas por Cobrar](#cuentas-por-cobrar)** — 2 tablas
- **[Cuentas por Pagar y Proveedores](#cuentas-por-pagar-y-proveedores)** — 8 tablas
- **[Banco](#banco)** — 3 tablas
- **[Comprobación de Gastos](#comprobación-de-gastos)** — 4 tablas
- **[Seguridad y Administración](#seguridad-y-administración)** — 7 tablas
- **[Sistema](#sistema)** — 3 tablas

---

## Gestión de Viajes

El corazón operativo: las órdenes de compra que representan cada viaje, su avance por estados y los movimientos que se le pagan al operador.

### `purchases_orders`

Una orden de compra es, en este sistema, **un viaje**. Guarda a qué CEDIS va, cuándo sale, cuándo se entrega, cuándo se paga, cuánta carga lleva y en qué estado va.

> **Ojo.** `ID_STATUS_ORDER` avanza a mano desde la pantalla de Viajes. En desarrollo existía un evento de base (`evt_actualizar_status_compras`) que cada 5 minutos marcaba como entregadas las que ya habían pasado su hora; **en producción ese evento no existe y el programador de eventos está apagado**.

*2093 renglón(es) · 18 columnas · utf8mb4_general_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_PURCHASE_ORDER` | int | no | PK | se numera sola |
| `PURCHASE_ORDER` | int | no |  |  |
| `ORDER_DATE` | date | no |  |  |
| `DELIVERY_DATE` | date | no |  |  |
| `PAYMENT_DATE` | date | sí |  |  |
| `DELIVERY_TIME` | time | no |  |  |
| `ID_CEDI` | int | no | → `c_cedis.ID_CEDI` |  |
| `CLAVE` | int | no |  |  |
| `ID_STATUS_ORDER` | int | sí | → `status_orders.ID_STATUS_ORDER` | **Avanza a mano; en producción no hay evento que lo mueva solo.** |
| `TRAVEL_COST` | int | sí |  |  |
| `COST_EXPENSES` | int | sí |  |  |
| `INVOICE_INTER` | varchar(30) | sí |  |  |
| `NUM_TOTOPOS` | int | sí |  |  |
| `NUM_TOSTADAS` | int | sí |  |  |
| `TOTAL_TARIMAS` | int | sí |  |  |
| `USERNAME` | varchar(20) | sí |  |  |
| `CREATION_DATE` | timestamp | sí |  |  |
| `FISICO` | int | sí |  |  |

**Índices:** `purchases_orders_c_cedis_ID_CEDI_fk` (ID_CEDI) · `purchases_orders_status_orders_ID_STATUS_ORDER_fk` (ID_STATUS_ORDER)

**Le apuntan:** `comprobacion_gastos.ID_PURCHASE_ORDER`, `purchases_orders_historys.ID_PURCHASE_ORDER`

### `purchases_orders_historys`

El rastro de cada cambio de estado de una orden: quién lo hizo y cuándo. Es lo que permite reconstruir la vida de un viaje.

*6087 renglón(es) · 6 columnas · utf8mb4_general_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_PURCHASE_ORDER_HISTORY` | int | no | PK | se numera sola |
| `ID_PURCHASE_ORDER` | int | sí | → `purchases_orders.ID_PURCHASE_ORDER` |  |
| `ID_EMPLOYEE` | int | sí | → `employees.ID_EMPLOYEE` |  |
| `STATUS_ORDER` | int | sí |  |  |
| `USERNAME` | varchar(50) | sí |  |  |
| `CREATION_DATE` | timestamp | sí |  |  |

**Índices:** `FK_EMPLOYEES` (ID_EMPLOYEE) · `PURCHASE_ORDER` (ID_PURCHASE_ORDER)

### `status_orders`

Catálogo de los estados por los que pasa un viaje.

*5 renglón(es) · 2 columnas · utf8mb4_general_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_STATUS_ORDER` | int | no | PK | se numera sola |
| `STATUS_NAME` | varchar(50) | sí |  |  |

**Le apuntan:** `purchases_orders.ID_STATUS_ORDER`

### `agenda_eventos`

La vista de calendario de las entregas. Cada renglón es una entrega programada, con su CEDIS y su empleado.

*1739 renglón(es) · 8 columnas · utf8mb4_general_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_AGENDA` | int | no | PK | se numera sola |
| `ID_PURCHASE_ORDER` | int | sí | única |  |
| `ORDEN_COMPRA` | varchar(100) | sí |  |  |
| `FECHA_ENTREGA` | date | sí |  |  |
| `HORA_ENTREGA` | time | sí |  |  |
| `CEDIS` | varchar(150) | sí |  |  |
| `EMPLEADO` | varchar(150) | sí |  |  |
| `ESTATUS` | varchar(50) | sí |  |  |

**Índices:** `ID_PURCHASE_ORDER` (ID_PURCHASE_ORDER) *única*

### `travels_movements`

Los movimientos que se le pagan al operador por viaje (casetas, maniobras y demás), que después entran a su nómina.

*1718 renglón(es) · 8 columnas · utf8mb4_general_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_TRAVEL_MOVEMENT` | int | no | PK | se numera sola |
| `ID_EMPLOYEE` | int | sí | → `employees.ID_EMPLOYEE` |  |
| `ID_TYPE_MOTION` | int | sí | → `c_type_motions.ID_TYPE_MOTION` |  |
| `MOVEMENT_DATE` | date | sí |  |  |
| `NUM_MOVEMENT` | int | sí |  |  |
| `AMOUNT` | int | sí |  |  |
| `USERNAME` | varchar(50) | sí |  |  |
| `CREATION_DATE` | date | sí |  |  |

**Índices:** `FK_C_TYPE_MOTIONS` (ID_TYPE_MOTION) · `FK_EMPLOYEE` (ID_EMPLOYEE)

### `c_type_motions`

Catálogo de tipos de movimiento, con el importe que cada uno paga por omisión.

*2 renglón(es) · 4 columnas · utf8mb4_general_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_TYPE_MOTION` | int | no | PK | se numera sola |
| `NAME_MOTION` | varchar(50) | sí |  |  |
| `AMOUNT` | int | sí |  |  |
| `STATUS` | tinyint | no |  | por omisión `1` |

**Le apuntan:** `travels_movements.ID_TYPE_MOTION`

### `c_cedis`

Los centros de distribución a los que se viaja. Cada uno trae el costo del viaje y el de gastos, que es de donde salen las cifras al capturar una orden.

> **Ojo.** `ID_TYPE_TRIP` distingue local de foráneo, y de eso depende cómo se factura el viaje en Cuentas por Cobrar.

*27 renglón(es) · 7 columnas · utf8mb4_general_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_CEDI` | int | no | PK | se numera sola |
| `REGION` | int | no |  |  |
| `CEDI_NAME` | varchar(50) | no |  |  |
| `ID_TYPE_TRIP` | int | sí | → `c_type_of_trip.ID_TYPE_TRIP` | **Local o foráneo. Decide cómo se factura.** |
| `TRAVEL_COST` | int | sí |  |  |
| `COST_EXPENSES` | int | sí |  |  |
| `STATUS` | tinyint | no |  | por omisión `1` |

**Índices:** `c_cedis_c_type_of_trip_ID_TYPE_TRIP_fk` (ID_TYPE_TRIP)

**Le apuntan:** `pallets_registrations.ID_CEDI`, `purchases_orders.ID_CEDI`

### `c_type_of_trip`

Catálogo de dos renglones: viaje local o foráneo.

*2 renglón(es) · 2 columnas · utf8mb4_general_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_TYPE_TRIP` | int | no | PK | se numera sola |
| `TYPE` | varchar(30) | sí |  |  |

**Le apuntan:** `c_cedis.ID_TYPE_TRIP`

---

## Control de Tarimas

Cuántas tarimas salieron, cuántas regresaron y cuántas faltan, por entrega.

### `pallets_registrations`

El registro de tarimas de una entrega: cuántas se llevaron, cuántas ampara el vale y cuántas faltaron.

*354 renglón(es) · 11 columnas · utf8mb4_general_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_PALLET_REGISTRATION` | int | no | PK | se numera sola |
| `INVOICE_INTER` | varchar(30) | sí |  |  |
| `ID_CEDI` | int | sí | → `c_cedis.ID_CEDI` |  |
| `ID_EMPLOYEE` | int | sí | → `employees.ID_EMPLOYEE` |  |
| `DELIVERY_DATE` | date | sí |  |  |
| `NUM_TARIMAS` | int | sí |  |  |
| `NUM_VALE` | int | sí |  |  |
| `TARIMAS_VALE` | int | sí |  |  |
| `FALTANTE_TARIMA` | int | sí |  |  |
| `USERNAME` | varchar(50) | sí |  |  |
| `CREATION_DATE` | timestamp | sí |  |  |

**Índices:** `FK_C_CEDIS` (ID_CEDI) · `FK_EMPLOYEEE` (ID_EMPLOYEE)

### `pallets_registrations_history`

Cada devolución parcial de tarimas contra un registro. El faltante del registro se recalcula a partir de estos renglones.

*356 renglón(es) · 7 columnas · utf8mb4_general_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_PALLETS_REG_HISTORY` | int | no | PK | se numera sola |
| `ID_PALLET_REGISTRATION` | int | sí |  |  |
| `ID_EMPLOYEE` | int | sí |  |  |
| `NUM_TARIMAS` | int | sí |  |  |
| `NUM_VALE` | int | sí |  |  |
| `USERNAME` | varchar(50) | sí |  |  |
| `CREATION_DATE` | timestamp | sí |  |  |

---

## Empleados

El expediente de la gente de planta: datos personales, documentos, cuenta bancaria y vacaciones.

### `employees`

El expediente del personal de planta: nombre, RFC, CURP, IMSS, domicilio, salario y contactos de emergencia.

> **Ojo.** `FECHA_INGRESO` está **vacía en los 34 empleados de producción**, y es de donde el módulo de Vacaciones saca los años de servicio. Sin ella no puede calcular los días que corresponden. `OPERADOR` marca a quien maneja, que es a quien se le asignan viajes.

*34 renglón(es) · 31 columnas · utf8mb4_general_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_EMPLOYEE` | int | no | PK | se numera sola |
| `ID_EMPLOYEE_TYPE` | int | sí | → `c_employee_types.ID_EMPLOYEE_TYPE` |  |
| `ID_CONTRACT_TYPE` | int | sí | → `c_contract_types.ID_CONTRACT_TYPE` |  |
| `ID_EDUCATION` | int | sí | → `c_educations.ID_EDUCATION` |  |
| `ID_GENDER` | int | sí | → `c_genders.ID_GENDER` |  |
| `STATUS` | tinyint | sí |  |  |
| `OPERADOR` | int | sí |  | **Marca a quien maneja.** |
| `FIRST_NAME` | varchar(50) | sí |  |  |
| `MIDDLE_NAME` | varchar(50) | sí |  |  |
| `PARENTAL_LAST` | varchar(50) | sí |  |  |
| `MOTHER_LAST` | varchar(50) | sí |  |  |
| `RFC` | varchar(13) | sí |  |  |
| `CURP` | varchar(18) | sí |  |  |
| `MAIL` | varchar(50) | sí |  |  |
| `IMSS` | varchar(15) | sí |  |  |
| `SALARY` | float | sí |  | **Dato sensible.** |
| `BIRTHPLACE` | varchar(50) | sí |  |  |
| `BIRTHDAY` | date | sí |  |  |
| `FECHA_INGRESO` | date | sí |  | **Base del cálculo de vacaciones. Vacía en producción.** |
| `STATE` | varchar(50) | sí |  |  |
| `STREET` | varchar(50) | sí |  |  |
| `EXTERIOR_NUMBER` | varchar(20) | sí |  |  |
| `INTERIOR_NUMBER` | varchar(20) | sí |  |  |
| `COLONIA` | varchar(50) | sí |  |  |
| `CITY` | varchar(30) | sí |  |  |
| `POST_CODE` | int | sí |  |  |
| `CELL_PHONE` | varchar(15) | sí |  |  |
| `HOME_PHONE` | varchar(15) | sí |  |  |
| `EMERGENCY_CONTACT` | varchar(50) | sí |  |  |
| `EMERGENCY_NUMBER` | varchar(12) | sí |  |  |
| `PHOTO_PATH` | varchar(255) | sí |  |  |

**Índices:** `C_CONTRACT_TYPE` (ID_CONTRACT_TYPE) · `C_EDUCATIONS` (ID_EDUCATION) · `C_EMPLOYEES_TYPES` (ID_EMPLOYEE_TYPE) · `C_GENDERS` (ID_GENDER)

**Le apuntan:** `comprobacion_gastos.ID_EMPLOYEE`, `comprobacion_gastos_rubros.ID_EMPLOYEE`, `dw_employees.ID_EMPLOYEE`, `employee_bank_accounts.ID_EMPLOYEE`, `employee_documents.ID_EMPLOYEE`, `pallets_registrations.ID_EMPLOYEE`, `payroll.ID_EMPLOYEE`, `purchases_orders_historys.ID_EMPLOYEE`, `reg_prestamos.ID_EMPLEADO`, `travels_movements.ID_EMPLOYEE`

### `dw_employees`

La tabla que le pone rol a un empleado. Es el puente entre `users` y `c_roles`: sin renglón aquí, un usuario no tiene rol.

> **Ojo.** Es el único lugar donde vive el rol de verdad. Ver el aviso sobre la unión correcta.

*26 renglón(es) · 4 columnas · utf8mb4_general_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_DW_EMPLOYEE` | int | no | PK | se numera sola |
| `ID_EMPLOYEE` | int | sí | → `employees.ID_EMPLOYEE` |  |
| `ID_ROLE` | int | sí | → `c_roles.ID_ROLE` |  |
| `CREATION_DATE` | timestamp | sí |  |  |

**Índices:** `C_ROLES` (ID_ROLE) · `EMPLOYEES` (ID_EMPLOYEE)

### `employee_bank_accounts`

Cuenta, tarjeta y CLABE de un empleado, para la dispersión de nómina.

*2 renglón(es) · 7 columnas · latin1_swedish_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_BANK_ACCOUNT` | int | no | PK | se numera sola |
| `ID_EMPLOYEE` | int | no | → `employees.ID_EMPLOYEE` |  |
| `TIPO_CUENTA` | enum('PRINCIPAL','PROVISIONAL') | no |  |  |
| `ACCOUNT_NUMBER` | varchar(30) | sí |  |  |
| `CARD_NUMBER` | varchar(30) | sí |  |  |
| `CLABE` | varchar(18) | sí |  |  |
| `CREATION_DATE` | timestamp | no |  | por omisión `current_timestamp()` |

**Índices:** `uq_empleado_tipo_cuenta` (ID_EMPLOYEE, TIPO_CUENTA) *única*

### `employee_documents`

Archivos del expediente de un empleado, clasificados por tipo de documento.

*0 renglón(es) · 6 columnas · latin1_swedish_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_DOCUMENT` | int | no | PK | se numera sola |
| `ID_EMPLOYEE` | int | no | → `employees.ID_EMPLOYEE` |  |
| `ID_DOCUMENT_TYPE` | int | no | → `c_document_types.ID_DOCUMENT_TYPE` |  |
| `FILE_PATH` | varchar(255) | no |  |  |
| `FILE_NAME` | varchar(255) | no |  |  |
| `UPLOAD_DATE` | timestamp | no |  | por omisión `current_timestamp()` |

**Índices:** `ID_DOCUMENT_TYPE` (ID_DOCUMENT_TYPE) · `ID_EMPLOYEE` (ID_EMPLOYEE)

### `vacaciones`

Las solicitudes de vacaciones: periodo pedido, días, y el circuito de autorización.

*0 renglón(es) · 13 columnas · utf8mb4_uca1400_ai_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_VACACION` | int | no | PK | se numera sola |
| `ID_EMPLOYEE` | int | no |  |  |
| `ANIO_SERVICIO` | int | no |  |  |
| `FECHA_INICIO` | date | no |  |  |
| `FECHA_FIN` | date | no |  |  |
| `DIAS` | int | no |  |  |
| `MOTIVO` | varchar(255) | sí |  |  |
| `ESTATUS` | tinyint | no |  | por omisión `0` |
| `USUARIO_SOLICITA` | varchar(50) | sí |  |  |
| `FECHA_SOLICITUD` | datetime | no |  |  |
| `USUARIO_AUTORIZA` | varchar(50) | sí |  |  |
| `FECHA_AUTORIZACION` | datetime | sí |  |  |
| `COMENTARIO` | varchar(255) | sí |  |  |

**Índices:** `idx_vac_empleado` (ID_EMPLOYEE, ANIO_SERVICIO) · `idx_vac_estatus` (ESTATUS)

### `c_vacaciones_dias`

La tabla de la ley: a partir de cuántos años de servicio, cuántos días de vacaciones corresponden.

> **Ojo.** `ANIOS_DESDE` es un **piso, no un valor exacto**: se busca el renglón mayor que no pase de los años cumplidos.

*11 renglón(es) · 3 columnas · utf8mb4_uca1400_ai_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_VACACIONES_DIAS` | int | no | PK | se numera sola |
| `ANIOS_DESDE` | int | no | única | **Piso de años de servicio, no valor exacto.** |
| `DIAS` | int | no |  |  |

**Índices:** `uq_vacaciones_anios` (ANIOS_DESDE) *única*

### `c_document_types`

Catálogo de tipos de documento del expediente de empleados.

*9 renglón(es) · 3 columnas · latin1_swedish_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_DOCUMENT_TYPE` | int | no | PK | se numera sola |
| `DOCUMENT_TYPE_NAME` | varchar(100) | no | única |  |
| `STATUS` | tinyint | no |  | por omisión `1` |

**Índices:** `uq_document_type_name` (DOCUMENT_TYPE_NAME) *única*

**Le apuntan:** `employee_documents.ID_DOCUMENT_TYPE`

### `c_employee_types`

Catálogo de tipos de empleado.

*3 renglón(es) · 3 columnas · utf8mb4_general_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_EMPLOYEE_TYPE` | int | no | PK | se numera sola |
| `EMPLOYEE_TYPE_NAME` | varchar(50) | sí |  |  |
| `STATUS` | tinyint | no |  | por omisión `1` |

**Le apuntan:** `employees.ID_EMPLOYEE_TYPE`

### `c_contract_types`

Catálogo de tipos de contrato.

*2 renglón(es) · 3 columnas · utf8mb4_general_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_CONTRACT_TYPE` | int | no | PK | se numera sola |
| `CONTRACT_TYPE_NAME` | varchar(50) | sí |  |  |
| `STATUS` | tinyint | no |  | por omisión `1` |

**Le apuntan:** `employees.ID_CONTRACT_TYPE`

### `c_educations`

Catálogo de niveles de estudios.

*7 renglón(es) · 3 columnas · utf8mb4_general_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_EDUCATION` | int | no | PK | se numera sola |
| `EDUCATION_NAME` | varchar(50) | sí |  |  |
| `STATUS` | tinyint | no |  | por omisión `1` |

**Le apuntan:** `employees.ID_EDUCATION`

### `c_genders`

Catálogo de sexo.

*2 renglón(es) · 3 columnas · utf8mb4_general_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_GENDER` | int | no | PK | se numera sola |
| `GENDER_NAME` | varchar(50) | sí |  |  |
| `STATUS` | tinyint | no |  | por omisión `1` |

**Le apuntan:** `employees.ID_GENDER`, `personal_externo.ID_GENDER`

---

## Nómina y Préstamos

El cálculo semanal de nómina, su dispersión bancaria, los préstamos al personal de planta y la caja de ahorro.

### `payroll`

Un renglón por empleado y por periodo: sueldo, bonos, aguinaldo, descuentos y el neto que se le deposita.

> **Ojo.** Los descuentos no son intercambiables: `CASHIER_DISCOUNT` es la caja de ahorro, `ABONO_PRESTAMO` es el abono al préstamo y `DISCOUNT_LOANS_ABSENCES` son faltas. Revolverlos descuadra tanto la nómina como el cierre de año.

*830 renglón(es) · 19 columnas · latin1_swedish_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_PAYROLL` | int | no | PK | se numera sola |
| `ID_EMPLOYEE` | int | sí | → `employees.ID_EMPLOYEE` |  |
| `ID_PSTATUS` | int | sí | → `payroll_status.ID_PSTATUS` |  |
| `PAYMENT_DATE` | date | sí |  |  |
| `PERIOD_START` | date | sí |  |  |
| `PERIOD_END` | date | sí |  |  |
| `GROSS_SALARY` | float | sí |  |  |
| `TOTAL_BONUSES` | float | sí |  |  |
| `AGUINALDO` | decimal(10,2) | no |  | por omisión `0.00`; **Se captura a mano; no se calcula solo.** |
| `CASHIER_DISCOUNT` | float | sí |  | **Descuento de caja de ahorro.** |
| `INTERESES` | float | sí |  |  |
| `DESCUENTO_VENTA` | float | sí |  |  |
| `DISCOUNT_LOANS_ABSENCES` | float | sí |  | **Descuento por faltas.** |
| `ABONO_PRESTAMO` | int | sí |  | **Abono al préstamo descontado en este periodo.** |
| `NET_SALARY` | float | sí |  |  |
| `FOLIO` | varchar(50) | sí |  |  |
| `CREATION_DATE` | timestamp | sí |  |  |
| `STATUS_PAYROLL` | int | sí |  |  |
| `ID_DISPERSION` | int | sí |  | **Lote con el que se pagó; vacío mientras no se disperse.** |

**Índices:** `FK_IDEMPLOYEE` (ID_EMPLOYEE) · `idx_payroll_dispersion` (ID_DISPERSION) · `payroll_payroll_status_ID_PSTATUS_fk` (ID_PSTATUS)

### `payroll_status`

Catálogo de estados de un renglón de nómina (pagado, pendiente, cancelado).

*3 renglón(es) · 4 columnas · latin1_swedish_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_PSTATUS` | int | no | PK | se numera sola |
| `STATUS_NAME` | varchar(50) | sí |  |  |
| `USERNAME` | varchar(50) | sí |  |  |
| `CREATION_DATE` | timestamp | sí |  |  |

**Le apuntan:** `payroll.ID_PSTATUS`

### `nomina_dispersiones`

El lote con el que se pagó un grupo de renglones de nómina: folio, número de empleados, monto y referencia bancaria.

*33 renglón(es) · 8 columnas · utf8mb4_uca1400_ai_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_DISPERSION` | int | no | PK | se numera sola |
| `FOLIO` | varchar(50) | no |  |  |
| `NUM_EMPLEADOS` | int | no |  |  |
| `MONTO` | decimal(14,2) | no |  |  |
| `FECHA_PAGO` | date | no |  |  |
| `REFERENCIA` | varchar(100) | sí |  |  |
| `USUARIO` | varchar(30) | sí |  |  |
| `CREATION_DATE` | timestamp | sí |  | por omisión `current_timestamp()` |

**Índices:** `idx_dispersion_folio` (FOLIO)

### `reg_prestamos`

Los préstamos al personal de planta. Sin interés: lo prestado es lo que se cobra.

> **Ojo.** `ESTATUS` 1 es abierto y 0 cerrado. Un disparador lo cierra solo cuando el saldo llega a cero; no hay que cerrarlo a mano.

*34 renglón(es) · 7 columnas · latin1_swedish_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_PRESTAMO` | int | no | PK | se numera sola |
| `FOLIO` | varchar(50) | sí |  |  |
| `ID_EMPLEADO` | int | sí | → `employees.ID_EMPLOYEE` |  |
| `MONTO_PRESTAMO` | int | sí |  |  |
| `ESTATUS` | int | sí |  | **1 abierto, 0 cerrado. Lo cierra un disparador.** |
| `USUARIO` | varchar(30) | sí |  |  |
| `FECHA_CREACION` | timestamp | sí |  |  |

**Índices:** `FK_EMPLEADO` (ID_EMPLEADO)

**Le apuntan:** `abono_prestamos.ID_PRESTAMO`

**Disparadores:** `after_reg_prestamos_insert` (AFTER INSERT)

### `abono_prestamos`

Cada abono a un préstamo, con el saldo que quedó después de aplicarlo.

> **Ojo.** `MONTO_RESTANTE` es el saldo **después** de ese abono, así que el saldo vigente es el del abono más reciente, no una resta. El `FOLIO` dice de dónde vino el abono: los que genera el cierre de año llevan `CIERRE-<año>`.

*345 renglón(es) · 7 columnas · latin1_swedish_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_ABONO` | int | no | PK | se numera sola |
| `ID_PRESTAMO` | int | sí | → `reg_prestamos.ID_PRESTAMO` |  |
| `MONTO_ABONO` | int | sí |  |  |
| `MONTO_RESTANTE` | int | sí |  | **Saldo DESPUÉS de este abono.** |
| `USUARIO` | varchar(30) | sí |  |  |
| `FECHA_CREACION` | timestamp | sí |  |  |
| `FOLIO` | varchar(50) | sí |  | **Los del cierre de año llevan CIERRE-<año>.** |

**Índices:** `idx_prestamo_folio` (ID_PRESTAMO, FOLIO) *única*

**Disparadores:** `actualiza_estatus_prestamo_insert` (AFTER INSERT)

### `caja_ahorro`

Dice que una persona participa en la caja de ahorro de un año, y con qué descuento semanal.

> **Ojo.** Ver el primer aviso del documento: `monto` es el descuento, **no** el ahorro. Además, la nómina busca la caja del año en curso; un empleado sin renglón de ese año simplemente no ahorra, y nada lo avisa.

*20 renglón(es) · 4 columnas · latin1_swedish_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `id_caja_ahorro` | int | no | PK | se numera sola |
| `ID_EMPLOYEE` | int | sí |  |  |
| `monto` | int | sí |  | **Descuento semanal de nómina. NO es el ahorro.** |
| `ano` | int | sí |  |  |

**Índices:** `caja_ahorro_pk` (ID_EMPLOYEE, ano) *única*

**Le apuntan:** `caja_ahorro_abonos.ID_CAJA_AHORRO`

### `caja_ahorro_abonos`

Cada depósito real a la caja de ahorro de una persona. **Esta es la tabla del dinero.**

*0 renglón(es) · 6 columnas · utf8mb4_unicode_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_ABONO` | int | no | PK | se numera sola |
| `ID_CAJA_AHORRO` | int | no | → `caja_ahorro.id_caja_ahorro` |  |
| `MONTO_ABONO` | int | no |  |  |
| `CONCEPTO` | varchar(100) | sí |  |  |
| `USUARIO` | varchar(30) | sí |  |  |
| `FECHA_CREACION` | timestamp | no |  | por omisión `current_timestamp()` |

**Índices:** `idx_caja_ahorro_abonos_caja` (ID_CAJA_AHORRO)

---

## Personal Externo

Gente que no está en nómina pero a la que se le presta dinero y se le lleva caja de ahorro. Espejo del módulo de empleados, con una diferencia: aquí los préstamos cobran interés.

### `personal_externo`

Expediente de la gente que no está en nómina pero recibe préstamos y ahorra.

*5 renglón(es) · 24 columnas · utf8mb4_unicode_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_EXTERNO` | int | no | PK | se numera sola |
| `STATUS` | tinyint | no |  | por omisión `1` |
| `FIRST_NAME` | varchar(50) | no |  |  |
| `MIDDLE_NAME` | varchar(50) | sí |  |  |
| `PARENTAL_LAST` | varchar(50) | no |  |  |
| `MOTHER_LAST` | varchar(50) | sí |  |  |
| `ID_GENDER` | int | sí | → `c_genders.ID_GENDER` |  |
| `BIRTHDAY` | date | sí |  |  |
| `BIRTHPLACE` | varchar(50) | sí |  |  |
| `MAIL` | varchar(50) | sí |  |  |
| `RFC` | varchar(13) | sí |  |  |
| `CURP` | varchar(18) | sí |  |  |
| `STATE` | varchar(50) | sí |  |  |
| `CITY` | varchar(30) | sí |  |  |
| `COLONIA` | varchar(50) | sí |  |  |
| `STREET` | varchar(50) | sí |  |  |
| `EXTERIOR_NUMBER` | varchar(20) | sí |  |  |
| `INTERIOR_NUMBER` | varchar(20) | sí |  |  |
| `POST_CODE` | int | sí |  |  |
| `CELL_PHONE` | varchar(15) | sí |  |  |
| `HOME_PHONE` | varchar(15) | sí |  |  |
| `EMERGENCY_CONTACT` | varchar(50) | sí |  |  |
| `EMERGENCY_NUMBER` | varchar(12) | sí |  |  |
| `CREATION_DATE` | timestamp | sí |  | por omisión `current_timestamp()` |

**Índices:** `ID_GENDER` (ID_GENDER)

**Le apuntan:** `caja_ahorro_externo.ID_EXTERNO`, `personal_externo_bank_accounts.ID_EXTERNO`, `personal_externo_documents.ID_EXTERNO`, `reg_prestamos_externos.ID_EXTERNO`

### `personal_externo_bank_accounts`

Cuenta bancaria de una persona externa.

*0 renglón(es) · 7 columnas · utf8mb4_unicode_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_BANK_ACCOUNT` | int | no | PK | se numera sola |
| `ID_EXTERNO` | int | no | → `personal_externo.ID_EXTERNO` |  |
| `TIPO_CUENTA` | enum('PRINCIPAL','PROVISIONAL') | no |  |  |
| `ACCOUNT_NUMBER` | varchar(30) | sí |  |  |
| `CARD_NUMBER` | varchar(30) | sí |  |  |
| `CLABE` | varchar(18) | sí |  |  |
| `CREATION_DATE` | timestamp | sí |  | por omisión `current_timestamp()` |

**Índices:** `uq_externo_tipo_cuenta` (ID_EXTERNO, TIPO_CUENTA) *única*

### `personal_externo_documents`

Archivos del expediente de una persona externa.

*1 renglón(es) · 6 columnas · utf8mb4_unicode_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_DOCUMENT` | int | no | PK | se numera sola |
| `ID_EXTERNO` | int | no | → `personal_externo.ID_EXTERNO` |  |
| `ID_DOCUMENT_TYPE` | int | no | → `c_document_types_externo.ID_DOCUMENT_TYPE` |  |
| `FILE_PATH` | varchar(255) | no |  |  |
| `FILE_NAME` | varchar(255) | no |  |  |
| `UPLOAD_DATE` | timestamp | sí |  | por omisión `current_timestamp()` |

**Índices:** `ID_DOCUMENT_TYPE` (ID_DOCUMENT_TYPE) · `ID_EXTERNO` (ID_EXTERNO)

### `c_document_types_externo`

Catálogo de tipos de documento para personal externo.

*7 renglón(es) · 3 columnas · utf8mb4_unicode_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_DOCUMENT_TYPE` | int | no | PK | se numera sola |
| `DOCUMENT_TYPE_NAME` | varchar(100) | no | única |  |
| `STATUS` | tinyint | no |  | por omisión `1` |

**Índices:** `uq_document_type_externo_name` (DOCUMENT_TYPE_NAME) *única*

**Le apuntan:** `personal_externo_documents.ID_DOCUMENT_TYPE`

### `reg_prestamos_externos`

Préstamos a personal externo. A diferencia de los de planta, **estos sí cobran interés**.

> **Ojo.** `TASA_INTERES` es porcentaje por periodo y `PERIODICIDAD` dice de qué largo es el periodo. El interés se capitaliza por periodos transcurridos, no por días.

*4 renglón(es) · 9 columnas · utf8mb4_unicode_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_PRESTAMO` | int | no | PK | se numera sola |
| `FOLIO` | varchar(50) | sí |  |  |
| `ID_EXTERNO` | int | sí | → `personal_externo.ID_EXTERNO` |  |
| `MONTO_PRESTAMO` | int | sí |  |  |
| `PERIODICIDAD` | varchar(10) | no |  | por omisión `SEMANAL`; **Largo del periodo de interés.** |
| `TASA_INTERES` | decimal(5,2) | no |  | por omisión `3.00`; **Porcentaje por periodo.** |
| `ESTATUS` | int | sí |  | por omisión `1` |
| `USUARIO` | varchar(30) | sí |  |  |
| `FECHA_CREACION` | timestamp | sí |  |  |

**Índices:** `ID_EXTERNO` (ID_EXTERNO)

**Le apuntan:** `abono_prestamos_externos.ID_PRESTAMO`

**Disparadores:** `after_reg_prestamos_externos_insert` (AFTER INSERT)

### `abono_prestamos_externos`

Abonos a un préstamo externo, separando capital de interés y guardando cuántos periodos cubrió.

*6 renglón(es) · 9 columnas · utf8mb4_unicode_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_ABONO` | int | no | PK | se numera sola |
| `ID_PRESTAMO` | int | sí | → `reg_prestamos_externos.ID_PRESTAMO` |  |
| `MONTO_ABONO` | int | sí |  |  |
| `INTERES` | int | no |  | por omisión `0` |
| `PERIODOS` | int | no |  | por omisión `0` |
| `MONTO_RESTANTE` | int | sí |  |  |
| `USUARIO` | varchar(30) | sí |  |  |
| `FECHA_CREACION` | timestamp | sí |  |  |
| `FOLIO` | varchar(50) | sí |  |  |

**Índices:** `idx_prestamo_folio_externo` (ID_PRESTAMO, FOLIO) *única*

**Disparadores:** `actualiza_estatus_prestamo_externo_insert` (AFTER INSERT)

### `caja_ahorro_externo`

Participación de una persona externa en la caja de ahorro de un año.

*0 renglón(es) · 4 columnas · utf8mb4_unicode_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `id_caja_ahorro_externo` | int | no | PK | se numera sola |
| `ID_EXTERNO` | int | sí | → `personal_externo.ID_EXTERNO` |  |
| `monto` | int | sí |  | **Compromiso de aportación. NO es el ahorro.** |
| `ano` | int | sí |  |  |

**Índices:** `caja_ahorro_externo_pk` (ID_EXTERNO, ano) *única*

**Le apuntan:** `caja_ahorro_externo_abonos.ID_CAJA_AHORRO_EXTERNO`

### `caja_ahorro_externo_abonos`

Los depósitos reales a la caja de ahorro de un externo.

*0 renglón(es) · 5 columnas · utf8mb4_unicode_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_ABONO` | int | no | PK | se numera sola |
| `ID_CAJA_AHORRO_EXTERNO` | int | no | → `caja_ahorro_externo.id_caja_ahorro_externo` |  |
| `MONTO_ABONO` | int | no |  |  |
| `USUARIO` | varchar(30) | sí |  |  |
| `FECHA_CREACION` | timestamp | sí |  | por omisión `current_timestamp()` |

**Índices:** `ID_CAJA_AHORRO_EXTERNO` (ID_CAJA_AHORRO_EXTERNO)

---

## Cierre de Año

La operación anual que cruza lo ahorrado contra lo que cada quien debe, y decide qué pasa con el sobrante y con el faltante.

### `cierre_anio`

El encabezado de un cierre: año, ámbito (EMPLEADOS o EXTERNOS) y los totales de lo que se juntó, se aplicó, se arrastró, se condonó y se entregó.

> **Ojo.** La llave única es (ANIO, AMBITO): un año se cierra una sola vez por ámbito. Que exista el renglón es lo que marca el año como cerrado.

*2 renglón(es) · 12 columnas · utf8mb4_uca1400_ai_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_CIERRE` | int | no | PK | se numera sola |
| `ANIO` | int | no |  |  |
| `AMBITO` | varchar(20) | no |  |  |
| `USUARIO` | varchar(50) | sí |  |  |
| `FECHA_CIERRE` | datetime | no |  |  |
| `TOTAL_PERSONAS` | int | no |  | por omisión `0` |
| `TOTAL_CAJA` | int | no |  | por omisión `0` |
| `TOTAL_DEUDA` | int | no |  | por omisión `0` |
| `TOTAL_APLICADO` | int | no |  | por omisión `0` |
| `TOTAL_ARRASTRADO` | int | no |  | por omisión `0` |
| `TOTAL_CONDONADO` | int | no |  | por omisión `0` |
| `TOTAL_ENTREGADO` | int | no |  | por omisión `0` |

**Índices:** `uq_cierre_anio_ambito` (ANIO, AMBITO) *única*

**Le apuntan:** `cierre_anio_detalle.ID_CIERRE`

### `cierre_anio_detalle`

Qué pasó con cada persona en ese cierre: cuánto tenía ahorrado, cuánto debía, cuánto se le aplicó, y qué se decidió con el sobrante y con el faltante.

> **Ojo.** `ACCION_SOBRANTE` (NUEVA_CAJA o ENTREGAR) y `ACCION_DEUDA` (ARRASTRAR, DEJAR o CERRAR) son la decisión que se tomó. Ojo: el cierre **no renueva el ahorro del año siguiente** por su cuenta; a quien se lleva su dinero no se le abre caja nueva.

*24 renglón(es) · 14 columnas · utf8mb4_uca1400_ai_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_DETALLE` | int | no | PK | se numera sola |
| `ID_CIERRE` | int | no | → `cierre_anio.ID_CIERRE` |  |
| `ID_PERSONA` | int | no |  |  |
| `NOMBRE` | varchar(160) | sí |  |  |
| `CAJA` | int | no |  | por omisión `0` |
| `DEUDA` | int | no |  | por omisión `0` |
| `APLICADO` | int | no |  | por omisión `0` |
| `SOBRANTE` | int | no |  | por omisión `0` |
| `FALTANTE` | int | no |  | por omisión `0` |
| `ACCION_DEUDA` | varchar(20) | sí |  | **ARRASTRAR, DEJAR o CERRAR.** |
| `ACCION_SOBRANTE` | varchar(20) | sí |  | **NUEVA_CAJA o ENTREGAR.** |
| `ID_PRESTAMO_ORIGEN` | int | sí |  |  |
| `ID_PRESTAMO_NUEVO` | int | sí |  |  |
| `ID_CAJA_NUEVA` | int | sí |  |  |

**Índices:** `idx_cierre_detalle` (ID_CIERRE)

---

## Flotilla — Check de Cajas

La inspección física de una caja o remolque, con su dictamen, sus componentes, sus llantas y el mapa de daños.

### `checks`

La inspección física de una caja: datos fiscales de la unidad, dimensiones, dictamen y el archivo de la tarjeta de circulación.

> **Ojo.** Es la tabla más ancha de la base (57 columnas) y en producción sigue en `latin1`. La columna `id_marca_caja` es **chatarra**: quedó de un intento de julio de 2026, nunca se llenó y ningún código la usa; la marca que sí se usa es el texto `marca_caja`.

*0 renglón(es) · 59 columnas · latin1_swedish_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `id` | int | no | PK | se numera sola |
| `fecha` | date | no |  |  |
| `hora` | time | no |  |  |
| `no_economico` | varchar(50) | sí |  |  |
| `placa` | varchar(20) | sí |  |  |
| `marca` | varchar(50) | sí |  |  |
| `modelo` | varchar(50) | sí |  |  |
| `tipo_caja` | varchar(20) | sí |  |  |
| `numero_serie_vin` | varchar(50) | sí |  |  |
| `cliente_empresa` | varchar(150) | sí |  |  |
| `inspector` | varchar(100) | sí |  |  |
| `tipo_material_piso` | enum('MADERA','ALUMINIO','ACERO','OTRO') | sí |  |  |
| `tipo_material_piso_otro` | varchar(80) | sí |  |  |
| `condicion_piso` | enum('BUENO','REGULAR','MALO') | sí |  |  |
| `condicion_piso_observaciones` | text | sí |  |  |
| `observaciones_generales` | text | sí |  |  |
| `notas_adicionales` | text | sí |  |  |
| `dictamen_general` | enum('APTO','NO_APTO') | sí |  |  |
| `firma_inspector_nombre` | varchar(100) | sí |  |  |
| `razon_social` | varchar(150) | sí |  |  |
| `rfc` | varchar(20) | sí |  |  |
| `propietario_vehiculo` | varchar(150) | sí |  |  |
| `domicilio_calle` | varchar(120) | sí |  |  |
| `domicilio_numero` | varchar(20) | sí |  |  |
| `domicilio_colonia` | varchar(100) | sí |  |  |
| `domicilio_cp` | varchar(10) | sí |  |  |
| `domicilio_fiscal` | varchar(255) | sí |  |  |
| `niv_serie` | varchar(50) | sí |  |  |
| `modalidad` | varchar(80) | sí |  |  |
| `motor` | varchar(80) | sí |  |  |
| `marca_caja` | varchar(60) | sí |  | **Texto. Esta es la marca que el sistema sí usa.** |
| `id_marca_caja` | int | sí | → `c_marcas_caja.id_marca_caja` | **Columna muerta: nunca se llenó y ningún código la lee.** |
| `clase` | varchar(60) | sí |  |  |
| `combustible` | varchar(40) | sí |  |  |
| `tipo_caja_transmision` | varchar(40) | sí |  |  |
| `peso_vehicular` | varchar(30) | sí |  |  |
| `num_ejes` | varchar(10) | sí |  |  |
| `num_llantas` | varchar(10) | sí |  |  |
| `litros` | varchar(20) | sí |  |  |
| `toneladas` | varchar(20) | sí |  |  |
| `personas` | varchar(10) | sí |  |  |
| `alto_m` | varchar(20) | sí |  |  |
| `ancho_m` | varchar(20) | sí |  |  |
| `largo_m` | varchar(20) | sí |  |  |
| `tipo_suspension` | varchar(60) | sí |  |  |
| `eje_direccional` | varchar(40) | sí |  |  |
| `eje_motriz` | varchar(40) | sí |  |  |
| `eje_arrastre` | varchar(40) | sí |  |  |
| `permiso_ruta` | varchar(60) | sí |  |  |
| `folio` | varchar(60) | sí |  |  |
| `folio_serie` | varchar(60) | sí |  |  |
| `fecha_limite_suspension` | date | sí |  |  |
| `tramite` | varchar(100) | sí |  |  |
| `lugar_expedicion` | varchar(100) | sí |  |  |
| `fecha_expedicion` | date | sí |  |  |
| `tarjeta_circulacion_archivo` | varchar(255) | sí |  |  |
| `tarjeta_circulacion_nombre_original` | varchar(255) | sí |  |  |
| `creado_en` | datetime | sí |  | por omisión `current_timestamp()` |
| `actualizado_en` | datetime | sí |  | por omisión `current_timestamp()` |

**Índices:** `idx_checks_fecha` (fecha) · `idx_checks_marca_caja` (id_marca_caja) · `idx_checks_placa` (placa)

**Le apuntan:** `componentes.check_id`, `llantas.check_id`, `marcas_dano.check_id`

### `componentes`

Estado de cada componente revisado en una inspección de caja.

*0 renglón(es) · 5 columnas · latin1_swedish_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `id` | int | no | PK | se numera sola |
| `check_id` | int | no | → `checks.id` |  |
| `componente` | varchar(60) | no |  |  |
| `estado` | enum('BUENO','REGULAR','MALO') | no |  |  |
| `observaciones` | varchar(255) | sí |  |  |

**Índices:** `idx_componentes_check` (check_id)

### `llantas`

Estado de las llantas por posición en una inspección de caja.

*0 renglón(es) · 6 columnas · latin1_swedish_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `id` | int | no | PK | se numera sola |
| `check_id` | int | no | → `checks.id` |  |
| `posicion` | varchar(40) | no |  |  |
| `cantidad` | int | sí |  | por omisión `1` |
| `estado` | enum('BUENO','REGULAR','MALO') | no |  |  |
| `observaciones` | varchar(255) | sí |  |  |

**Índices:** `idx_llantas_check` (check_id)

### `marcas_dano`

Los daños marcados sobre el dibujo de la unidad, con su coordenada y su vista.

*0 renglón(es) · 8 columnas · latin1_swedish_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `id` | int | no | PK | se numera sola |
| `check_id` | int | no | → `checks.id` |  |
| `vista` | enum('LATERAL_IZQUIERDA','LATERAL_DERECHA','TRASERA','FRONTAL','TECHO') | no |  |  |
| `pos_x` | decimal(6,3) | no |  |  |
| `pos_y` | decimal(6,3) | no |  |  |
| `tipo_dano` | enum('RASPONES','GOLPES','ABOLLADURAS','PERFORACIONES','OTROS') | no |  |  |
| `descripcion` | varchar(255) | sí |  |  |
| `creado_en` | datetime | sí |  | por omisión `current_timestamp()` |

**Índices:** `idx_marcas_check` (check_id)

### `c_marcas_caja`

Catálogo de marcas de caja, editable desde Catálogos.

> **Ojo.** Conserva la forma de la tabla que ya existía en producción desde julio de 2026: por eso su llave se llama `id_marca_caja` en minúsculas y trae un `creado_en` que las otras dos no tienen.

*6 renglón(es) · 4 columnas · utf8mb4_0900_ai_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `id_marca_caja` | int | no | PK | se numera sola |
| `MARCA_CAJA_NAME` | varchar(50) | no | única |  |
| `STATUS` | tinyint | no |  | por omisión `1` |
| `creado_en` | datetime | sí |  | por omisión `current_timestamp()` |

**Índices:** `uq_nombre` (MARCA_CAJA_NAME) *única*

**Le apuntan:** `checks.id_marca_caja`

### `c_tipos_caja`

Catálogo de tipos de caja.

*3 renglón(es) · 3 columnas · utf8mb4_0900_ai_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_TIPO_CAJA` | int | no | PK | se numera sola |
| `TIPO_CAJA_NAME` | varchar(20) | no | única |  |
| `STATUS` | tinyint | no |  | por omisión `1` |

**Índices:** `uq_tipo_caja` (TIPO_CAJA_NAME) *única*

### `c_tipos_transmision`

Catálogo de tipos de transmisión.

*3 renglón(es) · 3 columnas · utf8mb4_0900_ai_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_TIPO_TRANSMISION` | int | no | PK | se numera sola |
| `TIPO_TRANSMISION_NAME` | varchar(40) | no | única |  |
| `STATUS` | tinyint | no |  | por omisión `1` |

**Índices:** `uq_tipo_transmision` (TIPO_TRANSMISION_NAME) *única*

---

## Flotilla — Tráileres

El padrón de unidades propias, sus documentos, sus seguros y sus verificaciones.

### `trailers`

El padrón de unidades propias, con sus datos fiscales y técnicos.

*0 renglón(es) · 42 columnas · utf8mb4_unicode_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_TRAILER` | int | no | PK | se numera sola |
| `STATUS` | tinyint | no |  | por omisión `1` |
| `NO_ECONOMICO` | varchar(30) | sí |  |  |
| `PLACAS` | varchar(20) | no | única |  |
| `RAZON_SOCIAL` | varchar(150) | sí |  |  |
| `RFC` | varchar(13) | sí |  |  |
| `PROPIETARIO_VEHICULO` | varchar(150) | sí |  |  |
| `DOMICILIO_CALLE` | varchar(120) | sí |  |  |
| `DOMICILIO_NUMERO` | varchar(20) | sí |  |  |
| `DOMICILIO_COLONIA` | varchar(120) | sí |  |  |
| `DOMICILIO_CP` | varchar(10) | sí |  |  |
| `DOMICILIO_FISCAL` | varchar(200) | sí |  |  |
| `MODALIDAD` | varchar(80) | sí |  |  |
| `MARCA` | varchar(60) | sí |  |  |
| `ANIO_MODELO` | varchar(10) | sí |  |  |
| `NIV_SERIE` | varchar(40) | sí |  |  |
| `MOTOR` | varchar(40) | sí |  |  |
| `TIPO_VEHICULO` | varchar(40) | sí |  |  |
| `CLASE` | varchar(20) | sí |  |  |
| `COMBUSTIBLE` | varchar(30) | sí |  |  |
| `NUM_EJES` | int | sí |  |  |
| `NUM_LLANTAS` | int | sí |  |  |
| `CAPACIDAD_LITROS` | decimal(10,2) | sí |  |  |
| `CAPACIDAD_TONELADAS` | decimal(10,2) | sí |  |  |
| `CAPACIDAD_PERSONAS` | int | sí |  |  |
| `ALTO_M` | decimal(6,2) | sí |  |  |
| `ANCHO_M` | decimal(6,2) | sí |  |  |
| `LARGO_M` | decimal(6,2) | sí |  |  |
| `PESO_VEHICULAR` | decimal(10,2) | sí |  |  |
| `TIPO_SUSPENSION` | varchar(40) | sí |  |  |
| `EJE_DIRECCIONAL` | varchar(40) | sí |  |  |
| `EJE_MOTRIZ` | varchar(40) | sí |  |  |
| `EJE_ARRASTRE` | varchar(40) | sí |  |  |
| `PERMISO_RUTA` | varchar(80) | sí |  |  |
| `FOLIO` | varchar(40) | sí |  |  |
| `FOLIO_SERIE` | varchar(40) | sí |  |  |
| `TRAMITE` | varchar(80) | sí |  |  |
| `LUGAR_EXPEDICION` | varchar(150) | sí |  |  |
| `FECHA_EXPEDICION` | date | sí |  |  |
| `FECHA_LIMITE_SUSTITUCION` | date | sí |  |  |
| `CREATION_DATE` | timestamp | sí |  | por omisión `current_timestamp()` |
| `UPDATE_DATE` | timestamp | sí |  |  |

**Índices:** `idx_trailer_status` (STATUS) · `idx_trailer_sustitucion` (FECHA_LIMITE_SUSTITUCION) · `uq_trailer_placas` (PLACAS) *única*

**Le apuntan:** `mantenimientos.ID_TRAILER`, `trailer_checks.ID_TRAILER`, `trailer_documents.ID_TRAILER`, `trailer_seguros.ID_TRAILER`, `trailer_verificaciones.ID_TRAILER`

### `trailer_checks`

Revisión de un tráiler: quién lo revisó, en qué ruta y cómo salió.

*0 renglón(es) · 11 columnas · utf8mb4_unicode_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_CHECK` | int | no | PK | se numera sola |
| `ID_TRAILER` | int | sí | → `trailers.ID_TRAILER` |  |
| `FECHA` | date | no |  |  |
| `UNIDAD_PLACAS` | varchar(30) | sí |  |  |
| `OPERADOR` | varchar(150) | sí |  |  |
| `ORIGEN_DESTINO` | varchar(200) | sí |  |  |
| `ESTADO_GENERAL` | varchar(20) | sí |  |  |
| `OBSERVACIONES` | text | sí |  |  |
| `USUARIO` | varchar(30) | sí |  |  |
| `CREATION_DATE` | timestamp | sí |  | por omisión `current_timestamp()` |
| `UPDATE_DATE` | timestamp | sí |  |  |

**Índices:** `idx_trailer_check_fecha` (FECHA) · `idx_trailer_check_trailer` (ID_TRAILER)

**Le apuntan:** `trailer_check_componentes.ID_CHECK`, `trailer_check_marcas_dano.ID_CHECK`

### `trailer_check_componentes`

Estado de cada componente en una revisión de tráiler.

*0 renglón(es) · 6 columnas · utf8mb4_unicode_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_COMPONENTE` | int | no | PK | se numera sola |
| `ID_CHECK` | int | no | → `trailer_checks.ID_CHECK` |  |
| `VISTA` | varchar(30) | no |  |  |
| `COMPONENTE` | varchar(80) | no |  |  |
| `ESTADO` | varchar(10) | sí |  |  |
| `OBSERVACIONES` | varchar(255) | sí |  |  |

**Índices:** `idx_trailer_check_comp` (ID_CHECK)

### `trailer_check_marcas_dano`

Daños marcados sobre el dibujo del tráiler en una revisión.

*0 renglón(es) · 8 columnas · utf8mb4_unicode_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_MARCA` | int | no | PK | se numera sola |
| `ID_CHECK` | int | no | → `trailer_checks.ID_CHECK` |  |
| `VISTA` | varchar(30) | no |  |  |
| `POS_X` | decimal(6,3) | no |  |  |
| `POS_Y` | decimal(6,3) | no |  |  |
| `TIPO_DANO` | varchar(20) | no |  |  |
| `DESCRIPCION` | varchar(255) | sí |  |  |
| `CREATION_DATE` | timestamp | sí |  | por omisión `current_timestamp()` |

**Índices:** `idx_trailer_check_marca` (ID_CHECK)

### `trailer_documents`

Archivos del expediente de un tráiler.

*0 renglón(es) · 6 columnas · utf8mb4_unicode_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_DOCUMENT` | int | no | PK | se numera sola |
| `ID_TRAILER` | int | no | → `trailers.ID_TRAILER` |  |
| `ID_DOCUMENT_TYPE` | int | no | → `c_document_types_trailer.ID_DOCUMENT_TYPE` |  |
| `FILE_PATH` | varchar(255) | no |  |  |
| `FILE_NAME` | varchar(255) | no |  |  |
| `UPLOAD_DATE` | timestamp | sí |  | por omisión `current_timestamp()` |

**Índices:** `ID_DOCUMENT_TYPE` (ID_DOCUMENT_TYPE) · `ID_TRAILER` (ID_TRAILER)

### `c_document_types_trailer`

Catálogo de tipos de documento de tráiler.

*7 renglón(es) · 3 columnas · utf8mb4_unicode_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_DOCUMENT_TYPE` | int | no | PK | se numera sola |
| `DOCUMENT_TYPE_NAME` | varchar(100) | no | única |  |
| `STATUS` | tinyint | no |  | por omisión `1` |

**Índices:** `uq_document_type_trailer_name` (DOCUMENT_TYPE_NAME) *única*

**Le apuntan:** `trailer_documents.ID_DOCUMENT_TYPE`

### `trailer_seguros`

La póliza de un tráiler: aseguradora, vigencia, valor y plazo de pagos.

> **Ojo.** `FECHA_VENCIMIENTO` es una de las fechas que vigila el aviso de vencimientos.

*0 renglón(es) · 15 columnas · utf8mb4_unicode_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_SEGURO` | int | no | PK | se numera sola |
| `ID_TRAILER` | int | no | → `trailers.ID_TRAILER` |  |
| `ID_PROVEEDOR` | int | no | → `proveedores.ID_PROVEEDOR` |  |
| `NUMERO_POLIZA` | varchar(60) | sí |  |  |
| `VALOR_SEGURO` | decimal(12,2) | no |  |  |
| `PLAZO_MESES` | int | no |  |  |
| `PRIMER_PAGO` | decimal(12,2) | no |  | por omisión `0.00` |
| `FECHA_PRIMER_PAGO` | date | no |  |  |
| `FECHA_INICIO` | date | sí |  |  |
| `FECHA_VENCIMIENTO` | date | sí |  |  |
| `ESTATUS` | tinyint | no |  | por omisión `1` |
| `OBSERVACIONES` | text | sí |  |  |
| `USUARIO` | varchar(30) | sí |  |  |
| `CREATION_DATE` | timestamp | sí |  | por omisión `current_timestamp()` |
| `UPDATE_DATE` | timestamp | sí |  |  |

**Índices:** `idx_seguro_proveedor` (ID_PROVEEDOR) · `idx_seguro_trailer` (ID_TRAILER) · `idx_seguro_vencimiento` (FECHA_VENCIMIENTO)

**Le apuntan:** `trailer_seguro_documentos.ID_SEGURO`, `trailer_seguro_pagos.ID_SEGURO`

### `trailer_seguro_pagos`

Las parcialidades de una póliza y cuáles ya se pagaron.

*0 renglón(es) · 8 columnas · utf8mb4_unicode_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_PAGO` | int | no | PK | se numera sola |
| `ID_SEGURO` | int | no | → `trailer_seguros.ID_SEGURO` |  |
| `NUMERO_PAGO` | int | no |  |  |
| `FECHA_PROGRAMADA` | date | no |  |  |
| `MONTO` | decimal(12,2) | no |  |  |
| `PAGADO` | tinyint | no |  | por omisión `0` |
| `FECHA_PAGO` | date | sí |  |  |
| `OBSERVACIONES` | varchar(255) | sí |  |  |

**Índices:** `idx_pago_programada` (FECHA_PROGRAMADA) · `uq_seguro_numero_pago` (ID_SEGURO, NUMERO_PAGO) *única*

### `trailer_seguro_documentos`

Archivos de una póliza.

*0 renglón(es) · 5 columnas · utf8mb4_unicode_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_DOCUMENTO` | int | no | PK | se numera sola |
| `ID_SEGURO` | int | no | → `trailer_seguros.ID_SEGURO` |  |
| `FILE_PATH` | varchar(255) | no |  |  |
| `FILE_NAME` | varchar(255) | no |  |  |
| `UPLOAD_DATE` | timestamp | sí |  | por omisión `current_timestamp()` |

**Índices:** `idx_seguro_doc` (ID_SEGURO)

### `trailer_verificaciones`

Las verificaciones de la unidad, con su dictamen y su vigencia.

> **Ojo.** `FECHA_VIGENCIA` también la vigila el aviso de vencimientos.

*0 renglón(es) · 19 columnas · utf8mb4_unicode_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_VERIFICACION` | int | no | PK | se numera sola |
| `ID_TRAILER` | int | no | → `trailers.ID_TRAILER` |  |
| `FOLIO_DICTAMEN` | varchar(40) | sí |  |  |
| `NO_APROBACION` | varchar(60) | sí |  |  |
| `NO_ACREDITACION` | varchar(60) | sí |  |  |
| `RESULTADO` | varchar(30) | sí |  |  |
| `TIPO_SERVICIO` | varchar(60) | sí |  |  |
| `FECHA_VERIFICACION` | date | no |  |  |
| `HORA_INICIO` | time | sí |  |  |
| `HORA_FINAL` | time | sí |  |  |
| `FECHA_VERIFICACION_ANTERIOR` | date | sí |  |  |
| `FECHA_VIGENCIA` | date | sí |  |  |
| `ODOMETRO` | int | sí |  |  |
| `SE_PRESENTO` | varchar(20) | sí |  |  |
| `TECNICO_NOMBRE` | varchar(150) | sí |  |  |
| `OBSERVACIONES` | text | sí |  |  |
| `ARCHIVO` | varchar(255) | sí |  |  |
| `ARCHIVO_NOMBRE` | varchar(255) | sí |  |  |
| `CREATION_DATE` | timestamp | sí |  | por omisión `current_timestamp()` |

**Índices:** `idx_verificacion_trailer` (ID_TRAILER) · `idx_verificacion_vigencia` (FECHA_VIGENCIA)

---

## Flotilla — Mantenimiento

Órdenes de mantenimiento a unidades, con su desglose y sus comprobantes.

### `mantenimientos`

Una orden de mantenimiento a una unidad: qué se le hace, quién lo autoriza, cuánto se estimó y cuánto costó de verdad.

*0 renglón(es) · 24 columnas · utf8mb4_unicode_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_MANTENIMIENTO` | int | no | PK | se numera sola |
| `FOLIO_OC` | varchar(20) | sí | única |  |
| `TIPO` | varchar(15) | no |  |  |
| `ID_TIPO` | int | no | → `c_tipos_mantenimiento.ID_TIPO` |  |
| `ESTATUS` | varchar(15) | no |  | por omisión `SOLICITADA` |
| `TIPO_UNIDAD` | varchar(10) | no |  | por omisión `TRAILER` |
| `ID_TRAILER` | int | sí | → `trailers.ID_TRAILER` |  |
| `UNIDAD_PLACAS` | varchar(30) | sí |  |  |
| `ID_PROVEEDOR` | int | no | → `proveedores.ID_PROVEEDOR` |  |
| `DESCRIPCION` | text | sí |  |  |
| `FECHA_SOLICITUD` | date | no |  |  |
| `FECHA_PROGRAMADA` | date | sí |  |  |
| `FECHA_CONCLUSION` | date | sí |  |  |
| `FECHA_PAGO` | date | sí |  |  |
| `ODOMETRO` | int | sí |  |  |
| `MONTO_ESTIMADO` | decimal(12,2) | no |  | por omisión `0.00` |
| `MONTO_REAL` | decimal(12,2) | sí |  |  |
| `FECHA_VENCIMIENTO_NUEVA` | date | sí |  |  |
| `AUTORIZADO_POR` | varchar(30) | sí |  |  |
| `FECHA_AUTORIZACION` | datetime | sí |  |  |
| `OBSERVACIONES` | text | sí |  |  |
| `USUARIO` | varchar(30) | sí |  |  |
| `CREATION_DATE` | timestamp | sí |  | por omisión `current_timestamp()` |
| `UPDATE_DATE` | timestamp | sí |  |  |

**Índices:** `idx_mant_estatus` (ESTATUS) · `idx_mant_trailer` (ID_TRAILER) · `idx_mant_vencimiento` (FECHA_VENCIMIENTO_NUEVA) · `ID_PROVEEDOR` (ID_PROVEEDOR) · `ID_TIPO` (ID_TIPO) · `uq_folio_oc` (FOLIO_OC) *única*

**Le apuntan:** `mantenimiento_detalle.ID_MANTENIMIENTO`, `mantenimiento_documentos.ID_MANTENIMIENTO`

### `mantenimiento_detalle`

El desglose de conceptos de una orden de mantenimiento.

*0 renglón(es) · 8 columnas · utf8mb4_unicode_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_DETALLE` | int | no | PK | se numera sola |
| `ID_MANTENIMIENTO` | int | no | → `mantenimientos.ID_MANTENIMIENTO` |  |
| `ORDEN` | int | no |  | por omisión `0` |
| `DESCRIPCION` | varchar(255) | no |  |  |
| `CANTIDAD` | decimal(10,2) | no |  | por omisión `1.00` |
| `COSTO` | decimal(12,2) | sí |  |  |
| `OBSERVACIONES` | varchar(255) | sí |  |  |
| `CREATION_DATE` | timestamp | sí |  | por omisión `current_timestamp()` |

**Índices:** `idx_detalle_descripcion` (DESCRIPCION) · `idx_detalle_mantenimiento` (ID_MANTENIMIENTO)

### `mantenimiento_documentos`

Comprobantes de una orden de mantenimiento.

*0 renglón(es) · 6 columnas · utf8mb4_unicode_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_DOCUMENTO` | int | no | PK | se numera sola |
| `ID_MANTENIMIENTO` | int | no | → `mantenimientos.ID_MANTENIMIENTO` |  |
| `TIPO_DOCUMENTO` | varchar(25) | no |  | por omisión `FACTURA` |
| `FILE_PATH` | varchar(255) | no |  |  |
| `FILE_NAME` | varchar(255) | no |  |  |
| `UPLOAD_DATE` | timestamp | sí |  | por omisión `current_timestamp()` |

**Índices:** `idx_mant_doc` (ID_MANTENIMIENTO)

### `c_tipos_mantenimiento`

Catálogo de tipos de mantenimiento, agrupados por familia.

*20 renglón(es) · 4 columnas · utf8mb4_unicode_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_TIPO` | int | no | PK | se numera sola |
| `TIPO` | varchar(15) | no |  |  |
| `NOMBRE` | varchar(100) | no |  |  |
| `STATUS` | tinyint | no |  | por omisión `1` |

**Índices:** `uq_tipo_mantenimiento` (TIPO, NOMBRE) *única*

**Le apuntan:** `mantenimientos.ID_TIPO`

---

## Cuentas por Cobrar

La factura que se le emite al cliente juntando los viajes de un periodo.

### `cxc_facturas`

La factura al cliente: junta los viajes de un rango de fechas y separa locales de foráneos, con su IVA y su IVA retenido.

> **Ojo.** `ID_STATUS` marca si ya se cobró. Las cobradas salen de la lista de Por Cobrar.

*12 renglón(es) · 18 columnas · latin1_swedish_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_FACTURA` | int | no | PK | se numera sola |
| `FOLIO` | varchar(30) | no | única |  |
| `FECHA_INICIO_MOVIMIENTOS` | date | no |  |  |
| `FECHA_FIN_MOVIMIENTOS` | date | no |  |  |
| `FECHA_PAGO_GENERAL` | date | no |  |  |
| `NUM_MOVIMIENTOS` | int | no |  | por omisión `0` |
| `MONTO_MOVIMIENTOS` | decimal(12,2) | no |  | por omisión `0.00` |
| `NUM_LOCALES` | int | no |  | por omisión `0` |
| `MONTO_LOCALES` | decimal(12,2) | no |  | por omisión `0.00` |
| `NUM_FORANEOS` | int | no |  | por omisión `0` |
| `MONTO_FORANEOS` | decimal(12,2) | no |  | por omisión `0.00` |
| `SUBTOTAL` | decimal(12,2) | no |  | por omisión `0.00` |
| `IVA` | decimal(12,2) | no |  | por omisión `0.00` |
| `IVA_RETENIDO` | decimal(12,2) | no |  | por omisión `0.00` |
| `TOTAL_FACTURA` | decimal(12,2) | no |  | por omisión `0.00` |
| `ID_STATUS` | tinyint | no |  | por omisión `1` |
| `USERNAME` | varchar(50) | sí |  |  |
| `CREATION_DATE` | timestamp | no |  | por omisión `current_timestamp()` |

**Índices:** `FOLIO` (FOLIO) *única*

**Le apuntan:** `cxc_facturas_foraneos_detalle.ID_FACTURA`

### `cxc_facturas_foraneos_detalle`

El desglose por CEDIS de la parte foránea de una factura.

*185 renglón(es) · 5 columnas · latin1_swedish_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_DETALLE` | int | no | PK | se numera sola |
| `ID_FACTURA` | int | no | → `cxc_facturas.ID_FACTURA` |  |
| `CEDI_NAME` | varchar(100) | no |  |  |
| `NUMERO` | int | no |  | por omisión `0` |
| `COSTO` | decimal(12,2) | no |  | por omisión `0.00` |

**Índices:** `ID_FACTURA` (ID_FACTURA)

---

## Cuentas por Pagar y Proveedores

El padrón de proveedores y el circuito de una solicitud de pago: se pide, se autoriza, se paga.

### `proveedores`

El padrón de proveedores, con sus días de crédito.

*0 renglón(es) · 9 columnas · latin1_swedish_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_PROVEEDOR` | int | no | PK | se numera sola |
| `ESTATUS` | tinyint | no |  | por omisión `1` |
| `NOMBRE_EMPRESARIAL` | varchar(150) | no |  |  |
| `NOMBRE_PROVEEDOR` | varchar(150) | sí |  |  |
| `RFC` | varchar(13) | sí |  |  |
| `DIAS_CREDITO` | int | sí |  |  |
| `TELEFONO` | varchar(15) | sí |  |  |
| `USERNAME` | varchar(50) | sí |  |  |
| `CREATION_DATE` | timestamp | no |  | por omisión `current_timestamp()` |

**Le apuntan:** `documentos_proveedores.ID_PROVEEDOR`, `mantenimientos.ID_PROVEEDOR`, `pagos_proveedores.ID_PROVEEDOR`, `proveedores_contacto_referencia.ID_PROVEEDOR`, `proveedores_cuenta.ID_PROVEEDOR`, `proveedores_direccion.ID_PROVEEDOR`, `trailer_seguros.ID_PROVEEDOR`

### `proveedores_direccion`

Domicilio de un proveedor.

*0 renglón(es) · 7 columnas · latin1_swedish_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_DIRECCION` | int | no | PK | se numera sola |
| `ID_PROVEEDOR` | int | no | única → `proveedores.ID_PROVEEDOR` |  |
| `CALLE` | varchar(150) | sí |  |  |
| `NUM_EXT` | varchar(20) | sí |  |  |
| `NUM_INT` | varchar(20) | sí |  |  |
| `COLONIA` | varchar(100) | sí |  |  |
| `COD_POSTAL` | varchar(10) | sí |  |  |

**Índices:** `ID_PROVEEDOR` (ID_PROVEEDOR) *única*

### `proveedores_cuenta`

Cuentas bancarias de un proveedor.

*0 renglón(es) · 7 columnas · latin1_swedish_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_CUENTA` | int | no | PK | se numera sola |
| `ID_PROVEEDOR` | int | no | → `proveedores.ID_PROVEEDOR` |  |
| `TIPO_CUENTA` | enum('PRINCIPAL','RESPALDO') | no |  |  |
| `ID_BANCO` | int | sí | → `c_bancos.ID_BANCO` |  |
| `NUMERO_CUENTA` | varchar(30) | sí |  |  |
| `CLABE` | varchar(18) | sí |  |  |
| `CREATION_DATE` | timestamp | no |  | por omisión `current_timestamp()` |

**Índices:** `ID_BANCO` (ID_BANCO) · `uq_proveedor_tipo_cuenta` (ID_PROVEEDOR, TIPO_CUENTA) *única*

### `proveedores_contacto_referencia`

Contactos y referencias de un proveedor.

*0 renglón(es) · 5 columnas · latin1_swedish_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_CONTACTO_REFERENCIA` | int | no | PK | se numera sola |
| `ID_PROVEEDOR` | int | no | única → `proveedores.ID_PROVEEDOR` |  |
| `NOMBRE` | varchar(150) | sí |  |  |
| `TELEFONO` | varchar(15) | sí |  |  |
| `EMAIL` | varchar(100) | sí |  |  |

**Índices:** `ID_PROVEEDOR` (ID_PROVEEDOR) *única*

### `documentos_proveedores`

Archivos del expediente de un proveedor.

*0 renglón(es) · 6 columnas · latin1_swedish_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_DOCUMENTO` | int | no | PK | se numera sola |
| `ID_PROVEEDOR` | int | no | → `proveedores.ID_PROVEEDOR` |  |
| `ID_DOCUMENT_TYPE` | int | no | → `c_document_types_proveedor.ID_DOCUMENT_TYPE` |  |
| `FILE_PATH` | varchar(255) | no |  |  |
| `FILE_NAME` | varchar(255) | no |  |  |
| `UPLOAD_DATE` | timestamp | no |  | por omisión `current_timestamp()` |

**Índices:** `ID_DOCUMENT_TYPE` (ID_DOCUMENT_TYPE) · `ID_PROVEEDOR` (ID_PROVEEDOR)

### `c_document_types_proveedor`

Catálogo de tipos de documento de proveedor.

*7 renglón(es) · 3 columnas · latin1_swedish_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_DOCUMENT_TYPE` | int | no | PK | se numera sola |
| `DOCUMENT_TYPE_NAME` | varchar(100) | no | única |  |
| `STATUS` | tinyint | no |  | por omisión `1` |

**Índices:** `uq_document_type_proveedor_name` (DOCUMENT_TYPE_NAME) *única*

**Le apuntan:** `documentos_proveedores.ID_DOCUMENT_TYPE`

### `pagos_proveedores`

Una solicitud de pago a proveedor, con todo su circuito: quién la pidió, quién la autorizó, quién la pagó, y los archivos de la orden de compra y del comprobante.

> **Ojo.** `TIPO_PAGO` distingue el pago único del parcializado; cuando es parcializado, las fechas viven en `pagos_proveedores_fechas`.

*0 renglón(es) · 27 columnas · utf8mb4_unicode_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_PAGO` | int | no | PK | se numera sola |
| `FOLIO` | varchar(20) | no | única |  |
| `ID_PROVEEDOR` | int | no | → `proveedores.ID_PROVEEDOR` |  |
| `SUBTOTAL` | decimal(12,2) | no |  |  |
| `TASA_IVA` | decimal(5,2) | no |  | por omisión `16.00` |
| `IVA` | decimal(12,2) | no |  | por omisión `0.00` |
| `TOTAL` | decimal(12,2) | no |  | por omisión `0.00` |
| `DESCRIPCION` | varchar(255) | no |  |  |
| `NUMERO_OC` | varchar(50) | sí |  |  |
| `TIPO_PAGO` | varchar(12) | no |  | por omisión `UNICO` |
| `FECHA_PROGRAMADA` | date | sí |  |  |
| `FRECUENCIA` | varchar(12) | sí |  |  |
| `NUM_PAGOS` | int | no |  | por omisión `1` |
| `OC_FILE_PATH` | varchar(255) | sí |  |  |
| `OC_FILE_NAME` | varchar(255) | sí |  |  |
| `ESTATUS` | varchar(20) | no |  | por omisión `SOLICITADA` |
| `SOLICITADA_POR` | varchar(30) | sí |  |  |
| `FECHA_SOLICITUD` | timestamp | sí |  | por omisión `current_timestamp()` |
| `AUTORIZADA_POR` | varchar(30) | sí |  |  |
| `FECHA_AUTORIZACION` | datetime | sí |  |  |
| `COMENTARIO_AUTORIZACION` | varchar(255) | sí |  |  |
| `PAGADA_POR` | varchar(30) | sí |  |  |
| `FECHA_PAGO` | date | sí |  |  |
| `REFERENCIA_PAGO` | varchar(100) | sí |  |  |
| `PAGO_FILE_PATH` | varchar(255) | sí |  |  |
| `PAGO_FILE_NAME` | varchar(255) | sí |  |  |
| `UPDATE_DATE` | timestamp | sí |  |  |

**Índices:** `idx_pago_estatus` (ESTATUS) · `idx_pago_fecha` (FECHA_SOLICITUD) · `idx_pago_proveedor` (ID_PROVEEDOR) · `uq_pago_folio` (FOLIO) *única*

**Le apuntan:** `pagos_proveedores_fechas.ID_PAGO`

### `pagos_proveedores_fechas`

Las parcialidades programadas de una solicitud de pago.

*0 renglón(es) · 6 columnas · utf8mb4_uca1400_ai_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_FECHA` | int | no | PK | se numera sola |
| `ID_PAGO` | int | no | → `pagos_proveedores.ID_PAGO` |  |
| `NUMERO` | int | no |  |  |
| `FECHA_PROGRAMADA` | date | no |  |  |
| `MONTO` | decimal(12,2) | no |  |  |
| `CREATION_DATE` | timestamp | sí |  | por omisión `current_timestamp()` |

**Índices:** `idx_fecha_programada` (FECHA_PROGRAMADA) · `uq_fecha_pago_numero` (ID_PAGO, NUMERO) *única*

---

## Banco

Las cuentas propias y el movimiento de dinero entre ellas y hacia afuera.

### `banco_cuentas`

Las cuentas bancarias propias de la empresa, con su saldo inicial y desde qué fecha.

> **Ojo.** El saldo corriente se calcula sumando `banco_movimientos` **sobre** `SALDO_INICIAL`; no se guarda en ninguna columna.

*0 renglón(es) · 11 columnas · utf8mb4_unicode_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_CUENTA` | int | no | PK | se numera sola |
| `ID_BANCO` | int | no | → `c_bancos.ID_BANCO` |  |
| `ALIAS` | varchar(60) | no |  |  |
| `NUMERO_CUENTA` | varchar(30) | sí |  |  |
| `CLABE` | varchar(30) | sí |  |  |
| `SALDO_INICIAL` | decimal(14,2) | no |  | por omisión `0.00`; **Punto de partida; el saldo vigente se calcula sumando movimientos.** |
| `FECHA_INICIAL` | date | no |  |  |
| `STATUS` | tinyint | no |  | por omisión `1` |
| `USUARIO` | varchar(30) | sí |  |  |
| `CREATION_DATE` | timestamp | sí |  | por omisión `current_timestamp()` |
| `UPDATE_DATE` | timestamp | sí |  |  |

**Índices:** `idx_cuenta_banco` (ID_BANCO) · `idx_cuenta_status` (STATUS)

**Le apuntan:** `banco_movimientos.ID_CUENTA`

### `banco_movimientos`

Cada entrada y salida de una cuenta. `ORIGEN` e `ID_ORIGEN` dicen de qué módulo vino el movimiento, para poder rastrearlo.

*0 renglón(es) · 17 columnas · utf8mb4_unicode_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_MOVIMIENTO` | int | no | PK | se numera sola |
| `ID_CUENTA` | int | no | → `banco_cuentas.ID_CUENTA` |  |
| `FECHA` | date | no |  |  |
| `TIPO` | varchar(10) | no |  |  |
| `CONCEPTO` | varchar(255) | no |  |  |
| `MONTO` | decimal(14,2) | no |  |  |
| `REFERENCIA` | varchar(100) | sí |  |  |
| `FOLIO_LOTE` | varchar(20) | sí |  |  |
| `ORIGEN` | varchar(20) | no |  | por omisión `MANUAL` |
| `ID_ORIGEN` | int | sí |  |  |
| `ID_CUENTA_DESTINO` | int | sí |  |  |
| `CUENTA_DESTINO` | varchar(80) | sí |  |  |
| `FILE_PATH` | varchar(255) | sí |  |  |
| `FILE_NAME` | varchar(255) | sí |  |  |
| `USUARIO` | varchar(30) | sí |  |  |
| `CREATION_DATE` | timestamp | sí |  | por omisión `current_timestamp()` |
| `UPDATE_DATE` | timestamp | sí |  |  |

**Índices:** `idx_folio_lote` (FOLIO_LOTE) · `idx_movimiento_cuenta` (ID_CUENTA) · `idx_movimiento_fecha` (FECHA) · `idx_movimiento_tipo` (TIPO) · `uq_movimiento_origen` (ORIGEN, ID_ORIGEN) *única*

### `c_bancos`

Catálogo de bancos.

*20 renglón(es) · 3 columnas · latin1_swedish_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_BANCO` | int | no | PK | se numera sola |
| `BANCO_NAME` | varchar(100) | no | única |  |
| `STATUS` | tinyint | no |  | por omisión `1` |

**Índices:** `uq_banco_name` (BANCO_NAME) *única*

**Le apuntan:** `banco_cuentas.ID_BANCO`, `proveedores_cuenta.ID_BANCO`

---

## Comprobación de Gastos

El dinero que se le adelanta a un operador para un viaje y cómo lo comprueba.

### `comprobacion_gastos`

El adelanto de gastos de un viaje a un operador y el estado de su comprobación.

*2 renglón(es) · 9 columnas · utf8mb4_unicode_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_COMPROBACION` | int | no | PK | se numera sola |
| `ID_PURCHASE_ORDER` | int | no | única → `purchases_orders.ID_PURCHASE_ORDER` |  |
| `ID_EMPLOYEE` | int | sí | → `employees.ID_EMPLOYEE` |  |
| `MONTO_GASTOS` | decimal(12,2) | no |  | por omisión `0.00` |
| `ESTATUS` | varchar(20) | no |  | por omisión `ABIERTA` |
| `OBSERVACIONES` | text | sí |  |  |
| `USUARIO` | varchar(30) | sí |  |  |
| `CREATION_DATE` | timestamp | sí |  | por omisión `current_timestamp()` |
| `UPDATE_DATE` | timestamp | sí |  |  |

**Índices:** `idx_comprobacion_empleado` (ID_EMPLOYEE) · `idx_comprobacion_estatus` (ESTATUS) · `uq_comprobacion_viaje` (ID_PURCHASE_ORDER) *única*

**Le apuntan:** `comprobacion_gastos_detalle.ID_COMPROBACION`, `comprobacion_gastos_rubros.ID_COMPROBACION`, `comprobacion_reaperturas.ID_COMPROBACION`

### `comprobacion_gastos_detalle`

Cada comprobante que el operador entrega, con su archivo.

*4 renglón(es) · 9 columnas · utf8mb4_unicode_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_DETALLE` | int | no | PK | se numera sola |
| `ID_COMPROBACION` | int | no | → `comprobacion_gastos.ID_COMPROBACION` |  |
| `FECHA` | date | no |  |  |
| `CONCEPTO` | varchar(255) | no |  |  |
| `MONTO` | decimal(12,2) | no |  |  |
| `FILE_PATH` | varchar(255) | sí |  |  |
| `FILE_NAME` | varchar(255) | sí |  |  |
| `USUARIO` | varchar(30) | sí |  |  |
| `CREATION_DATE` | timestamp | sí |  | por omisión `current_timestamp()` |

**Índices:** `idx_detalle_comprobacion` (ID_COMPROBACION)

### `comprobacion_gastos_rubros`

El desglose por rubro del gasto comprobado, con el depósito que lo respalda.

*4 renglón(es) · 11 columnas · utf8mb4_unicode_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_RUBRO` | int | no | PK | se numera sola |
| `ID_COMPROBACION` | int | no | → `comprobacion_gastos.ID_COMPROBACION` |  |
| `RUBRO` | varchar(20) | no |  |  |
| `MONTO` | decimal(12,2) | no |  | por omisión `0.00` |
| `ID_EMPLOYEE` | int | sí | → `employees.ID_EMPLOYEE` |  |
| `FECHA_DEPOSITO` | date | sí |  |  |
| `REFERENCIA` | varchar(100) | sí |  |  |
| `FILE_PATH` | varchar(255) | sí |  |  |
| `FILE_NAME` | varchar(255) | sí |  |  |
| `CREATION_DATE` | timestamp | sí |  | por omisión `current_timestamp()` |
| `UPDATE_DATE` | timestamp | sí |  |  |

**Índices:** `ID_EMPLOYEE` (ID_EMPLOYEE) · `uq_comprobacion_rubro` (ID_COMPROBACION, RUBRO) *única*

### `comprobacion_reaperturas`

La solicitud de reabrir una comprobación ya cerrada, con su motivo y su resolución.

*0 renglón(es) · 9 columnas · utf8mb4_unicode_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_SOLICITUD` | int | no | PK | se numera sola |
| `ID_COMPROBACION` | int | no | → `comprobacion_gastos.ID_COMPROBACION` |  |
| `MOTIVO` | text | no |  |  |
| `ESTATUS` | varchar(15) | no |  | por omisión `PENDIENTE` |
| `SOLICITADA_POR` | varchar(30) | sí |  |  |
| `FECHA_SOLICITUD` | timestamp | sí |  | por omisión `current_timestamp()` |
| `RESUELTA_POR` | varchar(30) | sí |  |  |
| `FECHA_RESOLUCION` | datetime | sí |  |  |
| `COMENTARIO` | varchar(255) | sí |  |  |

**Índices:** `idx_reapertura_comprobacion` (ID_COMPROBACION) · `idx_reapertura_estatus` (ESTATUS)

---

## Seguridad y Administración

Quién entra, con qué sesión, y qué puede ver cada rol.

### `users`

Las cuentas con las que se entra al sistema.

> **Ojo.** `PASSWORD` guarda un hash de bcrypt, nunca la contraseña. El rol **no** está aquí: llega por `ID_DW_EMPLOYEE`.

*7 renglón(es) · 7 columnas · utf8mb4_general_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_USER` | int | no | PK | se numera sola |
| `USERNAME` | varchar(50) | no |  |  |
| `PASSWORD` | varchar(255) | no |  | **Hash de bcrypt.** |
| `MAIL` | varchar(50) | no |  |  |
| `STATUS` | int | no |  | por omisión `1` |
| `CREATION_DATE` | timestamp | no |  | por omisión `current_timestamp()` |
| `ID_DW_EMPLOYEE` | int | sí |  | **Apunta a dw_employees.ID_DW_EMPLOYEE (no a ID_EMPLOYEE).** |

### `sesiones`

Las sesiones abiertas. La cookie del navegador lleva un token; aquí se guarda su huella SHA-256, no el token.

> **Ojo.** Caducan a las 12 horas y la caducidad se recorre con el uso (`LAST_SEEN`). `ID_ROLE` es una copia del momento del inicio de sesión: no la use para decidir permisos.

*6 renglón(es) · 10 columnas · utf8mb4_uca1400_ai_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_SESION` | int | no | PK | se numera sola |
| `TOKEN_HASH` | char(64) | no | única | **SHA-256 del token de la cookie.** |
| `ID_USER` | int | no |  |  |
| `USERNAME` | varchar(50) | no |  |  |
| `ID_ROLE` | int | sí |  | **Copia del inicio de sesión. Puede estar vieja.** |
| `CREATION_DATE` | datetime | no |  |  |
| `LAST_SEEN` | datetime | no |  |  |
| `EXPIRES_AT` | datetime | no |  |  |
| `IP` | varchar(45) | sí |  |  |
| `USER_AGENT` | varchar(255) | sí |  |  |

**Índices:** `idx_sesion_expira` (EXPIRES_AT) · `idx_sesion_user` (ID_USER) · `uq_sesion_token` (TOKEN_HASH) *única*

### `c_roles`

Catálogo de roles.

*7 renglón(es) · 5 columnas · utf8mb4_general_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_ROLE` | int | no | PK | se numera sola |
| `ROL_NAME` | varchar(50) | sí |  |  |
| `USERNAME` | varchar(50) | sí |  |  |
| `CREATION_DATE` | timestamp | sí |  |  |
| `STATUS` | tinyint | no |  | por omisión `1` |

**Le apuntan:** `dw_employees.ID_ROLE`, `role_module_permissions.ID_ROLE`, `role_submodule_permissions.ID_ROLE`

### `c_system_modules`

Los módulos del menú. `MODULE_KEY` es la misma llave que usa `middleware/permisos.js` para declarar qué endpoint pertenece a qué módulo.

> **Ojo.** En producción sigue en `latin1`, por lo que unirla a tablas `utf8mb4` revienta con *Illegal mix of collations*.

*14 renglón(es) · 4 columnas · latin1_swedish_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_MODULE` | int | no | PK | se numera sola |
| `MODULE_KEY` | varchar(50) | no | única |  |
| `MODULE_LABEL` | varchar(100) | no |  |  |
| `ORDEN` | int | no |  | por omisión `0` |

**Índices:** `MODULE_KEY` (MODULE_KEY) *única*

**Le apuntan:** `c_system_submodules.ID_MODULE`, `role_module_permissions.ID_MODULE`

### `c_system_submodules`

Las pantallas dentro de cada módulo.

*44 renglón(es) · 5 columnas · latin1_swedish_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_SUBMODULE` | int | no | PK | se numera sola |
| `ID_MODULE` | int | no | → `c_system_modules.ID_MODULE` |  |
| `SUBMODULE_KEY` | varchar(50) | no | única |  |
| `SUBMODULE_LABEL` | varchar(100) | no |  |  |
| `ORDEN` | int | no |  | por omisión `0` |

**Índices:** `ID_MODULE` (ID_MODULE) · `SUBMODULE_KEY` (SUBMODULE_KEY) *única*

**Le apuntan:** `role_submodule_permissions.ID_SUBMODULE`

### `role_module_permissions`

Qué módulos ve cada rol.

> **Ojo.** Se abre solo si falta el renglón. Ver el aviso correspondiente.

*98 renglón(es) · 3 columnas · latin1_swedish_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_ROLE` | int | no | PK → `c_roles.ID_ROLE` |  |
| `ID_MODULE` | int | no | PK → `c_system_modules.ID_MODULE` |  |
| `CAN_VIEW` | tinyint | no |  | por omisión `1`; **Sin renglón = lo ve. Para esconder, poner 0.** |

**Índices:** `ID_MODULE` (ID_MODULE)

### `role_submodule_permissions`

Qué pantallas ve cada rol dentro de un módulo. Mismo comportamiento de apertura.

*296 renglón(es) · 3 columnas · latin1_swedish_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_ROLE` | int | no | PK → `c_roles.ID_ROLE` |  |
| `ID_SUBMODULE` | int | no | PK → `c_system_submodules.ID_SUBMODULE` |  |
| `CAN_VIEW` | tinyint | no |  | por omisión `1`; **Sin renglón = lo ve. Para esconder, poner 0.** |

**Índices:** `ID_SUBMODULE` (ID_SUBMODULE)

---

## Sistema

La bitácora de movimientos y los ajustes que se tocan desde la pantalla de administración.

### `bitacora`

Un renglón por cada alta, cambio o baja del sistema, más los inicios de sesión: quién, qué módulo, qué ruta y sobre qué renglón.

> **Ojo.** Solo se registran los movimientos que **salieron bien**: si la respuesta fue 400 o más, no se anota. Las consultas (GET) tampoco se registran. `FECHA_HORA` queda en hora del servidor, que en producción es UTC.

*7 renglón(es) · 12 columnas · utf8mb4_0900_ai_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `ID_BITACORA` | bigint | no | PK | se numera sola |
| `FECHA_HORA` | datetime | no |  | **Hora del servidor (UTC en producción).** |
| `ID_USER` | int | sí |  |  |
| `USUARIO` | varchar(60) | sí |  |  |
| `MODULO` | varchar(40) | sí |  |  |
| `ACCION` | varchar(12) | no |  |  |
| `METODO` | varchar(8) | no |  |  |
| `RUTA` | varchar(180) | no |  |  |
| `DESCRIPCION` | varchar(180) | sí |  |  |
| `REFERENCIA` | varchar(80) | sí |  |  |
| `ESTADO_HTTP` | smallint | sí |  | **Siempre menor a 400: lo fallido no se registra.** |
| `IP` | varchar(45) | sí |  |  |

**Índices:** `idx_bitacora_fecha` (FECHA_HORA) · `idx_bitacora_modulo` (MODULO, FECHA_HORA)

### `bitacora_envios`

Un renglón por día reportado. Es lo que impide que el aviso diario se mande dos veces aunque el cron llame cada diez minutos.

> **Ojo.** Un día **sin movimientos** no manda correo pero sí queda apartado aquí, para no volver a preguntar por él toda la noche.

*8 renglón(es) · 4 columnas · utf8mb4_0900_ai_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `FECHA` | date | no | PK |  |
| `ENVIADO_EN` | datetime | no |  |  |
| `MOVIMIENTOS` | int | no |  | por omisión `0` |
| `DESTINATARIOS` | varchar(255) | sí |  |  |

### `configuracion`

Ajustes que se tocan desde la pantalla de Catálogos: si el aviso de bitácora está activo, a qué hora sale, a quién y cuántos meses se conservan los movimientos.

> **Ojo.** También guarda `tareas_token`, el secreto con el que el cron del servidor pide las tareas programadas. **Ese renglón no se muestra en ninguna pantalla y no debe salir de la base.**

*5 renglón(es) · 5 columnas · utf8mb4_0900_ai_ci*

| Columna | Tipo | Nulo | Llave | Notas |
|---|---|---|---|---|
| `CLAVE` | varchar(60) | no | PK | **Llave primaria. tareas_token es secreto.** |
| `VALOR` | varchar(255) | no |  |  |
| `DESCRIPCION` | varchar(255) | sí |  |  |
| `ACTUALIZADO_EN` | datetime | sí |  |  |
| `ACTUALIZADO_POR` | varchar(60) | sí |  |  |

---

## Apéndice A — Tablas vacías

32 de 86 tablas están vacías. Una tabla vacía no es necesariamente un error: puede ser un módulo que todavía no se usa.

`banco_cuentas`, `banco_movimientos`, `caja_ahorro_abonos`, `caja_ahorro_externo`, `caja_ahorro_externo_abonos`, `checks`, `componentes`, `comprobacion_reaperturas`, `documentos_proveedores`, `employee_documents`, `llantas`, `mantenimientos`, `mantenimiento_detalle`, `mantenimiento_documentos`, `marcas_dano`, `pagos_proveedores`, `pagos_proveedores_fechas`, `personal_externo_bank_accounts`, `proveedores`, `proveedores_contacto_referencia`, `proveedores_cuenta`, `proveedores_direccion`, `trailers`, `trailer_checks`, `trailer_check_componentes`, `trailer_check_marcas_dano`, `trailer_documents`, `trailer_seguros`, `trailer_seguro_documentos`, `trailer_seguro_pagos`, `trailer_verificaciones`, `vacaciones`

## Apéndice B — Mapa de llaves foráneas

| Desde | Hacia |
|---|---|
| `abono_prestamos.ID_PRESTAMO` | `reg_prestamos.ID_PRESTAMO` |
| `abono_prestamos_externos.ID_PRESTAMO` | `reg_prestamos_externos.ID_PRESTAMO` |
| `banco_cuentas.ID_BANCO` | `c_bancos.ID_BANCO` |
| `banco_movimientos.ID_CUENTA` | `banco_cuentas.ID_CUENTA` |
| `caja_ahorro_abonos.ID_CAJA_AHORRO` | `caja_ahorro.id_caja_ahorro` |
| `caja_ahorro_externo.ID_EXTERNO` | `personal_externo.ID_EXTERNO` |
| `caja_ahorro_externo_abonos.ID_CAJA_AHORRO_EXTERNO` | `caja_ahorro_externo.id_caja_ahorro_externo` |
| `checks.id_marca_caja` | `c_marcas_caja.id_marca_caja` |
| `cierre_anio_detalle.ID_CIERRE` | `cierre_anio.ID_CIERRE` |
| `componentes.check_id` | `checks.id` |
| `comprobacion_gastos.ID_EMPLOYEE` | `employees.ID_EMPLOYEE` |
| `comprobacion_gastos.ID_PURCHASE_ORDER` | `purchases_orders.ID_PURCHASE_ORDER` |
| `comprobacion_gastos_detalle.ID_COMPROBACION` | `comprobacion_gastos.ID_COMPROBACION` |
| `comprobacion_gastos_rubros.ID_COMPROBACION` | `comprobacion_gastos.ID_COMPROBACION` |
| `comprobacion_gastos_rubros.ID_EMPLOYEE` | `employees.ID_EMPLOYEE` |
| `comprobacion_reaperturas.ID_COMPROBACION` | `comprobacion_gastos.ID_COMPROBACION` |
| `cxc_facturas_foraneos_detalle.ID_FACTURA` | `cxc_facturas.ID_FACTURA` |
| `c_cedis.ID_TYPE_TRIP` | `c_type_of_trip.ID_TYPE_TRIP` |
| `c_system_submodules.ID_MODULE` | `c_system_modules.ID_MODULE` |
| `documentos_proveedores.ID_DOCUMENT_TYPE` | `c_document_types_proveedor.ID_DOCUMENT_TYPE` |
| `documentos_proveedores.ID_PROVEEDOR` | `proveedores.ID_PROVEEDOR` |
| `dw_employees.ID_EMPLOYEE` | `employees.ID_EMPLOYEE` |
| `dw_employees.ID_ROLE` | `c_roles.ID_ROLE` |
| `employees.ID_CONTRACT_TYPE` | `c_contract_types.ID_CONTRACT_TYPE` |
| `employees.ID_EDUCATION` | `c_educations.ID_EDUCATION` |
| `employees.ID_EMPLOYEE_TYPE` | `c_employee_types.ID_EMPLOYEE_TYPE` |
| `employees.ID_GENDER` | `c_genders.ID_GENDER` |
| `employee_bank_accounts.ID_EMPLOYEE` | `employees.ID_EMPLOYEE` |
| `employee_documents.ID_DOCUMENT_TYPE` | `c_document_types.ID_DOCUMENT_TYPE` |
| `employee_documents.ID_EMPLOYEE` | `employees.ID_EMPLOYEE` |
| `llantas.check_id` | `checks.id` |
| `mantenimientos.ID_PROVEEDOR` | `proveedores.ID_PROVEEDOR` |
| `mantenimientos.ID_TIPO` | `c_tipos_mantenimiento.ID_TIPO` |
| `mantenimientos.ID_TRAILER` | `trailers.ID_TRAILER` |
| `mantenimiento_detalle.ID_MANTENIMIENTO` | `mantenimientos.ID_MANTENIMIENTO` |
| `mantenimiento_documentos.ID_MANTENIMIENTO` | `mantenimientos.ID_MANTENIMIENTO` |
| `marcas_dano.check_id` | `checks.id` |
| `pagos_proveedores.ID_PROVEEDOR` | `proveedores.ID_PROVEEDOR` |
| `pagos_proveedores_fechas.ID_PAGO` | `pagos_proveedores.ID_PAGO` |
| `pallets_registrations.ID_CEDI` | `c_cedis.ID_CEDI` |
| `pallets_registrations.ID_EMPLOYEE` | `employees.ID_EMPLOYEE` |
| `payroll.ID_EMPLOYEE` | `employees.ID_EMPLOYEE` |
| `payroll.ID_PSTATUS` | `payroll_status.ID_PSTATUS` |
| `personal_externo.ID_GENDER` | `c_genders.ID_GENDER` |
| `personal_externo_bank_accounts.ID_EXTERNO` | `personal_externo.ID_EXTERNO` |
| `personal_externo_documents.ID_DOCUMENT_TYPE` | `c_document_types_externo.ID_DOCUMENT_TYPE` |
| `personal_externo_documents.ID_EXTERNO` | `personal_externo.ID_EXTERNO` |
| `proveedores_contacto_referencia.ID_PROVEEDOR` | `proveedores.ID_PROVEEDOR` |
| `proveedores_cuenta.ID_BANCO` | `c_bancos.ID_BANCO` |
| `proveedores_cuenta.ID_PROVEEDOR` | `proveedores.ID_PROVEEDOR` |
| `proveedores_direccion.ID_PROVEEDOR` | `proveedores.ID_PROVEEDOR` |
| `purchases_orders.ID_CEDI` | `c_cedis.ID_CEDI` |
| `purchases_orders.ID_STATUS_ORDER` | `status_orders.ID_STATUS_ORDER` |
| `purchases_orders_historys.ID_EMPLOYEE` | `employees.ID_EMPLOYEE` |
| `purchases_orders_historys.ID_PURCHASE_ORDER` | `purchases_orders.ID_PURCHASE_ORDER` |
| `reg_prestamos.ID_EMPLEADO` | `employees.ID_EMPLOYEE` |
| `reg_prestamos_externos.ID_EXTERNO` | `personal_externo.ID_EXTERNO` |
| `role_module_permissions.ID_MODULE` | `c_system_modules.ID_MODULE` |
| `role_module_permissions.ID_ROLE` | `c_roles.ID_ROLE` |
| `role_submodule_permissions.ID_ROLE` | `c_roles.ID_ROLE` |
| `role_submodule_permissions.ID_SUBMODULE` | `c_system_submodules.ID_SUBMODULE` |
| `trailer_checks.ID_TRAILER` | `trailers.ID_TRAILER` |
| `trailer_check_componentes.ID_CHECK` | `trailer_checks.ID_CHECK` |
| `trailer_check_marcas_dano.ID_CHECK` | `trailer_checks.ID_CHECK` |
| `trailer_documents.ID_DOCUMENT_TYPE` | `c_document_types_trailer.ID_DOCUMENT_TYPE` |
| `trailer_documents.ID_TRAILER` | `trailers.ID_TRAILER` |
| `trailer_seguros.ID_PROVEEDOR` | `proveedores.ID_PROVEEDOR` |
| `trailer_seguros.ID_TRAILER` | `trailers.ID_TRAILER` |
| `trailer_seguro_documentos.ID_SEGURO` | `trailer_seguros.ID_SEGURO` |
| `trailer_seguro_pagos.ID_SEGURO` | `trailer_seguros.ID_SEGURO` |
| `trailer_verificaciones.ID_TRAILER` | `trailers.ID_TRAILER` |
| `travels_movements.ID_EMPLOYEE` | `employees.ID_EMPLOYEE` |
| `travels_movements.ID_TYPE_MOTION` | `c_type_motions.ID_TYPE_MOTION` |

## Apéndice C — Disparadores

- `actualiza_estatus_prestamo_insert` — AFTER INSERT en `abono_prestamos`
- `actualiza_estatus_prestamo_externo_insert` — AFTER INSERT en `abono_prestamos_externos`
- `after_reg_prestamos_insert` — AFTER INSERT en `reg_prestamos`
- `after_reg_prestamos_externos_insert` — AFTER INSERT en `reg_prestamos_externos`

## Apéndice D — Cotejaciones

**utf8mb4_unicode_ci** — 30 tabla(s)

`abono_prestamos_externos`, `banco_cuentas`, `banco_movimientos`, `caja_ahorro_abonos`, `caja_ahorro_externo`, `caja_ahorro_externo_abonos`, `comprobacion_gastos`, `comprobacion_gastos_detalle`, `comprobacion_gastos_rubros`, `comprobacion_reaperturas`, `c_document_types_externo`, `c_document_types_trailer`, `c_tipos_mantenimiento`, `mantenimientos`, `mantenimiento_detalle`, `mantenimiento_documentos`, `pagos_proveedores`, `personal_externo`, `personal_externo_bank_accounts`, `personal_externo_documents`, `reg_prestamos_externos`, `trailers`, `trailer_checks`, `trailer_check_componentes`, `trailer_check_marcas_dano`, `trailer_documents`, `trailer_seguros`, `trailer_seguro_documentos`, `trailer_seguro_pagos`, `trailer_verificaciones`

**latin1_swedish_ci** — 25 tabla(s)

`abono_prestamos`, `caja_ahorro`, `checks`, `componentes`, `cxc_facturas`, `cxc_facturas_foraneos_detalle`, `c_bancos`, `c_document_types`, `c_document_types_proveedor`, `c_system_modules`, `c_system_submodules`, `documentos_proveedores`, `employee_bank_accounts`, `employee_documents`, `llantas`, `marcas_dano`, `payroll`, `payroll_status`, `proveedores`, `proveedores_contacto_referencia`, `proveedores_cuenta`, `proveedores_direccion`, `reg_prestamos`, `role_module_permissions`, `role_submodule_permissions`

**utf8mb4_general_ci** — 18 tabla(s)

`agenda_eventos`, `c_cedis`, `c_contract_types`, `c_educations`, `c_employee_types`, `c_genders`, `c_roles`, `c_type_motions`, `c_type_of_trip`, `dw_employees`, `employees`, `pallets_registrations`, `pallets_registrations_history`, `purchases_orders`, `purchases_orders_historys`, `status_orders`, `travels_movements`, `users`

**utf8mb4_uca1400_ai_ci** — 7 tabla(s)

`cierre_anio`, `cierre_anio_detalle`, `c_vacaciones_dias`, `nomina_dispersiones`, `pagos_proveedores_fechas`, `sesiones`, `vacaciones`

**utf8mb4_0900_ai_ci** — 6 tabla(s)

`bitacora`, `bitacora_envios`, `configuracion`, `c_marcas_caja`, `c_tipos_caja`, `c_tipos_transmision`
