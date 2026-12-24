// A classic script, first in index.html: it runs even when the page's modules can't load. If one of the page's own
// scripts or stylesheets fails (a network change, a 502 while CTD OBS restarts), the page would stay as its static
// HTML for good, so it is loaded again: after 1.5 s, then 3, 6 … 30 s, and only once the file that failed answers
// again (reloading without a network would leave the browser's own error page there, with nothing to try again).
(function () {
  var KEY = 'ctd-obs-web.reloads';
  var waiting = false;
  var count = function (n) {
    try {
      if (n === undefined) return Number(sessionStorage.getItem(KEY)) || 0;
      if (n) sessionStorage.setItem(KEY, String(n));
      else sessionStorage.removeItem(KEY);
    } catch (e) {
      // no storage: every wait is the first one
    }
    return n || 0;
  };
  var again = function (url, tries) {
    setTimeout(function () {
      fetch(url, { cache: 'no-store' }).then(
        function (r) {
          if (!r.ok) return again(url, tries + 1);
          count(tries + 1);
          location.reload();
        },
        function () {
          again(url, tries + 1);
        },
      );
    }, Math.min(30000, 1500 * Math.pow(2, Math.min(tries, 5))));
  };
  // a load error doesn't bubble, so listen on the way down; a module that can't load fails on its <script>
  addEventListener('error', function (e) {
    var el = e.target;
    var url = el && (el.tagName === 'SCRIPT' ? el.src : el.tagName === 'LINK' && el.rel === 'stylesheet' ? el.href : '');
    if (!url || waiting) return;
    waiting = true;
    again(url, count());
  }, true);
  addEventListener('load', function () {
    if (!waiting) count(0);
  });
})();
