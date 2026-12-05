// The host-page side of auto-height. A real host site copies this, with the frame's id and Vault's origin.
(function () {
  var frame = document.getElementById('sv');
  var frameOrigin = new URL(frame.src, location.href).origin;
  window.addEventListener('message', function (ev) {
    if (ev.origin !== frameOrigin || ev.source !== frame.contentWindow) return; // only our frame, from its own origin
    var d = ev.data;
    if (!d || d.type !== 'stone-vis:height' || d.version !== 1) return;
    var h = Number(d.height);
    if (isFinite(h) && h >= 300 && h <= 8000) { frame.style.height = Math.ceil(h) + 'px'; frame.setAttribute('scrolling', 'no'); }
  });
})();
