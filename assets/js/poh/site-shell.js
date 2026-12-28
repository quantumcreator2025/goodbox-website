/**
 * Pieces of Hope: mobile menu for the new pages.
 * It works like the existing pages' hamburger, but as a real <button> with aria-expanded.
 * Only the new Pieces of Hope pages load this file.
 */
export function initSiteShell() {
  const toggle = document.querySelector('.poh-shell .hamburger');
  const menu = document.querySelector('.poh-shell .nav-menu');
  if (!toggle || !menu) return;

  const setOpen = (open) => {
    menu.classList.toggle('active', open);
    toggle.setAttribute('aria-expanded', String(open));
  };

  toggle.addEventListener('click', () => setOpen(!menu.classList.contains('active')));
  menu.querySelectorAll('a').forEach((link) => link.addEventListener('click', () => setOpen(false)));
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && menu.classList.contains('active')) {
      setOpen(false);
      toggle.focus();
    }
  });
}
