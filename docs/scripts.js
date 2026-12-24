/* ── Theme switcher ── */
const root = document.documentElement;
const btns = document.querySelectorAll('.theme-btn');
const STORAGE_KEY = 'aperio-landing-theme';

function setTheme(theme) {
root.setAttribute('data-theme', theme);
localStorage.setItem(STORAGE_KEY, theme);
btns.forEach(b => b.classList.toggle('active', b.dataset.theme === theme));
btns.forEach(b => b.setAttribute('aria-pressed', String(b.dataset.theme === theme)));
}

// Restore saved theme
const saved = localStorage.getItem(STORAGE_KEY) || 'dark';
setTheme(saved);

btns.forEach(btn => {
btn.addEventListener('click', () => setTheme(btn.dataset.theme));
});

/* ── Mobile nav ── */
const navToggle = document.getElementById('navToggle');
const navLinks = document.getElementById('navLinks');
navToggle.addEventListener('click', () => {
const open = navLinks.classList.toggle('open');
navToggle.setAttribute('aria-expanded', String(open));
});

/* ── Scroll reveal ── */
const observer = new IntersectionObserver((entries) => {
entries.forEach(el => {
    if (el.isIntersecting) { el.target.classList.add('in'); observer.unobserve(el.target); }
});
}, { threshold: 0.1 });
document.querySelectorAll('.reveal').forEach(el => observer.observe(el));

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ── Scroll progress bar ── */
const progressBar = document.getElementById('scrollProgress');
if (progressBar) {
  const updateProgress = () => {
    const max = document.documentElement.scrollHeight - window.innerHeight;
    progressBar.style.transform = `scaleX(${max > 0 ? window.scrollY / max : 0})`;
  };
  window.addEventListener('scroll', updateProgress, { passive: true });
  updateProgress();
}

/* ── Stat count-up on reveal ── */
document.querySelectorAll('.stat-num').forEach(el => {
  const target = parseInt(el.textContent.replace(/\D/g, ''), 10);
  if (!target || reducedMotion) return;
  const prefix = el.textContent.replace(/[\d,]/g, '');
  const io = new IntersectionObserver((entries) => {
    if (!entries[0].isIntersecting) return;
    io.disconnect();
    const t0 = performance.now(), dur = 1100;
    (function tick(now) {
      const p = Math.min(1, (now - t0) / dur);
      const eased = 1 - Math.pow(1 - p, 3);
      el.textContent = prefix + Math.round(target * eased);
      if (p < 1) requestAnimationFrame(tick);
    })(t0);
  }, { threshold: 0.4 });
  io.observe(el);
});

/* ── Hero spotlight follows the cursor ── */
const hero = document.getElementById('hero');
if (hero && !reducedMotion && window.matchMedia('(pointer:fine)').matches) {
  hero.addEventListener('pointermove', (e) => {
    const r = hero.getBoundingClientRect();
    hero.style.setProperty('--mx', `${e.clientX - r.left}px`);
    hero.style.setProperty('--my', `${e.clientY - r.top}px`);
    hero.classList.add('spot-on');
  }, { passive: true });
  hero.addEventListener('pointerleave', () => hero.classList.remove('spot-on'));
}

/* ── Active nav highlight ── */
const sections = document.querySelectorAll('section[id]');
const navAs = document.querySelectorAll('.nav-links a[href^="#"]');
window.addEventListener('scroll', () => {
let current = '';
sections.forEach(s => { if (window.scrollY >= s.offsetTop - 80) current = s.id; });
navAs.forEach(a => { a.style.color = a.getAttribute('href') === '#' + current ? 'var(--purple)' : ''; });
}, { passive: true });

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

document.addEventListener('click', async e => {
  const btn = e.target.closest('.copy-btn');
  if (!btn) return;
  const selector = btn.dataset.target;
  const cmds = [...btn.closest('.code-block').querySelectorAll(selector)]
    .map(el => el.textContent)
    .join('\n');
  if (!(await copyText(cmds))) return;
  btn.textContent = typeof t === 'function' ? t('copy_done') : '✓ Copied';
  setTimeout(() => {
    btn.textContent = typeof t === 'function' ? t('copy') : 'Copy';
  }, 2000);
});

