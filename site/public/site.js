// Cirrus × Glassbox project page — tabs, copy buttons, reveal and header state.
(() => {
  const root = document.documentElement;
  root.classList.add('js-ready');

  // Header gains a solid background once the page scrolls.
  const header = document.getElementById('site-header');
  const setHeader = () => header && header.classList.toggle('scrolled', window.scrollY > 24);
  setHeader();
  window.addEventListener('scroll', setHeader, { passive: true });

  // Code tabs (ARIA tab pattern with arrow keys).
  document.querySelectorAll('[data-tabs]').forEach((shell) => {
    const tabs = [...shell.querySelectorAll('[role="tab"]')];
    const panels = tabs.map((tab) => document.getElementById(tab.getAttribute('aria-controls'))).filter(Boolean);
    if (!tabs.length) return;

    const activate = (tab, focus = false) => {
      tabs.forEach((item) => {
        const selected = item === tab;
        item.setAttribute('aria-selected', String(selected));
        item.tabIndex = selected ? 0 : -1;
        const panel = document.getElementById(item.getAttribute('aria-controls'));
        if (panel) panel.hidden = !selected;
      });
      if (focus) tab.focus();
    };

    tabs.forEach((tab, index) => {
      tab.addEventListener('click', () => activate(tab));
      tab.addEventListener('keydown', (event) => {
        let next = null;
        if (event.key === 'ArrowRight') next = tabs[(index + 1) % tabs.length];
        else if (event.key === 'ArrowLeft') next = tabs[(index - 1 + tabs.length) % tabs.length];
        else if (event.key === 'Home') next = tabs[0];
        else if (event.key === 'End') next = tabs[tabs.length - 1];
        if (next) {
          event.preventDefault();
          activate(next, true);
        }
      });
    });

    // Copy copies the visible code panel as plain text.
    const copyButton = shell.querySelector('[data-copy]');
    if (copyButton) {
      let resetTimer = 0;
      copyButton.addEventListener('click', async () => {
        const visible = panels.find((panel) => !panel.hidden) || panels[0];
        if (!visible) return;
        const text = visible.innerText.replace(/\u00a0/g, ' ');
        let ok = false;
        try {
          if (navigator.clipboard && window.isSecureContext) {
            await navigator.clipboard.writeText(text);
            ok = true;
          }
        } catch { /* fall through to legacy copy */ }
        if (!ok) {
          const area = document.createElement('textarea');
          area.value = text;
          area.setAttribute('readonly', '');
          area.style.position = 'fixed';
          area.style.opacity = '0';
          document.body.append(area);
          area.select();
          try { ok = document.execCommand('copy'); } catch { ok = false; }
          area.remove();
        }
        const label = copyButton.querySelector('span');
        window.clearTimeout(resetTimer);
        copyButton.classList.toggle('copied', ok);
        if (label) label.textContent = ok ? 'Copied' : 'Press Ctrl+C';
        resetTimer = window.setTimeout(() => {
          copyButton.classList.remove('copied');
          if (label) label.textContent = 'Copy';
        }, 1800);
      });
    }
  });

  // Gentle reveal on scroll. Content is visible if scripts or observers are unavailable.
  const items = [...document.querySelectorAll('.reveal')];
  const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!items.length) return;
  if (reduceMotion || !('IntersectionObserver' in window)) {
    items.forEach((item) => item.classList.add('is-visible'));
    return;
  }
  const observer = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (entry.isIntersecting) {
        entry.target.classList.add('is-visible');
        observer.unobserve(entry.target);
      }
    });
  }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
  items.forEach((item) => observer.observe(item));
})();
