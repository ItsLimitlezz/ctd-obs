// "?embed=1" on the page's address (Relay Max: /obs/?embed=1): the page is one part of a page of Relay's, which shows
// it in a frame and draws the header itself. Then this page draws no header or footer of Relay's and fills its window
// (js/shell/relay-shell.js, css/relay-shell.css), and a link that leaves the page leaves in the window around it.
// Supervised mode only: standalone CTD OBS Web forbids frames (Caddyfile) and ignores the parameter.

export const embedded = new URLSearchParams(location.search).get('embed') === '1';

// The window a link that leaves the page goes to: the one around the frame, if it is a page of this same origin.
function outer() {
  if (!embedded || window.top === window) return window;
  try {
    return window.top.location.origin === location.origin ? window.top : window;
  } catch {
    return window; // another site's page around us: not ours to move
  }
}

// Leaves the page for `href` (a checked path on this origin).
export function leave(href) {
  outer().location.assign(new URL(href, location.href).href);
}
