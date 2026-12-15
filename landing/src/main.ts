import Lenis from 'lenis';
import 'lenis/dist/lenis.css';
import { initHeroStreamlines } from './streamlines';

function initStickyHeader(): void {
  const header = document.querySelector<HTMLElement>('[data-site-header]');
  if (!header) {
    return;
  }

  const syncHeader = (): void => {
    header.classList.toggle('is-scrolled', window.scrollY > 24);
  };

  syncHeader();
  window.addEventListener('scroll', syncHeader, { passive: true });
}

function initActiveNavPills(): void {
  const pills = Array.from(document.querySelectorAll<HTMLAnchorElement>('[data-nav-pill]'));
  if (pills.length === 0) {
    return;
  }

  const sectionTargets = pills
    .map((pill) => {
      const href = pill.getAttribute('href');
      if (!href || !href.startsWith('#')) {
        return null;
      }
      const section = document.querySelector<HTMLElement>(href);
      return section ? { pill, section } : null;
    })
    .filter((item): item is { pill: HTMLAnchorElement; section: HTMLElement } => item !== null);

  if (sectionTargets.length === 0) {
    return;
  }

  const setActive = (activePill: HTMLAnchorElement): void => {
    for (const { pill } of sectionTargets) {
      const match = pill === activePill;
      pill.classList.toggle('is-active', match);
      if (match) {
        pill.setAttribute('aria-current', 'location');
      } else {
        pill.removeAttribute('aria-current');
      }
    }
  };

  for (const { pill } of sectionTargets) {
    pill.addEventListener('click', () => {
      setActive(pill);
    });
  }

  const observer = new IntersectionObserver(
    (entries) => {
      const visible = entries
        .filter((entry) => entry.isIntersecting)
        .sort((a, b) => b.intersectionRatio - a.intersectionRatio);

      if (visible.length === 0) {
        return;
      }

      const topSection = visible[0].target;
      const found = sectionTargets.find((item) => item.section === topSection);
      if (found) {
        setActive(found.pill);
      }
    },
    {
      rootMargin: '-28% 0px -52% 0px',
      threshold: [0.05, 0.25, 0.5],
    },
  );

  for (const { section } of sectionTargets) {
    observer.observe(section);
  }
}

function initMobileSheet(): void {
  const openBtn = document.querySelector<HTMLButtonElement>('[data-menu-open]');
  const closeBtn = document.querySelector<HTMLButtonElement>('[data-menu-close]');
  const sheet = document.querySelector<HTMLElement>('[data-mobile-sheet]');
  if (!openBtn || !closeBtn || !sheet) {
    return;
  }

  const sheetLinks = Array.from(sheet.querySelectorAll<HTMLAnchorElement>('a'));

  const setOpen = (open: boolean): void => {
    sheet.hidden = !open;
    openBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    document.body.style.overflow = open ? 'hidden' : '';
    if (open) {
      closeBtn.focus();
    } else {
      openBtn.focus();
    }
  };

  openBtn.addEventListener('click', () => setOpen(true));
  closeBtn.addEventListener('click', () => setOpen(false));

  for (const link of sheetLinks) {
    link.addEventListener('click', () => {
      sheet.hidden = true;
      openBtn.setAttribute('aria-expanded', 'false');
      document.body.style.overflow = '';
    });
  }

  window.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.key === 'Escape' && !sheet.hidden) {
      setOpen(false);
    }
  });
}

function initShowcaseTabs(): void {
  const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-showcase-tab]'));
  const img = document.querySelector<HTMLImageElement>('[data-showcase-img]');
  if (buttons.length === 0 || !img) {
    return;
  }

  for (const btn of buttons) {
    btn.addEventListener('click', () => {
      const src = btn.getAttribute('data-src');
      const alt = btn.getAttribute('data-alt');
      if (!src) {
        return;
      }
      img.src = src;
      if (alt) {
        img.alt = alt;
      }
      for (const other of buttons) {
        const active = other === btn;
        other.classList.toggle('is-active', active);
        other.setAttribute('aria-pressed', active ? 'true' : 'false');
      }
    });
  }
}

function initFaqAccordions(): void {
  const triggers = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-faq-trigger]'));

  for (const trigger of triggers) {
    const panelId = trigger.getAttribute('aria-controls');
    if (!panelId) {
      continue;
    }
    const panel = document.getElementById(panelId);
    if (!panel) {
      continue;
    }

    trigger.addEventListener('click', () => {
      const expanded = trigger.getAttribute('aria-expanded') === 'true';
      const next = !expanded;
      trigger.setAttribute('aria-expanded', next ? 'true' : 'false');
      panel.hidden = !next;
    });
  }
}

function initRevealObserver(): void {
  const revealNodes = Array.from(document.querySelectorAll<HTMLElement>('.reveal'));
  if (revealNodes.length === 0) {
    return;
  }

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reducedMotion || !('IntersectionObserver' in window)) {
    for (const node of revealNodes) {
      node.classList.add('is-visible');
    }
    return;
  }

  const isNearOrAboveViewport = (el: HTMLElement): boolean => {
    const rect = el.getBoundingClientRect();
    return rect.top < window.innerHeight + 80;
  };

  for (const node of revealNodes) {
    if (isNearOrAboveViewport(node)) {
      node.classList.add('is-visible');
    }
  }

  const observer = new IntersectionObserver(
    (entries, obs) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) {
          continue;
        }
        const el = entry.target as HTMLElement;
        el.classList.add('is-visible');
        obs.unobserve(el);
      }
    },
    {
      threshold: 0.01,
      rootMargin: '0px 0px 80px 0px',
    },
  );

  for (const node of revealNodes) {
    if (!node.classList.contains('is-visible')) {
      observer.observe(node);
    }
  }
}

function initSmoothScroll(): void {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const lenis = new Lenis({
    duration: 1.05,
    smoothWheel: true,
    wheelMultiplier: 0.9,
    anchors: true,
  });
  const raf = (time: number): void => { lenis.raf(time); requestAnimationFrame(raf); };
  requestAnimationFrame(raf);
}

function bootstrap(): void {
  initSmoothScroll();
  const heroCanvas = document.querySelector<HTMLCanvasElement>('[data-hero-canvas]');
  if (heroCanvas) {
    initHeroStreamlines(heroCanvas);
  }

  initStickyHeader();
  initActiveNavPills();
  initMobileSheet();
  initShowcaseTabs();
  initFaqAccordions();
  initRevealObserver();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrap, { once: true });
} else {
  bootstrap();
}
