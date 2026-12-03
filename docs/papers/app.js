const setCardDepth = (card, d) => {
  card.dataset.depth = d;
  card.querySelectorAll('[data-card-depth]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.cardDepth === d)));
  card.querySelectorAll('[data-panel]').forEach((p) => { p.hidden = p.dataset.panel !== d; });
};
document.getElementById('papers-grid')?.addEventListener('click', (e) => {
  const b = e.target.closest('[data-card-depth]');
  if (b) setCardDepth(b.closest('.paper-card'), b.dataset.cardDepth);
});
document.querySelectorAll('[data-global-depth]').forEach((btn) => btn.addEventListener('click', () => {
  const d = btn.dataset.globalDepth;
  document.querySelectorAll('[data-global-depth]').forEach((x) => x.classList.toggle('ghost', x !== btn));
  document.querySelectorAll('.paper-card').forEach((c) => setCardDepth(c, d));
}));
document.querySelectorAll('[data-group-filter]').forEach((btn) => btn.addEventListener('click', () => {
  const g = btn.dataset.groupFilter;
  document.querySelectorAll('[data-group-filter]').forEach((x) => x.classList.toggle('ghost', x !== btn));
  document.querySelectorAll('.paper-card').forEach((c) => { c.hidden = g !== 'All' && c.dataset.group !== g; });
}));
