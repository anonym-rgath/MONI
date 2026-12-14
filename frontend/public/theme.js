// Applies the saved appearance before the first paint, so a reload does not flash the system scheme.
// A file, not inline: the CSP allows only script-src 'self'. Without an entry the page follows the system (tokens.css).
try {
  const choice = localStorage.getItem('moni.appearance')
  if (choice === 'light' || choice === 'dark') document.documentElement.dataset.theme = choice
} catch {
  /* storage blocked: the system scheme applies until React starts */
}
