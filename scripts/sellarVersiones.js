#!/usr/bin/env node
// scripts/sellarVersiones.js — Le pone versión a los .js y .css propios.
//
//     node scripts/sellarVersiones.js            (sella public/)
//     node scripts/sellarVersiones.js --revisar  (solo avisa, no escribe)
//
// EL PROBLEMA QUE RESUELVE, QUE YA NOS COSTÓ UNA VEZ
// Hostinger sirve los archivos estáticos con `Cache-Control: public,
// max-age=604800`: siete días. Los .html no llevan esa cabecera, así
// que el navegador los revalida siempre; los .js y .css NO. Resultado:
// después de un despliegue, quien ya había entrado se queda con el HTML
// nuevo y el JavaScript viejo durante una semana.
//
// Eso pasó el 31 de diciembre de 2026 con el Check de Cajas. El HTML
// nuevo traía los combos de marca y tipo vacíos (ahora se llenan desde
// Catálogos), pero el app.js viejo seguía en caché porque la etiqueta
// decía `app.js?v=4` y ese 4 no se subió al cambiar el archivo. El
// app.js viejo le asignaba al combo un valor que ya no estaba entre sus
// opciones, y un <select> al que se le asigna un valor que no tiene se
// queda EN BLANCO sin dar ningún error. La caja se había guardado bien;
// solo no se veía.
//
// POR QUÉ LA VERSIÓN SALE DEL CONTENIDO Y NO DE UN NÚMERO A MANO
// Porque el número a mano ya se olvidó una vez, y no hay nada que avise
// cuando se olvida: el despliegue sale bien, el archivo sube bien, y el
// error aparece días después en la pantalla de alguien más. Aquí la
// versión es el hash del propio archivo: si el archivo cambia, la
// dirección cambia sola, y el navegador no tiene de dónde sacar una
// copia vieja. Si no cambia, la dirección tampoco, y la caché sigue
// sirviendo (que es justo lo que se quiere).
//
// CUÁNDO CORRERLO
// Antes de cada despliegue, y se versiona el resultado: así lo que está
// en el repositorio es lo mismo que se sirve. `--revisar` devuelve
// código 1 si algo quedó sin sellar, para poder encadenarlo.
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const RAIZ = path.join(__dirname, '..', 'public');
const soloRevisar = process.argv.includes('--revisar');

// Toma src= o href= de un .js o .css, con o sin ?v= ya puesto. Se deja
// fuera cualquier cosa que empiece en http o en //: esos son de otro
// servidor y su caché no es asunto nuestro.
const REFERENCIA = /(src|href)="(?!https?:|\/\/)([^"?]+\.(?:js|css))(\?v=[^"]*)?"/g;

function huella(archivo) {
  return crypto.createHash('sha256')
    .update(fs.readFileSync(archivo))
    .digest('hex').slice(0, 8);
}

function htmls(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return htmls(p);
    return e.name.endsWith('.html') ? [p] : [];
  });
}

const cache = new Map();
function huellaDe(ruta) {
  if (!cache.has(ruta)) {
    const abs = path.join(RAIZ, ruta);
    cache.set(ruta, fs.existsSync(abs) ? huella(abs) : null);
  }
  return cache.get(ruta);
}

let tocados = 0, referencias = 0, desfasadas = 0;
const perdidos = new Set();

for (const archivo of htmls(RAIZ)) {
  const antes = fs.readFileSync(archivo, 'utf8');
  const despues = antes.replace(REFERENCIA, (todo, attr, ruta, viejo) => {
    referencias++;
    const h = huellaDe(ruta);
    if (!h) { perdidos.add(ruta); return todo; }
    const nuevo = `?v=${h}`;
    if (viejo !== nuevo) desfasadas++;
    return `${attr}="${ruta}${nuevo}"`;
  });

  if (despues !== antes) {
    tocados++;
    if (!soloRevisar) fs.writeFileSync(archivo, despues, 'utf8');
  }
}

console.log(`${referencias} referencia(s) a recursos propios en ${htmls(RAIZ).length} página(s).`);
if (perdidos.size) {
  console.log('AVISO: estas rutas no existen en public/ y se dejaron como estaban:');
  perdidos.forEach(p => console.log('   ' + p));
}

if (soloRevisar) {
  if (desfasadas) {
    console.log(`${desfasadas} referencia(s) con la versión desfasada, en ${tocados} página(s).`);
    console.log('Corra: node scripts/sellarVersiones.js');
    process.exit(1);
  }
  console.log('Todas las versiones al día.');
} else {
  console.log(tocados ? `${tocados} página(s) actualizadas, ${desfasadas} referencia(s) resselladas.`
                      : 'Nada que cambiar: todas las versiones ya estaban al día.');
}
