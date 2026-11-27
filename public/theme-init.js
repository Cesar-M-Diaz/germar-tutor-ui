// Aplica el tema guardado antes del primer pintado (sin destello oscuro en modo claro).
// Vive en un archivo propio, no en línea, para que la CSP (script-src 'self' + hashes) lo permita.
(function () {
  var theme = 'dark';
  try {
    if (localStorage.getItem('theme') === 'light') theme = 'light';
  } catch (e) {
    /* storage unavailable (private mode): keep the dark default */
  }
  document.documentElement.classList.remove('dark', 'light');
  document.documentElement.classList.add(theme);
})();
