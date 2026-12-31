// Page de l'éditeur de documents (/admin/editeur). Toute l'interface est dans public/admin/vendor/editeur.js, construit depuis scripts/editeur/.
export const EDITOR_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' https: data: blob:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
};

export const editorPage = () => `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,interactive-widget=resizes-content"><meta name="robots" content="noindex"><title>Éditeur</title>
<script>try{const t=localStorage.getItem("mem-theme");if(t)document.documentElement.dataset.theme=t}catch(_){}</script></head><body><noscript>L'éditeur a besoin de JavaScript.</noscript><script src="/admin/vendor/editeur.js"></script></body></html>`;
