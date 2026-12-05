// public/js/sesion.js — Guardia de sesión del lado del navegador
//
// La seguridad real vive en el servidor (middleware/sesion.js): aunque
// alguien borre este archivo o lo desactive, la API seguiría respondiendo
// 401. Esto es solo para que la experiencia sea decente: que al vencer la
// sesión te mande al login en vez de dejarte viendo tablas vacías o
// errores en la consola.
(function () {
  'use strict';

  var LOGIN = 'index.html';

  function enLogin() {
    return /(^|\/)index\.html$/.test(location.pathname) || location.pathname === '/';
  }

  function alLogin() {
    if (enLogin()) return;
    try { localStorage.clear(); } catch (e) { /* modo privado */ }
    location.href = LOGIN;
  }

  // Cualquier 401 de nuestra propia API significa "no hay sesión":
  // el único 401 que emite este sistema es el del guardia.
  // Un 403 con sinPermiso significa que el rol no tiene ese módulo. Pasa
  // solo si alguien escribe la URL a mano, porque el menú ya esconde lo
  // que no le toca. Aun así conviene decirlo con claridad: sin esto la
  // pantalla mostraba "Error en la respuesta del servidor", que no
  // explica nada y parece una falla del sistema.
  var yaAvisado = false;
  function avisarSinPermiso() {
    if (yaAvisado) return;
    yaAvisado = true;
    var texto = 'Tu rol no tiene acceso a esta sección.';
    if (typeof window.showAlert === 'function') window.showAlert(texto);
    else alert(texto);
    setTimeout(function () { location.href = 'dashboard.html'; }, 1500);
  }

  var fetchOriginal = window.fetch.bind(window);
  window.fetch = function (recurso, opciones) {
    return fetchOriginal(recurso, opciones).then(function (respuesta) {
      var url = (typeof recurso === 'string') ? recurso : (recurso && recurso.url) || '';
      var ajena = /^https?:\/\//i.test(url) && url.indexOf(location.origin) !== 0;
      if (!ajena) {
        if (respuesta.status === 401) alLogin();
        // Se mira una copia: leer el cuerpo aquí dejaría a la página sin él.
        else if (respuesta.status === 403) {
          respuesta.clone().json().then(function (d) {
            if (d && d.sinPermiso) avisarSinPermiso();
          }).catch(function () { /* no era JSON: que lo maneje la página */ });
        }
      }
      return respuesta;
    });
  };

  // Cierra la sesión en el servidor (borra el registro y la cookie) y
  // luego regresa al login. Si la llamada falla igual se sale: más vale
  // sacar al usuario que dejarlo creyendo que cerró sesión.
  window.cerrarSesion = function () {
    var ir = function () {
      try { localStorage.clear(); } catch (e) {}
      location.href = LOGIN;
    };
    fetchOriginal('/api/logout', { method: 'POST' }).then(ir, ir);
  };

  // Nombre histórico, por las páginas que ya llaman logout().
  if (typeof window.logout !== 'function') window.logout = window.cerrarSesion;

  // Al abrir la página se confirma que la sesión siga viva. Evita el caso
  // de una pestaña abierta desde ayer que parece funcionar hasta que
  // tocas algo.
  if (!enLogin()) {
    fetchOriginal('/api/sesion').then(function (r) {
      if (r.status === 401) { alLogin(); return null; }
      return r.json();
    }).then(function (datos) {
      if (!datos || !datos.success) return;
      // Se refresca lo que las páginas pintan desde localStorage, para
      // que no quede desfasado si cambió el rol.
      try {
        localStorage.setItem('usuario_salas', datos.user);
        localStorage.setItem('username', datos.user);
        if (datos.rol !== null && datos.rol !== undefined) localStorage.setItem('rol', datos.rol);
      } catch (e) {}
    }).catch(function () { /* sin red: que la página siga */ });
  }
})();
