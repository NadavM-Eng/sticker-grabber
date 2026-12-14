// Applies a saved light/dark choice before the page paints. Loaded as a plain
// script in <head> because extension pages cannot run inline scripts.
(() => {
  try {
    const saved = localStorage.getItem('sg-theme');
    if (saved === 'light' || saved === 'dark') document.documentElement.dataset.theme = saved;
  } catch {
    /* storage unavailable: follow the system theme */
  }
})();