/* ── Copy buttons on model-guide prompt boxes ── */
document.querySelectorAll('.mg-prompt').forEach(box => {
  const label = box.querySelector('.mg-prompt-label');

  // The text to copy = the prompt body, excluding the old label.
  const clone = box.cloneNode(true);
  const cl = clone.querySelector('.mg-prompt-label');
  if (cl) cl.remove();
  const text = clone.textContent.trim();
  if (!text) return;

  // Keep a gentle hint for prompts that need an image attached.
  const note = label && /image|photo/i.test(label.textContent) ? '📎 Attach an image first' : '';

  const bar = document.createElement('div');
  bar.className = 'mg-prompt-bar';
  const noteEl = document.createElement('span');
  noteEl.className = 'mg-prompt-note';
  noteEl.textContent = note;
  bar.appendChild(noteEl);

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'prompt-copy';
  btn.textContent = 'Copy';
  btn.addEventListener('click', async () => {
    if (!(await copyText(text))) return;
    btn.textContent = '✓ Copied';
    btn.classList.add('copied');
    setTimeout(() => { btn.textContent = 'Copy'; btn.classList.remove('copied'); }, 2000);
  });
  bar.appendChild(btn);

  if (label) label.replaceWith(bar);
  else box.prepend(bar);
});





/* ── Flip cards (team section + MCP tool chips) ── */
document.querySelectorAll('.flip-card').forEach(card => {
  const toggle = () => {
    const flipped = card.classList.toggle('is-flipped');
    card.setAttribute('aria-pressed', flipped ? 'true' : 'false');
  };
  card.addEventListener('click', toggle);
  card.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); }
  });
});

(() => {
  const modal = document.getElementById("wallpaperModal");
  if (!modal) return;
  const img = modal.querySelector("img");
  const title = document.getElementById("wallpaperModalTitle");
  const download = document.getElementById("wallpaperModalDownload");
  let wanted = "";
  document.querySelectorAll(".wallpaper-strip a").forEach((link) => {
    link.addEventListener("click", (event) => {
      event.preventDefault();
      img.src = link.querySelector("img").src;
      title.textContent = link.querySelector(".wallpaper-kind").textContent + "  ·  " + link.querySelector(".wallpaper-size").textContent;
      download.href = link.href;
      modal.classList.toggle("is-cutout", link.classList.contains("is-cutout"));
      const full = new Image();
      full.onload = () => { if (wanted === full.src) img.src = full.src; };
      full.src = link.dataset.full || link.href;
      wanted = full.src;
      modal.showModal();
    });
  });
  modal.addEventListener("click", (event) => { if (event.target === modal) modal.close(); });
  document.getElementById("wallpaperModalClose").addEventListener("click", () => modal.close());
})();

(() => {
  const items = [...document.querySelectorAll(".hero-recall [data-quote]")];
  if (!items.length) return;
  const mascot = document.querySelector(".hero-stage .hero-mascot");
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const parts = items.map((item) => {
    const quote = item.querySelector("q");
    const key = quote.dataset.i18n;
    delete quote.dataset.i18n;
    return { item, quote, by: item.querySelector("cite"), key };
  });
  let current = -1;
  let timer = 0;
  const show = (index) => {
    clearTimeout(timer);
    clearInterval(timer);
    parts.forEach(({ item, quote, by }) => {
      item.hidden = true;
      delete quote.dataset.i18n;
      quote.classList.remove("typing");
      by.classList.remove("on");
    });
    current = index;
    const { item, quote, by, key } = parts[index];
    quote.textContent = "";
    item.hidden = false;
    const finish = () => {
      quote.dataset.i18n = key;
      quote.textContent = t(key);
      quote.classList.remove("typing");
      by.classList.add("on");
    };
    if (still) return finish();
    const text = t(key);
    let i = 0;
    quote.classList.add("typing");
    timer = setInterval(() => {
      quote.textContent = text.slice(0, ++i);
      if (i >= text.length) {
        clearInterval(timer);
        timer = setTimeout(finish, 600);
      }
    }, 45);
  };
  const next = () => {
    let index = Math.floor(Math.random() * parts.length);
    if (parts.length > 1 && index === current) index = (index + 1) % parts.length;
    show(index);
  };
  timer = setTimeout(next, still ? 0 : 900);
  if (mascot) mascot.addEventListener("click", next);
})();
