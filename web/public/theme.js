(function () {
  // ?theme=dark or ?theme=light in the address sets and remembers the theme.
  var q = new URLSearchParams(location.search).get('theme');
  if (q === 'light' || q === 'dark') localStorage.setItem('tandem-theme', q);
  var t = localStorage.getItem('tandem-theme');
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
  var qp = new URLSearchParams(location.search).get('palette');
  if (qp) localStorage.setItem('tandem-palette', qp);
  document.documentElement.dataset.palette = localStorage.getItem('tandem-palette') || 'health';
  var qs = new URLSearchParams(location.search).get('skin');
  if (qs) localStorage.setItem('tandem-skin', qs);
  document.documentElement.dataset.skin = localStorage.getItem('tandem-skin') || 'glass';
})();
