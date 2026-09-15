// Applique le thème mémorisé AVANT le premier rendu, pour qu'un compte en thème sombre ne voie
// pas la page flasher en clair le temps que /me réponde. Fichier externe et non script inline :
// la CSP de nginx n'autorise que `script-src 'self'`. Même clé et mêmes valeurs que
// src/utils/theme.ts, qui prend le relais une fois le compte chargé.
(function () {
  try {
    var theme = localStorage.getItem("etic-theme");
    if (theme === "light" || theme === "dark") {
      document.documentElement.setAttribute("data-theme", theme);
    }
  } catch {
    // Stockage inaccessible : le thème du système s'applique, puis celui du compte.
  }
})();
