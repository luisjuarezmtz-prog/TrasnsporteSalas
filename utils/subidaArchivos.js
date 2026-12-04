// utils/subidaArchivos.js — Lo común a todas las cargas de archivos.
//
// Dos problemas que se repetían en cada módulo que sube documentos:
//
// 1. La carpeta destino solo se creaba al arrancar el servidor. Si se
//    borraba después, o si un despliegue dejaba el volumen de uploads
//    vacío, multer tronaba con ENOENT en cada carga hasta reiniciar.
//
// 2. Cualquier falla de multer (archivo muy grande, formato no
//    permitido, disco lleno) salía como la página de error HTML de
//    Express. El front intenta leerla como JSON, truena, y acaba
//    diciendo "Error de conexión", que no le dice nada a quien está
//    subiendo el archivo ni deja saber si fue culpa suya.
'use strict';

const fs = require('fs');

// Para `destination` de multer: asegura la carpeta en CADA carga.
function carpetaSegura(dir) {
  return (_req, _file, cb) => {
    try {
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      cb(null, dir);
    } catch (err) {
      cb(err);
    }
  };
}

// Envuelve un middleware de multer para que sus errores salgan en JSON
// con un motivo que se pueda leer en pantalla.
//
//   router.post('/x', recibirArchivo(upload.single('doc'), 10), handler)
//
// topeMb es solo para el texto del aviso; el límite real sigue siendo el
// que trae la instancia de multer.
function recibirArchivo(middleware, topeMb) {
  return (req, res, next) => middleware(req, res, (err) => {
    if (!err) return next();

    console.error('Error al recibir el archivo:', err.message);

    let mensaje = err.message || 'No se pudo recibir el archivo.';
    if (err.code === 'LIMIT_FILE_SIZE') {
      mensaje = topeMb
        ? `El archivo pesa más de ${topeMb} MB.`
        : 'El archivo pesa demasiado.';
    } else if (err.code === 'ENOENT' || err.code === 'EACCES' || err.code === 'ENOSPC') {
      // Esto no es culpa de quien sube el archivo: que no se quede
      // pensando que su documento está mal.
      mensaje = 'No se pudo guardar el archivo en el servidor.';
    }

    res.status(400).json({ success: false, message: mensaje });
  });
}

module.exports = { carpetaSegura, recibirArchivo };
