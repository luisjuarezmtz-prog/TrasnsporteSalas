#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""Arma el diccionario de datos como libro de Excel.

    node scripts/diccionarioDatos.js --json datos.json
    python scripts/diccionarioExcel.py datos.json docs/DICCIONARIO_DATOS.xlsx

POR QUE EN DOS PASOS
La parte dificil del diccionario no es el formato sino las
descripciones, y esas viven en scripts/diccionarioDatos.js junto al
lector del esquema. Si este archivo volviera a describir las tablas por
su cuenta, tendriamos dos diccionarios que se irian separando sin que
nadie se entere. Asi que el generador de Node exporta el esquema YA
FUSIONADO con la prosa, y aqui solo se le da forma de hoja de calculo.

SOBRE LAS FORMULAS
Las unicas formulas van en la hoja Resumen, que es lo unico derivado:
los conteos por modulo. Todo lo demas son observaciones de la base en el
momento de generarlo, no resultados calculados, y escribirlos como
formula seria fingir que la hoja se recalcula sola cuando la verdad es
que hay que volver a correr el generador contra la base.

En esta maquina no hay LibreOffice, asi que las formulas del Resumen se
guardan sin valor en cache: Excel las calcula al abrir el archivo, pero
un visor que lea solo los valores guardados vera esas celdas vacias. Se
avisa en la propia hoja para que nadie crea que salieron mal.
"""
import json
import sys

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.table import Table, TableStyleInfo

FUENTE = "Arial"

# Paleta sobria: un azul para encabezados, un ambar para las advertencias
# y un gris para lo que esta vacio. Nada mas, para que el color signifique
# algo cuando aparezca.
AZUL = "1F3864"
AZUL_SUAVE = "D9E2F3"
AMBAR = "FFF2CC"
AMBAR_TEXTO = "7F6000"
GRIS = "F2F2F2"
GRIS_TEXTO = "808080"

borde_fino = Border(*[Side(style="thin", color="BFBFBF")] * 4)


def encabezar(hoja, titulos, anchos, fila=1):
    """Escribe la fila de encabezado y fija anchos."""
    for i, (t, a) in enumerate(zip(titulos, anchos), start=1):
        c = hoja.cell(row=fila, column=i, value=t)
        c.font = Font(name=FUENTE, size=10, bold=True, color="FFFFFF")
        c.fill = PatternFill("solid", fgColor=AZUL)
        c.alignment = Alignment(vertical="center", horizontal="left", wrap_text=True)
        c.border = borde_fino
        hoja.column_dimensions[get_column_letter(i)].width = a
    hoja.row_dimensions[fila].height = 28
    hoja.freeze_panes = hoja.cell(row=fila + 1, column=1)


def poner(hoja, fila, col, valor, *, negrita=False, ajustar=False,
          color=None, fondo=None, arriba=True, cursiva=False):
    c = hoja.cell(row=fila, column=col, value=valor)
    c.font = Font(name=FUENTE, size=10, bold=negrita, italic=cursiva,
                  color=color or "000000")
    c.alignment = Alignment(vertical="top" if arriba else "center", wrap_text=ajustar)
    c.border = borde_fino
    if fondo:
        c.fill = PatternFill("solid", fgColor=fondo)
    return c


def como_tabla(hoja, n_cols, n_filas, nombre):
    """Autofiltro con estilo de tabla: es lo que hace navegable 773 renglones."""
    if n_filas < 1:
        return
    ref = f"A1:{get_column_letter(n_cols)}{n_filas + 1}"
    t = Table(displayName=nombre, ref=ref)
    t.tableStyleInfo = TableStyleInfo(
        name="TableStyleLight9", showRowStripes=True, showColumnStripes=False)
    hoja.add_table(t)


# ─────────────────────────────────────────────────────────────────────
def hoja_leeme(wb, d):
    h = wb.create_sheet("Léeme")
    h.column_dimensions["A"].width = 4
    h.column_dimensions["B"].width = 34
    h.column_dimensions["C"].width = 104

    poner(h, 1, 2, "Diccionario de datos", negrita=True).font = Font(
        name=FUENTE, size=18, bold=True, color=AZUL)
    poner(h, 2, 2, "Transportes Salas", cursiva=True, color=GRIS_TEXTO)

    f = 4
    for etiqueta, valor in [
        ("Generado el", d["generado"]),
        ("Contra", d["version"]),
        ("Tablas", d["totales"]["tablas"]),
        ("Columnas", d["totales"]["columnas"]),
        ("Llaves foráneas", d["totales"]["fks"]),
        ("Tablas vacías", f'{d["totales"]["vacias"]} de {d["totales"]["tablas"]}'),
    ]:
        poner(h, f, 2, etiqueta, negrita=True, fondo=AZUL_SUAVE)
        poner(h, f, 3, valor)
        f += 1

    f += 1
    poner(h, f, 2, "Cómo se rehace", negrita=True).font = Font(
        name=FUENTE, size=13, bold=True, color=AZUL)
    f += 1
    poner(h, f, 2, "Este libro se genera; no se edita a mano.", ajustar=True)
    poner(h, f, 3,
          "node scripts/diccionarioDatos.js --json datos.json\n"
          "python scripts/diccionarioExcel.py datos.json docs/DICCIONARIO_DATOS.xlsx",
          ajustar=True)
    h.row_dimensions[f].height = 32
    f += 2

    poner(h, f, 2, "Antes de usar esta base, lea esto", negrita=True).font = Font(
        name=FUENTE, size=13, bold=True, color=AZUL)
    f += 1
    poner(h, f, 2,
          "Cosas que no se deducen mirando el esquema y que ya costaron errores reales.",
          cursiva=True, color=GRIS_TEXTO, ajustar=True)
    f += 2

    for i, a in enumerate(d["avisos"], start=1):
        poner(h, f, 2, f'{i}. {sin_marcas(a["titulo"])}', negrita=True,
              ajustar=True, fondo=AMBAR, color=AMBAR_TEXTO)
        c = poner(h, f, 3, sin_marcas(a["cuerpo"]), ajustar=True, fondo=AMBAR)
        h.row_dimensions[f].height = max(32, 13 * (len(sin_marcas(a["cuerpo"])) // 95 + 1))
        f += 1

    f += 1
    poner(h, f, 2, "Sobre la hoja Resumen", negrita=True)
    poner(h, f, 3,
          "Sus conteos son fórmulas y Excel los calcula al abrir el archivo. "
          "Si abre este libro con un visor que solo lee valores guardados, "
          "esas celdas se verán vacías: no es un error.", ajustar=True)
    h.row_dimensions[f].height = 32
    return h


def sin_marcas(t):
    """Quita el Markdown: en una celda los asteriscos y comillas estorban."""
    return (t.replace("**", "").replace("`", "")
             .replace("*", "").strip())


def hoja_tablas(wb, d):
    h = wb.create_sheet("Tablas")
    encabezar(h,
              ["Módulo", "Tabla", "Para qué sirve", "Ojo", "Renglones", "Columnas", "Cotejación"],
              [30, 32, 70, 70, 11, 10, 22])
    f = 2
    for m in d["modulos"]:
        for t in m["tablas"]:
            vacia = t["filas"] == 0
            fondo = GRIS if vacia else None
            color = GRIS_TEXTO if vacia else None
            poner(h, f, 1, m["titulo"], ajustar=True, fondo=fondo, color=color)
            poner(h, f, 2, t["nombre"], negrita=True, fondo=fondo, color=color)
            poner(h, f, 3, sin_marcas(t["que"]), ajustar=True, fondo=fondo, color=color)
            if t["ojo"]:
                poner(h, f, 4, sin_marcas(t["ojo"]), ajustar=True,
                      fondo=AMBAR, color=AMBAR_TEXTO)
            else:
                poner(h, f, 4, "", fondo=fondo)
            poner(h, f, 5, t["filas"], fondo=fondo, color=color)
            poner(h, f, 6, len(t["columnas"]), fondo=fondo, color=color)
            poner(h, f, 7, t["cotejacion"], fondo=fondo, color=color)
            h.row_dimensions[f].height = 42
            f += 1
    como_tabla(h, 7, f - 2, "TablaIndice")
    return f - 2


def hoja_columnas(wb, d):
    h = wb.create_sheet("Columnas")
    encabezar(h,
              ["Módulo", "Tabla", "Columna", "Tipo", "Nulo", "Llave", "Apunta a", "Notas"],
              [28, 30, 30, 18, 7, 9, 34, 56])
    f = 2
    for m in d["modulos"]:
        for t in m["tablas"]:
            for c in t["columnas"]:
                destacar = bool(c["propia"])
                poner(h, f, 1, m["titulo"])
                poner(h, f, 2, t["nombre"])
                poner(h, f, 3, c["nombre"], negrita=bool(c["llave"]))
                poner(h, f, 4, c["tipo"])
                poner(h, f, 5, "sí" if c["nulo"] else "no")
                poner(h, f, 6, c["llave"])
                poner(h, f, 7, c["apunta"])
                poner(h, f, 8, c["notas"], ajustar=True,
                      fondo=AMBAR if destacar else None,
                      color=AMBAR_TEXTO if destacar else None)
                f += 1
    como_tabla(h, 8, f - 2, "TablaColumnas")
    return f - 2


def hoja_llaves(wb, d):
    h = wb.create_sheet("Llaves foráneas")
    encabezar(h, ["Desde tabla", "Desde columna", "Hacia tabla", "Hacia columna"],
              [34, 32, 34, 32])
    f = 2
    for k in sorted(d["fks"], key=lambda x: (x["desdeTabla"], x["desdeColumna"])):
        poner(h, f, 1, k["desdeTabla"])
        poner(h, f, 2, k["desdeColumna"])
        poner(h, f, 3, k["haciaTabla"], negrita=True)
        poner(h, f, 4, k["haciaColumna"])
        f += 1
    como_tabla(h, 4, f - 2, "TablaLlaves")
    return f - 2


def hoja_indices_disparadores(wb, d):
    h = wb.create_sheet("Índices y disparadores")
    encabezar(h, ["Tabla", "Tipo", "Nombre", "Detalle"], [32, 16, 38, 50])
    f = 2
    for m in d["modulos"]:
        for t in m["tablas"]:
            for i in t["indices"]:
                poner(h, f, 1, t["nombre"])
                poner(h, f, 2, "Índice único" if i["unico"] else "Índice")
                poner(h, f, 3, i["nombre"])
                poner(h, f, 4, i["cols"], ajustar=True)
                f += 1
            for x in t["disparadores"]:
                poner(h, f, 1, t["nombre"], fondo=AMBAR, color=AMBAR_TEXTO)
                poner(h, f, 2, "Disparador", fondo=AMBAR, color=AMBAR_TEXTO, negrita=True)
                poner(h, f, 3, x["nombre"], fondo=AMBAR, color=AMBAR_TEXTO)
                poner(h, f, 4, x["cuando"], fondo=AMBAR, color=AMBAR_TEXTO)
                f += 1
    como_tabla(h, 4, f - 2, "TablaIndices")
    return f - 2


def hoja_resumen(wb, d, filas_tablas):
    """Lo unico derivado del libro, y por eso lo unico con formulas."""
    h = wb.create_sheet("Resumen")
    encabezar(h, ["Módulo", "Tablas", "Columnas", "Renglones", "De qué trata"],
              [32, 10, 12, 13, 86])
    ultima = filas_tablas + 1   # ultima fila con datos en la hoja Tablas
    f = 2
    for m in d["modulos"]:
        titulo = m["titulo"]
        poner(h, f, 1, titulo, negrita=True)
        # COUNTIF/SUMIF: funciones de 2007, las mas seguras de evaluar.
        h.cell(row=f, column=2,
               value=f"=COUNTIF(Tablas!$A$2:$A${ultima},$A{f})").font = Font(name=FUENTE, size=10)
        h.cell(row=f, column=3,
               value=f"=SUMIF(Tablas!$A$2:$A${ultima},$A{f},Tablas!$F$2:$F${ultima})"
               ).font = Font(name=FUENTE, size=10)
        h.cell(row=f, column=4,
               value=f"=SUMIF(Tablas!$A$2:$A${ultima},$A{f},Tablas!$E$2:$E${ultima})"
               ).font = Font(name=FUENTE, size=10)
        for col in (2, 3, 4):
            h.cell(row=f, column=col).border = borde_fino
            h.cell(row=f, column=col).number_format = "#,##0"
            h.cell(row=f, column=col).alignment = Alignment(vertical="center")
        poner(h, f, 5, m["resumen"], ajustar=True)
        h.row_dimensions[f].height = 34
        f += 1

    poner(h, f, 1, "TOTAL", negrita=True, fondo=AZUL_SUAVE)
    for col, letra in ((2, "B"), (3, "C"), (4, "D")):
        c = h.cell(row=f, column=col, value=f"=SUM({letra}2:{letra}{f - 1})")
        c.font = Font(name=FUENTE, size=10, bold=True)
        c.fill = PatternFill("solid", fgColor=AZUL_SUAVE)
        c.border = borde_fino
        c.number_format = "#,##0"
    poner(h, f, 5, "", fondo=AZUL_SUAVE)

    f += 2
    poner(h, f, 1, "Nota", negrita=True)
    poner(h, f, 2,
          "Estos conteos son fórmulas sobre la hoja Tablas; Excel los calcula al abrir "
          "el archivo. Se escribieron así, y no como números fijos, porque son lo único "
          "del libro que se deduce de otra hoja. Todo lo demás son lecturas de la base "
          "en el momento de generarlo.", ajustar=True)
    h.merge_cells(start_row=f, start_column=2, end_row=f, end_column=5)
    h.row_dimensions[f].height = 46
    return h


def main():
    if len(sys.argv) < 3:
        print("uso: python scripts/diccionarioExcel.py <datos.json> <salida.xlsx>")
        sys.exit(1)
    with open(sys.argv[1], encoding="utf-8") as fp:
        d = json.load(fp)

    wb = Workbook()
    wb.remove(wb.active)

    hoja_leeme(wb, d)
    n_tablas = hoja_tablas(wb, d)
    n_cols = hoja_columnas(wb, d)
    n_fks = hoja_llaves(wb, d)
    n_idx = hoja_indices_disparadores(wb, d)
    hoja_resumen(wb, d, n_tablas)

    # El orden en que conviene encontrarlas, no el orden en que se armaron.
    wb.move_sheet("Resumen", offset=-4)

    wb.save(sys.argv[2])
    print(f"{n_tablas} tablas, {n_cols} columnas, {n_fks} llaves, {n_idx} índices/disparadores "
          f"-> {sys.argv[2]}")


if __name__ == "__main__":
    main()
