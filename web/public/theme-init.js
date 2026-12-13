// Runs before first paint (loaded synchronously from <head>) so the page never
// flashes the wrong theme. Kept as an external file to satisfy the strict CSP.
(function () {
  var pref = "system";
  try {
    pref = localStorage.getItem("theme") || "system";
  } catch (e) {
    // Storage disabled: follow the system setting.
  }
  var dark = pref === "dark" || (pref !== "light" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
})();
