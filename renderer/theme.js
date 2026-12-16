// Runs before the page paints so there is no light flash in night mode.
// "system" = no attribute (CSS follows the OS); "light" / "dark" are explicit.
(function () {
  var t = null;
  try { t = localStorage.getItem('agentdesk-theme'); } catch (e) { /* storage unavailable */ }
  if (t === 'light' || t === 'dark') document.documentElement.setAttribute('data-theme', t);
})();
