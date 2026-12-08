(function () {
  var root = document.documentElement;
  var stored = localStorage.getItem('zthr_theme');
  var prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  var initial = stored || (prefersDark ? 'dark' : 'light');
  root.setAttribute('data-theme', initial);

  var btn = document.getElementById('themeBtn');
  if (!btn) return;

  function syncBtn() {
    var dark = root.getAttribute('data-theme') === 'dark';
    btn.innerHTML = dark ? '&#9728;' : '&#9790;';
    btn.setAttribute('aria-label', dark ? 'Switch to light mode' : 'Switch to dark mode');
  }

  syncBtn();
  btn.addEventListener('click', function () {
    var next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    root.setAttribute('data-theme', next);
    localStorage.setItem('zthr_theme', next);
    syncBtn();
  });
})();
