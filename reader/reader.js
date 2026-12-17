/* weeiw reader · 翻页版 — a small, dependency-free paged EPUB reader */
(() => {
  'use strict';

  const BOOK = window.WEEIW_BOOK;
  const splash = document.getElementById('splash');
  const splashStatus = document.getElementById('splashStatus');

  if (!BOOK) {
    if (splash) {
      splash.classList.add('is-error');
      if (splashStatus) splashStatus.textContent = '书籍数据没有加载成功，请刷新页面重试。';
    }
    return;
  }

  // -------------------------------------------------------------------------
  // Constants, shortcuts and persistent state
  // -------------------------------------------------------------------------
  const META = BOOK.meta;
  const CHAPTERS = BOOK.chapters;
  const IMG_INFO = BOOK.images;
  const IMAGE_BIN_URL = 'book-images.bin';
  const LS_SETTINGS = 'weeiw.reader.settings.v1';
  const LS_PROGRESS = 'weeiw.reader.progress.psychology8.paged.v1';
  const MAX_SEARCH_RESULTS = 120;
  const DEFAULT_SETTINGS = { theme: 'paper', font: 'serif', fontSize: 19, lineHeight: 1.9, width: 720 };
  const THEME_COLORS = { paper: '#f4eee2', light: '#f6f7f9', sepia: '#eadbbc', dark: '#101318' };
  const THEMES = ['paper', 'light', 'sepia', 'dark'];
  const FONTS = ['serif', 'sans'];
  const LINE_HEIGHTS = [1.65, 1.9, 2.15];
  const LAYOUT_KEYS = ['font', 'fontSize', 'lineHeight', 'width'];
  const WHEEL_COOLDOWN = 420;
  const WHEEL_THRESHOLD = 18;

  const $ = (id) => document.getElementById(id);
  const root = document.documentElement;
  const topbar = $('topbar');
  const stage = $('stage');
  const pageViewport = $('pageViewport');
  const content = $('content');
  const sidebar = $('sidebar');
  const tocNav = $('tocNav');
  const backdrop = $('backdrop');
  const btnToc = $('btnToc');
  const btnSearch = $('btnSearch');
  const btnSettings = $('btnSettings');
  const settingsPanel = $('settingsPanel');
  const searchOverlay = $('searchOverlay');
  const searchInput = $('searchInput');
  const searchResults = $('searchResults');
  const searchMeta = $('searchMeta');
  const lightbox = $('lightbox');
  const lightboxImg = $('lightboxImg');
  const lightboxStage = $('lightboxStage');
  const lightboxCaption = $('lightboxCaption');
  const toastEl = $('toast');
  const btnPrevPage = $('btnPrevPage');
  const btnNextPage = $('btnNextPage');
  const pageLabel = $('pageLabel');
  const chapterLabel = $('chapterLabel');
  const chapterMini = $('chapterMini');
  const progressPill = $('progressPill');
  const progressBar = $('progressBar');
  const sidebarProgress = $('sidebarProgress');
  const mediaMobile = window.matchMedia('(max-width: 1099px)');

  const idToCi = new Map(CHAPTERS.map((c, i) => [c.id, i]));
  const chapterWeights = CHAPTERS.map((c) => {
    const images = (c.html.match(/data-img=/g) || []).length;
    return Math.max(10, c.text.length + images * 220);
  });
  const totalWeight = chapterWeights.reduce((a, b) => a + b, 0);
  const prefixWeights = [];
  chapterWeights.reduce((sum, w, i) => { prefixWeights[i] = sum; return sum + w; }, 0);

  const state = {
    ci: 0,
    page: 0,
    pageCount: 1,
    loaded: false,
    pct: 0,
    tocOpen: false,
    userToggledToc: false,
    settings: loadSettings(),
    expandedKeys: new Set(),
    tocLinkByTarget: new Map(),
    firstLinkByCi: new Map(),
    groupsByCi: new Map(),
    contextByCi: new Map(),
    activeTocEl: null,
    spyHeadings: [],
    searchItems: [],
    searchQuery: '',
    searchTimer: 0,
    toastTimer: 0,
    renderToken: 0,
    layout: { w: 0, h: 0, gap: 0, step: 0 },
    relayoutRaf: 0,
    relayoutForce: false,
    resizeTimer: 0,
    wheelAccum: 0,
    wheelLastTurn: 0,
    wheelLastEvent: 0,
    touch: null,
    suppressClickUntil: 0,
  };

  let imageBuffer = null;
  const imageUrlCache = new Map();
  let lightboxZoom = 1;
  let lightboxNatural = { w: 1000, h: 1000 };

  // -------------------------------------------------------------------------
  // Small helpers
  // -------------------------------------------------------------------------
  function clamp(n, min, max) { return Math.min(max, Math.max(min, n)); }
  function norm(text) { return String(text || '').replace(/\s+/g, ' ').trim(); }
  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function escapeId(id) {
    if (window.CSS && CSS.escape) return CSS.escape(String(id));
    return String(id).replace(/[^a-zA-Z0-9_-]/g, (c) => '\\' + c);
  }
  function prefersReducedMotion() {
    return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }
  function firstRect(target) {
    if (target.getClientRects) {
      const list = target.getClientRects();
      if (list && list.length) return list[0];
    }
    return target.getBoundingClientRect ? target.getBoundingClientRect() : null;
  }
  function toast(message, ms = 2400) {
    if (!toastEl) return;
    toastEl.textContent = message;
    toastEl.classList.add('show');
    window.clearTimeout(state.toastTimer);
    state.toastTimer = window.setTimeout(() => toastEl.classList.remove('show'), ms);
  }

  // -------------------------------------------------------------------------
  // Settings
  // -------------------------------------------------------------------------
  function loadSettings() {
    const out = { ...DEFAULT_SETTINGS };
    try {
      const saved = JSON.parse(localStorage.getItem(LS_SETTINGS) || 'null');
      if (saved && typeof saved === 'object') {
        if (THEMES.includes(saved.theme)) out.theme = saved.theme;
        if (FONTS.includes(saved.font)) out.font = saved.font;
        if (Number.isFinite(saved.fontSize)) out.fontSize = clamp(Math.round(saved.fontSize), 16, 28);
        if (Number.isFinite(saved.lineHeight)) {
          const lh = LINE_HEIGHTS.find((v) => Math.abs(v - saved.lineHeight) < 0.02);
          if (lh) out.lineHeight = lh;
        }
        if (Number.isFinite(saved.width)) out.width = [620, 720, 840].includes(Math.round(saved.width)) ? Math.round(saved.width) : out.width;
      }
    } catch (_) { /* ignore */ }
    return out;
  }

  function saveSettings() {
    try { localStorage.setItem(LS_SETTINGS, JSON.stringify(state.settings)); } catch (_) { /* ignore */ }
  }

  function applySettings() {
    const s = state.settings;
    root.dataset.theme = s.theme;
    root.dataset.font = s.font;
    root.style.setProperty('--reader-font-size', s.fontSize + 'px');
    root.style.setProperty('--reader-line-height', String(s.lineHeight));
    root.style.setProperty('--reader-width', s.width + 'px');
    const meta = $('themeColorMeta');
    if (meta) meta.setAttribute('content', THEME_COLORS[s.theme] || THEME_COLORS.paper);

    document.querySelectorAll('[data-theme-opt]').forEach((b) => b.classList.toggle('active', b.dataset.themeOpt === s.theme));
    document.querySelectorAll('[data-font-opt]').forEach((b) => b.classList.toggle('active', b.dataset.fontOpt === s.font));
    document.querySelectorAll('[data-lineheight-opt]').forEach((b) => {
      b.classList.toggle('active', Math.abs(Number(b.dataset.lineheightOpt) - s.lineHeight) < 0.01);
    });
    document.querySelectorAll('[data-width-opt]').forEach((b) => b.classList.toggle('active', Number(b.dataset.widthOpt) === s.width));
    const range = $('fontRange');
    if (range) range.value = String(s.fontSize);
    const output = $('fontSizeValue');
    if (output) output.textContent = s.fontSize + ' px';
  }

  function updateSetting(patch) {
    const prev = state.settings;
    const next = { ...prev, ...patch };
    const layoutChanged = LAYOUT_KEYS.some((k) => k in patch && next[k] !== prev[k]);
    state.settings = next;
    saveSettings();
    applySettings();
    if (layoutChanged && state.loaded) scheduleRelayout(true);
  }

  function resetSettings() {
    updateSetting({ ...DEFAULT_SETTINGS });
    toast('已恢复默认阅读样式');
  }

  function openSettings() {
    closeSearch();
    settingsPanel.hidden = false;
    btnSettings.setAttribute('aria-expanded', 'true');
  }
  function closeSettings() {
    if (settingsPanel.hidden) return;
    settingsPanel.hidden = true;
    btnSettings.setAttribute('aria-expanded', 'false');
  }
  function toggleSettings() {
    if (settingsPanel.hidden) openSettings(); else closeSettings();
  }

  // -------------------------------------------------------------------------
  // Sidebar / mobile backdrop
  // -------------------------------------------------------------------------
  function setTocOpen(open, remember = true) {
    state.tocOpen = !!open;
    document.body.classList.toggle('toc-open', state.tocOpen);
    btnToc.setAttribute('aria-expanded', String(state.tocOpen));
    if (remember) state.userToggledToc = true;
    if (state.loaded) {
      window.requestAnimationFrame(() => {
        relayoutPreservingPosition();
        if (state.tocOpen && state.activeTocEl) scrollTocToActive(state.activeTocEl);
      });
    }
  }

  // -------------------------------------------------------------------------
  // Table of contents
  // -------------------------------------------------------------------------
  function buildTocList(nodes, depth, pathPrefix) {
    const ul = document.createElement('ul');
    ul.className = depth === 1 ? 'toc-list toc-root' : 'toc-list toc-children';
    nodes.forEach((node, i) => {
      const key = `${pathPrefix}-${i}`;
      const hasChildren = !!(node.children && node.children.length);
      const li = document.createElement('li');
      li.className = `toc-item toc-level-${depth}${hasChildren ? ' toc-group' : ''}`;
      li.dataset.groupKey = key;
      const row = document.createElement('div');
      row.className = 'toc-row';

      if (hasChildren) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'toc-toggle';
        btn.setAttribute('aria-label', `展开或收起「${node.title}」子目录`);
        btn.setAttribute('aria-expanded', 'false');
        btn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>';
        btn.addEventListener('click', () => {
          const open = li.classList.toggle('open');
          btn.setAttribute('aria-expanded', String(open));
          if (open) state.expandedKeys.add(key); else state.expandedKeys.delete(key);
        });
        row.append(btn);
      } else {
        const sp = document.createElement('span');
        sp.className = 'toc-spacer';
        row.append(sp);
      }

      const a = document.createElement('a');
      a.href = '#';
      a.className = 'toc-link';
      a.textContent = node.title;
      a.title = node.title;
      a.dataset.ci = String(node.ci);
      a.dataset.anchor = node.anchor || '';
      a.addEventListener('click', (e) => {
        e.preventDefault();
        goToTocNode(node);
      });
      row.append(a);
      li.append(row);

      const targetKey = `${node.ci}#${node.anchor || ''}`;
      if (!state.tocLinkByTarget.has(targetKey)) state.tocLinkByTarget.set(targetKey, a);
      if (!state.firstLinkByCi.has(node.ci)) state.firstLinkByCi.set(node.ci, a);

      if (hasChildren) li.append(buildTocList(node.children, depth + 1, key));
      ul.append(li);
    });
    return ul;
  }

  function initToc() {
    // Work out the top-level context title for every chapter and which groups must open.
    (function walk(nodes, depth, prefix, ancestors, inheritedContext) {
      nodes.forEach((node, i) => {
        const key = `${prefix}-${i}`;
        const hasChildren = !!(node.children && node.children.length);
        const context = depth === 1 ? node.title : (inheritedContext || node.title);
        if (!state.contextByCi.has(node.ci)) state.contextByCi.set(node.ci, context);
        if (!state.groupsByCi.has(node.ci)) state.groupsByCi.set(node.ci, new Set());
        const groups = state.groupsByCi.get(node.ci);
        ancestors.forEach((k) => groups.add(k));
        if (hasChildren) {
          groups.add(key);
          walk(node.children, depth + 1, key, ancestors.concat(key), context);
        }
      });
    })(BOOK.toc, 1, 'r', [], '');

    tocNav.innerHTML = '';
    tocNav.append(buildTocList(BOOK.toc, 1, 'r'));
    $('tocCount').textContent = `${META.stats.chapters} 章 · ${META.stats.sections} 个条目`;
  }

  function openGroupsForCi(ci) {
    const keys = state.groupsByCi.get(ci);
    if (!keys || !keys.size) return;
    keys.forEach((key) => {
      state.expandedKeys.add(key);
      const li = tocNav.querySelector(`[data-group-key="${key}"]`);
      if (li) {
        li.classList.add('open');
        const btn = li.querySelector(':scope > .toc-row > .toc-toggle');
        if (btn) btn.setAttribute('aria-expanded', 'true');
      }
    });
  }

  function scrollTocToActive(link) {
    if (!link || !state.tocOpen || tocNav.offsetParent === null) return;
    const navRect = tocNav.getBoundingClientRect();
    const r = link.getBoundingClientRect();
    if (r.top < navRect.top + 12 || r.bottom > navRect.bottom - 12) {
      const target = tocNav.scrollTop + (r.top - navRect.top) - navRect.height / 2 + r.height / 2;
      tocNav.scrollTo({ top: Math.max(0, target), behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    }
  }

  function setActiveToc(link) {
    if (link === state.activeTocEl) return;
    if (state.activeTocEl) {
      state.activeTocEl.classList.remove('active');
      state.activeTocEl.removeAttribute('aria-current');
    }
    state.activeTocEl = link || null;
    if (!link) return;
    link.classList.add('active');
    link.setAttribute('aria-current', 'location');
    scrollTocToActive(link);
  }

  function goToTocNode(node) {
    const ci = Number(node.ci);
    if (ci === state.ci) {
      if (node.anchor) goToPage(pageForAnchorInContent(node.anchor));
      else goToPage(0);
    } else {
      showChapter(ci, { anchor: node.anchor || '', entryDir: ci > state.ci ? 1 : -1 });
    }
    if (mediaMobile.matches) setTocOpen(false, false);
  }

  // -------------------------------------------------------------------------
  // Images: binary archive → lazy object URLs
  // -------------------------------------------------------------------------
  async function fetchImageArchive(onProgress) {
    const res = await fetch(IMAGE_BIN_URL, { cache: 'force-cache' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const total = Number(res.headers.get('content-length')) || 0;
    if (!res.body || !res.body.getReader) return res.arrayBuffer();

    const reader = res.body.getReader();
    const chunks = [];
    let received = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.length) {
        chunks.push(value);
        received += value.length;
        if (onProgress) onProgress(total ? clamp(received / total, 0, 1) : Math.min(0.95, received / 16000000));
      }
    }
    const out = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length; }
    return out.buffer;
  }

  function getImageUrl(id) {
    if (imageUrlCache.has(id)) return imageUrlCache.get(id);
    const info = IMG_INFO[id];
    if (!info || !imageBuffer) return '';
    const [offset, length] = info;
    const blob = new Blob([new Uint8Array(imageBuffer, offset, length)], { type: 'image/webp' });
    const url = URL.createObjectURL(blob);
    imageUrlCache.set(id, url);
    return url;
  }

  function hydrateImages(scope) {
    const layout = state.layout;
    scope.querySelectorAll('img[data-img]').forEach((img) => {
      const id = img.dataset.img;
      const info = IMG_INFO[id];
      if (info) {
        const nw = info[2];
        const nh = info[3];
        if (img.closest('.qrcode')) {
          // The QR tile has a fixed CSS width; lock its ratio so it never reflows.
          img.style.aspectRatio = `${nw} / ${nh}`;
        } else {
          // Reserve the exact final box synchronously. Blob images decode later,
          // and pagination must not change after a page has already been laid out.
          const isCover = !!img.closest('.cover-figure');
          const maxW = layout.w;
          const maxH = isCover ? Math.max(80, layout.h - 18) : Math.max(80, layout.h - 126);
          const scale = Math.min(1, maxW / nw, maxH / nh);
          img.style.width = Math.max(1, Math.round(nw * scale)) + 'px';
          img.style.height = Math.max(1, Math.round(nh * scale)) + 'px';
          img.style.maxWidth = 'none';
          img.style.maxHeight = 'none';
        }
      }
      const url = getImageUrl(id);
      // All figures of the current document are already in memory as WebP slices.
      // Decode them eagerly so turning onto a figure page never flashes a placeholder.
      img.loading = 'eager';
      if (url) img.src = url;
      img.addEventListener('error', () => { img.classList.add('image-error'); }, { once: true });
    });
  }

  // -------------------------------------------------------------------------
  // Generated in-book contents page
  // -------------------------------------------------------------------------
  function appendInlineToc(parent, nodes, depth) {
    nodes.forEach((node) => {
      const a = document.createElement('a');
      a.href = '#';
      a.className = `inline-toc-link d${Math.min(depth, 3)}`;
      a.textContent = node.title;
      a.dataset.ci = String(node.ci);
      a.dataset.anchor = node.anchor || '';
      const hasChildren = !!(node.children && node.children.length);

      if (depth === 1) {
        const group = document.createElement('div');
        group.className = 'inline-toc-group';
        group.append(a);
        if (hasChildren) {
          const sub = document.createElement('div');
          sub.className = 'inline-toc-sub';
          appendInlineToc(sub, node.children, 2);
          group.append(sub);
        }
        parent.append(group);
      } else if (depth === 2) {
        parent.append(a);
        if (hasChildren) {
          const subs = document.createElement('div');
          subs.className = 'inline-toc-subs';
          appendInlineToc(subs, node.children, 3);
          parent.append(subs);
        }
      } else {
        parent.append(a);
        if (hasChildren) appendInlineToc(parent, node.children, depth + 1);
      }
    });
  }

  function renderInlineToc(host) {
    if (!host) return;
    host.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'inline-toc-head';
    const overline = document.createElement('span');
    overline.className = 'toc-overline';
    overline.textContent = 'CONTENTS';
    const title = document.createElement('h2');
    title.className = 'inline-toc-title';
    title.textContent = '目录';
    head.append(overline, title);
    const list = document.createElement('div');
    list.className = 'inline-toc-list';
    appendInlineToc(list, BOOK.toc, 1);
    host.append(head, list);
  }

  // -------------------------------------------------------------------------
  // Layout: real CSS columns, one column per page
  // -------------------------------------------------------------------------
  function computeLayoutFromDom() {
    const rect = pageViewport.getBoundingClientRect();
    const w = Math.max(180, Math.floor(rect.width));
    const h = Math.max(120, Math.floor(rect.height));
    const gap = Math.round(clamp(w * 0.075, 24, 56));
    return { w, h, gap, step: w + gap };
  }

  function applyLayoutVars(layout) {
    state.layout = layout;
    root.style.setProperty('--page-flow-w', layout.w + 'px');
    root.style.setProperty('--page-flow-h', layout.h + 'px');
    root.style.setProperty('--page-gap', layout.gap + 'px');
  }

  function countPages(el) {
    const layout = state.layout;
    const sw = el.scrollWidth;
    // A multi-column box with N columns reports either N*W+(N-1)*G or N*(W+G)
    // depending on browser; rounding handles both because G is much smaller than W+G.
    return Math.max(1, Math.round((sw + layout.gap) / layout.step));
  }

  function pageForRect(rect) {
    if (!rect) return 0;
    const baseLeft = content.getBoundingClientRect().left;
    const offset = rect.left - baseLeft;
    return clamp(Math.floor((offset + 2) / state.layout.step), 0, Math.max(0, state.pageCount - 1));
  }

  function pageForAnchorInContent(anchor) {
    if (!anchor) return 0;
    let el = null;
    try { el = content.querySelector('#' + escapeId(anchor)); } catch (_) { el = null; }
    if (!el) return 0;
    return pageForRect(firstRect(el));
  }

  function markKeepBlocks() {
    const limit = state.layout.h * 0.7;
    content.querySelectorAll('.kindle-cn-frame-shadow, .kindle-cn-blockquote').forEach((el) => {
      el.classList.remove('keep-block');
      if (el.scrollHeight && el.scrollHeight < limit) el.classList.add('keep-block');
    });
  }

  // -------------------------------------------------------------------------
  // Pager controls, progress and persistence
  // -------------------------------------------------------------------------
  function pagerChapterLabel(ci) {
    const title = CHAPTERS[ci].title || '';
    const context = state.contextByCi.get(ci) || '';
    if (context && context !== title) return `${context} · ${title}`;
    return title || context || 'weeiw 书房';
  }

  function updateChapterChrome(ci) {
    const ch = CHAPTERS[ci];
    chapterMini.textContent = ch.title;
    chapterMini.title = ch.title;
    chapterLabel.textContent = pagerChapterLabel(ci);
    chapterLabel.title = pagerChapterLabel(ci);
    document.title = `${ch.title} · ${META.shortTitle}（第8版） · weeiw 书房`;
  }

  function updatePagerControls() {
    pageLabel.textContent = `第 ${state.page + 1} / ${state.pageCount} 页`;
    btnPrevPage.disabled = state.ci === 0 && state.page === 0;
    btnNextPage.disabled = state.ci === CHAPTERS.length - 1 && state.page === state.pageCount - 1;
  }

  function computeProgress() {
    const base = prefixWeights[state.ci] || 0;
    const extra = chapterWeights[state.ci] || 0;
    const frac = state.pageCount > 0 ? (state.page + 1) / state.pageCount : 1;
    return clamp(((base + extra * frac) / totalWeight) * 100, 0, 100);
  }

  function updateProgress() {
    const pct = computeProgress();
    state.pct = pct;
    const shown = Math.round(pct);
    if (progressBar) progressBar.style.width = pct.toFixed(2) + '%';
    if (progressPill) progressPill.textContent = shown + '%';
    if (sidebarProgress) sidebarProgress.textContent = '已读 ' + shown + '%';
  }

  function saveProgress() {
    if (!state.loaded) return;
    try {
      const ratio = state.pageCount > 0 ? state.page / state.pageCount : 0;
      localStorage.setItem(LS_PROGRESS, JSON.stringify({
        ci: state.ci,
        page: state.page,
        pageCount: state.pageCount,
        ratio,
        pct: Number(state.pct.toFixed(2)),
        ts: Date.now(),
      }));
    } catch (_) { /* ignore */ }
  }

  function loadProgress() {
    try {
      const p = JSON.parse(localStorage.getItem(LS_PROGRESS) || 'null');
      if (!p || !Number.isInteger(p.ci) || p.ci < 0 || p.ci >= CHAPTERS.length) return null;
      return {
        ci: p.ci,
        page: Number.isInteger(p.page) && p.page >= 0 ? p.page : 0,
        pageCount: Number.isInteger(p.pageCount) && p.pageCount > 0 ? p.pageCount : 0,
        ratio: Number.isFinite(p.ratio) ? clamp(p.ratio, 0, 0.9999) : null,
      };
    } catch (_) { return null; }
  }

  function pageFromSaved(saved, newCount) {
    if (!saved) return 0;
    if (saved.pageCount === newCount && Number.isInteger(saved.page)) return clamp(saved.page, 0, newCount - 1);
    if (saved.ratio !== null && saved.ratio !== undefined) return clamp(Math.floor(saved.ratio * newCount), 0, newCount - 1);
    return clamp(saved.page || 0, 0, newCount - 1);
  }

  // -------------------------------------------------------------------------
  // Chapter rendering and page turning
  // -------------------------------------------------------------------------
  function collectSpyHeadings(ci) {
    state.spyHeadings = [];
    content.querySelectorAll('h1[id], h2[id], h3[id], h4[id]').forEach((el) => {
      const link = state.tocLinkByTarget.get(`${ci}#${el.id}`);
      if (link) state.spyHeadings.push({ el, link });
    });
  }

  function updateTocForCurrentPage() {
    if (!state.spyHeadings.length) {
      const first = state.firstLinkByCi.get(state.ci);
      if (first) setActiveToc(first);
      return;
    }
    const baseLeft = content.getBoundingClientRect().left;
    const step = state.layout.step;
    let current = null;
    for (const h of state.spyHeadings) {
      const rect = firstRect(h.el);
      if (!rect) continue;
      const pg = clamp(Math.floor((rect.left - baseLeft + 2) / step), 0, state.pageCount - 1);
      if (pg <= state.page) current = h; else break;
    }
    const link = current ? current.link : (state.firstLinkByCi.get(state.ci) || null);
    if (link) setActiveToc(link);
  }

  function updateAfterPageChange() {
    updatePagerControls();
    updateTocForCurrentPage();
    updateProgress();
    saveProgress();
  }

  function goToPage(page, opts = {}) {
    const target = clamp(page, 0, Math.max(0, state.pageCount - 1));
    const instant = opts.animate === false || prefersReducedMotion();
    if (instant) content.classList.add('instant');
    state.page = target;
    content.style.transform = `translate3d(${-target * state.layout.step}px, 0, 0)`;
    if (instant) {
      void content.offsetWidth;
      content.classList.remove('instant');
    }
    if (opts.update !== false) updateAfterPageChange();
    return target;
  }

  function showChapter(ci, opts = {}) {
    ci = clamp(Number(ci) || 0, 0, CHAPTERS.length - 1);
    const ch = CHAPTERS[ci];
    const token = ++state.renderToken;
    state.ci = ci;

    if (window.CSS && CSS.highlights) CSS.highlights.delete('reader-search');

    content.classList.add('instant');
    content.style.transform = 'translate3d(0, 0, 0)';

    if (ch.id === 'toc') {
      content.innerHTML = '<div id="inlineToc" class="inline-toc"></div>';
      renderInlineToc(content.firstElementChild);
    } else {
      content.innerHTML = ch.html;
    }
    hydrateImages(content);
    markKeepBlocks();

    const count = countPages(content);
    state.pageCount = count;

    let target = 0;
    if (opts.anchor) target = pageForAnchorInContent(opts.anchor);
    else if (opts.page === 'last') target = count - 1;
    else if (typeof opts.page === 'number') target = clamp(opts.page, 0, count - 1);
    else if (typeof opts.ratio === 'number') target = clamp(Math.floor(opts.ratio * count), 0, count - 1);
    else if (opts.restore) target = pageFromSaved(opts.restore, count);

    state.page = clamp(target, 0, count - 1);
    content.style.transform = `translate3d(${-state.page * state.layout.step}px, 0, 0)`;
    void content.offsetWidth;
    content.classList.remove('instant');
    state.loaded = true;

    updateChapterChrome(ci);
    collectSpyHeadings(ci);
    openGroupsForCi(ci);
    updateTocForCurrentPage();
    updatePagerControls();
    updateProgress();
    saveProgress();

    if (opts.entryDir && !prefersReducedMotion() && pageViewport.animate) {
      pageViewport.animate(
        [
          { opacity: 0.35, transform: `translate3d(${opts.entryDir * 26}px, 0, 0)` },
          { opacity: 1, transform: 'translate3d(0, 0, 0)' },
        ],
        { duration: 230, easing: 'cubic-bezier(.22,.61,.36,1)' }
      );
    }

    if (opts.searchJump) {
      const jump = opts.searchJump;
      window.requestAnimationFrame(() => {
        if (token === state.renderToken) jumpToSearchInCurrent(jump.idx, jump.query);
      });
    }
  }

  function turnPage(dir) {
    if (!state.loaded) return;
    if (dir > 0) {
      if (state.page < state.pageCount - 1) {
        goToPage(state.page + 1);
      } else if (state.ci < CHAPTERS.length - 1) {
        // One more page turn automatically crosses the chapter/document boundary.
        showChapter(state.ci + 1, { page: 0, entryDir: 1 });
      }
    } else if (dir < 0) {
      if (state.page > 0) {
        goToPage(state.page - 1);
      } else if (state.ci > 0) {
        showChapter(state.ci - 1, { page: 'last', entryDir: -1 });
      }
    }
  }

  function scheduleRelayout(force = false) {
    if (force) state.relayoutForce = true;
    if (state.relayoutRaf) return;
    state.relayoutRaf = window.requestAnimationFrame(() => {
      state.relayoutRaf = 0;
      const forceNow = state.relayoutForce;
      state.relayoutForce = false;
      relayoutPreservingPosition(forceNow);
    });
  }

  function relayoutPreservingPosition(force = false) {
    if (!state.loaded) return;
    const old = state.layout;
    const layout = computeLayoutFromDom();
    const sameGeometry = layout.w === old.w && layout.h === old.h && layout.gap === old.gap;
    if (sameGeometry && !force) return;
    const ratio = state.pageCount > 0 ? state.page / state.pageCount : 0;
    applyLayoutVars(layout);
    showChapter(state.ci, { ratio });
  }

  // -------------------------------------------------------------------------
  // Search
  // -------------------------------------------------------------------------
  function openSearch() {
    closeSettings();
    searchOverlay.hidden = false;
    syncModalClass();
    window.setTimeout(() => {
      searchInput.focus();
      searchInput.select();
      if (searchInput.value.trim()) runSearch(searchInput.value);
    }, 30);
  }

  function closeSearch() {
    if (searchOverlay.hidden) return;
    searchOverlay.hidden = true;
    syncModalClass();
    if (btnSearch) btnSearch.focus({ preventScroll: true });
  }

  function syncModalClass() {
    const open = !searchOverlay.hidden || !lightbox.hidden;
    root.classList.toggle('modal-open', open);
  }

  function runSearch(raw) {
    window.clearTimeout(state.searchTimer);
    const query = norm(raw);
    state.searchQuery = query;
    searchResults.innerHTML = '';
    state.searchItems = [];
    if (!query) {
      searchMeta.textContent = '输入关键词，在全书正文中检索';
      return;
    }
    const qLower = query.toLowerCase();
    let truncated = false;
    for (let ci = 0; ci < CHAPTERS.length && !truncated; ci++) {
      const text = CHAPTERS[ci].text;
      if (!text) continue;
      const lower = text.toLowerCase();
      let from = 0;
      while (true) {
        const idx = lower.indexOf(qLower, from);
        if (idx < 0) break;
        if (state.searchItems.length >= MAX_SEARCH_RESULTS) { truncated = true; break; }
        const start = Math.max(0, idx - 28);
        const end = Math.min(text.length, idx + query.length + 46);
        state.searchItems.push({
          ci,
          idx,
          before: (start > 0 ? '…' : '') + text.slice(start, idx),
          match: text.slice(idx, idx + query.length),
          after: text.slice(idx + query.length, end) + (end < text.length ? '…' : ''),
        });
        from = idx + Math.max(1, query.length);
      }
    }

    if (!state.searchItems.length) {
      searchMeta.textContent = '没有找到相关内容，换个关键词试试';
      const empty = document.createElement('div');
      empty.className = 'search-empty';
      empty.textContent = '书中没有出现这个词。可以试试更短的关键词，或检查输入是否有误。';
      searchResults.append(empty);
      return;
    }

    searchMeta.textContent = truncated
      ? `匹配超过 ${MAX_SEARCH_RESULTS} 处，显示前 ${MAX_SEARCH_RESULTS} 条`
      : `找到 ${state.searchItems.length} 处匹配`;
    const frag = document.createDocumentFragment();
    state.searchItems.forEach((item, index) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'search-result';
      btn.dataset.index = String(index);
      btn.innerHTML = `<span class="sr-chapter">${escapeHtml(CHAPTERS[item.ci].title)}</span>` +
        `<span class="sr-snippet">${escapeHtml(item.before)}<mark>${escapeHtml(item.match)}</mark>${escapeHtml(item.after)}</span>`;
      btn.addEventListener('click', () => {
        const payload = { ci: item.ci, idx: item.idx, query };
        closeSearch();
        if (item.ci === state.ci) jumpToSearchInCurrent(payload.idx, payload.query);
        else showChapter(payload.ci, { searchJump: payload, entryDir: item.ci > state.ci ? 1 : -1 });
      });
      frag.append(btn);
    });
    searchResults.append(frag);
    searchResults.scrollTop = 0;
  }

  function buildNormalizedMap(rootNode) {
    let text = '';
    const map = [];
    let lastWasSpace = false;
    const walker = document.createTreeWalker(rootNode, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = node.parentElement;
        if (parent && parent.closest('script, style, noscript')) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    let node;
    while ((node = walker.nextNode())) {
      const value = node.nodeValue;
      for (let i = 0; i < value.length; i++) {
        let ch = value[i];
        if (/\s/.test(ch)) {
          if (!text.length || lastWasSpace) continue;
          ch = ' ';
          lastWasSpace = true;
        } else {
          lastWasSpace = false;
        }
        text += ch;
        map.push([node, i]);
      }
    }
    while (text.endsWith(' ')) { text = text.slice(0, -1); map.pop(); }
    return { text, map };
  }

  function jumpToSearchInCurrent(idx, query) {
    const { text, map } = buildNormalizedMap(content);
    if (!map.length) return;
    const lower = text.toLowerCase();
    const qLower = query.toLowerCase();
    let target = idx;
    if (lower.substr(target, qLower.length) !== qLower) {
      const back = lower.lastIndexOf(qLower, Math.min(target, lower.length - 1));
      const forward = lower.indexOf(qLower, Math.max(0, target - 12));
      target = back >= 0 ? back : forward;
    }
    if (target < 0 || !map[target]) return;
    const endPos = Math.min(map.length - 1, target + query.length - 1);
    if (endPos < target) return;
    const [startNode, startOffset] = map[target];
    const [endNode, endOffset] = map[endPos];
    const range = document.createRange();
    try {
      range.setStart(startNode, startOffset);
      range.setEnd(endNode, endOffset + 1);
    } catch (_) { return; }

    if (window.CSS && CSS.highlights && typeof Highlight !== 'undefined') {
      CSS.highlights.set('reader-search', new Highlight(range));
    } else {
      const el = startNode.parentElement;
      if (el) {
        el.classList.add('search-target-flash');
        window.setTimeout(() => el.classList.remove('search-target-flash'), 1900);
      }
    }

    const rect = firstRect(range);
    const targetPage = pageForRect(rect);
    if (targetPage !== state.page) goToPage(targetPage, { animate: false });
    else updateAfterPageChange();
  }

  // -------------------------------------------------------------------------
  // Lightbox for figures (with zoom)
  // -------------------------------------------------------------------------
  function openLightbox(imgEl) {
    const id = imgEl.dataset.img;
    const info = IMG_INFO[id];
    const url = getImageUrl(id) || imgEl.currentSrc || imgEl.src;
    if (!url) return;
    closeSettings();
    lightboxNatural = info ? { w: info[2], h: info[3] } : { w: imgEl.naturalWidth || 1000, h: imgEl.naturalHeight || 1000 };
    lightboxImg.src = url;
    lightboxImg.alt = imgEl.alt && imgEl.alt !== '插图' ? imgEl.alt : '';
    lightboxCaption.textContent = imgEl.alt && imgEl.alt !== '插图' ? imgEl.alt : '';
    lightboxZoom = 1;
    lightbox.hidden = false;
    syncModalClass();
    lightboxStage.scrollTop = 0;
    lightboxStage.scrollLeft = 0;
    updateLightboxZoom();
  }

  function closeLightbox() {
    if (lightbox.hidden) return;
    lightbox.hidden = true;
    lightboxImg.removeAttribute('src');
    syncModalClass();
    pageViewport.focus({ preventScroll: true });
  }

  function updateLightboxZoom() {
    if (!lightboxNatural.w || !lightboxNatural.h) return;
    const stageW = Math.max(120, lightboxStage.clientWidth - 28);
    const stageH = Math.max(140, lightboxStage.clientHeight - 20);
    const fit = Math.min(1, stageW / lightboxNatural.w, stageH / lightboxNatural.h);
    const width = Math.max(80, Math.round(lightboxNatural.w * fit * lightboxZoom));
    lightboxImg.style.width = width + 'px';
    lightboxImg.style.maxWidth = 'none';
    lightboxImg.style.maxHeight = 'none';
    $('zoomLabel').textContent = Math.round(lightboxZoom * 100) + '%';
  }

  function setLightboxZoom(next) {
    lightboxZoom = clamp(next, 0.75, 4);
    updateLightboxZoom();
  }

  // -------------------------------------------------------------------------
  // Event wiring
  // -------------------------------------------------------------------------
  function isTypingTarget(target) {
    if (!target) return false;
    const tag = target.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
  }

  function onStageWheel(e) {
    if (!state.loaded || e.ctrlKey) return;
    if (!searchOverlay.hidden || !lightbox.hidden || !settingsPanel.hidden) return;
    e.preventDefault();
    const now = performance.now();
    let delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    if (e.deltaMode === 1) delta *= 32;
    else if (e.deltaMode === 2) delta *= window.innerHeight;
    if (!delta) return;
    if (now - state.wheelLastEvent > 220) state.wheelAccum = 0;
    state.wheelLastEvent = now;
    if (now - state.wheelLastTurn < WHEEL_COOLDOWN) return;
    if (state.wheelAccum !== 0 && Math.sign(state.wheelAccum) !== Math.sign(delta)) state.wheelAccum = 0;
    state.wheelAccum += delta;
    if (Math.abs(state.wheelAccum) >= WHEEL_THRESHOLD) {
      const dir = state.wheelAccum > 0 ? 1 : -1;
      state.wheelAccum = 0;
      state.wheelLastTurn = now;
      turnPage(dir);
    }
  }

  function onViewportTouchStart(e) {
    if (e.touches.length !== 1 || !state.loaded) { state.touch = null; return; }
    const t = e.touches[0];
    state.touch = { x: t.clientX, y: t.clientY, t: Date.now() };
  }

  function onViewportTouchEnd(e) {
    const start = state.touch;
    state.touch = null;
    if (!start || !e.changedTouches || !e.changedTouches.length) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    if (Math.abs(dx) > 44 && Math.abs(dx) > Math.abs(dy) * 1.35) {
      state.suppressClickUntil = performance.now() + 400;
      turnPage(dx < 0 ? 1 : -1);
    }
  }

  function bindEvents() {
    btnToc.addEventListener('click', () => setTocOpen(!state.tocOpen));
    backdrop.addEventListener('click', () => setTocOpen(false, false));

    btnPrevPage.addEventListener('click', () => turnPage(-1));
    btnNextPage.addEventListener('click', () => turnPage(1));

    btnSearch.addEventListener('click', openSearch);
    $('btnCloseSearch').addEventListener('click', closeSearch);
    searchOverlay.addEventListener('click', (e) => { if (e.target === searchOverlay) closeSearch(); });
    searchInput.addEventListener('input', () => {
      window.clearTimeout(state.searchTimer);
      state.searchTimer = window.setTimeout(() => runSearch(searchInput.value), 140);
    });
    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        window.clearTimeout(state.searchTimer);
        runSearch(searchInput.value);
        const first = searchResults.querySelector('.search-result');
        if (first) first.click();
      }
    });
    searchResults.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      const buttons = Array.from(searchResults.querySelectorAll('.search-result'));
      const current = buttons.indexOf(document.activeElement);
      if (current < 0) return;
      e.preventDefault();
      const next = clamp(current + (e.key === 'ArrowDown' ? 1 : -1), 0, buttons.length - 1);
      buttons[next].focus();
    });

    btnSettings.addEventListener('click', toggleSettings);
    $('btnResetSettings').addEventListener('click', resetSettings);
    document.addEventListener('click', (e) => {
      if (!settingsPanel.hidden && !settingsPanel.contains(e.target) && !btnSettings.contains(e.target)) closeSettings();
    });
    settingsPanel.addEventListener('click', (e) => {
      const themeBtn = e.target.closest('[data-theme-opt]');
      const fontBtn = e.target.closest('[data-font-opt]');
      const lhBtn = e.target.closest('[data-lineheight-opt]');
      const wBtn = e.target.closest('[data-width-opt]');
      if (themeBtn) updateSetting({ theme: themeBtn.dataset.themeOpt });
      else if (fontBtn) updateSetting({ font: fontBtn.dataset.fontOpt });
      else if (lhBtn) updateSetting({ lineHeight: Number(lhBtn.dataset.lineheightOpt) });
      else if (wBtn) updateSetting({ width: Number(wBtn.dataset.widthOpt) });
    });
    $('fontRange').addEventListener('input', (e) => updateSetting({ fontSize: clamp(Number(e.target.value) || 19, 16, 28) }));
    $('fontMinus').addEventListener('click', () => updateSetting({ fontSize: clamp(state.settings.fontSize - 1, 16, 28) }));
    $('fontPlus').addEventListener('click', () => updateSetting({ fontSize: clamp(state.settings.fontSize + 1, 16, 28) }));

    content.addEventListener('click', (e) => {
      if (performance.now() < state.suppressClickUntil) {
        e.preventDefault();
        return;
      }
      const link = e.target.closest ? e.target.closest('a') : null;
      if (link) {
        if (link.classList.contains('inline-toc-link')) {
          e.preventDefault();
          goToTocNode({ ci: Number(link.dataset.ci), anchor: link.dataset.anchor || '' });
          return;
        }
        if (link.dataset.internal === '1') {
          e.preventDefault();
          const id = (link.dataset.target || '').replace(/\.xhtml$/, '');
          const target = idToCi.get(id);
          if (target === undefined) return;
          const anchor = link.dataset.anchor || '';
          if (target === state.ci) {
            if (anchor) goToPage(pageForAnchorInContent(anchor));
            else goToPage(0);
          } else {
            showChapter(target, { anchor, entryDir: target > state.ci ? 1 : -1 });
          }
          return;
        }
        return;
      }
      const img = e.target.closest ? e.target.closest('#content img[data-img]') : null;
      if (img) { e.preventDefault(); openLightbox(img); }
    });

    $('btnCloseLightbox').addEventListener('click', closeLightbox);
    lightbox.addEventListener('click', (e) => { if (e.target === lightbox) closeLightbox(); });
    $('btnZoomIn').addEventListener('click', () => setLightboxZoom(lightboxZoom * 1.3));
    $('btnZoomOut').addEventListener('click', () => setLightboxZoom(lightboxZoom / 1.3));
    $('btnZoomReset').addEventListener('click', () => setLightboxZoom(1));
    lightboxImg.addEventListener('dblclick', () => setLightboxZoom(lightboxZoom > 1.05 ? 1 : 2));

    stage.addEventListener('wheel', onStageWheel, { passive: false });
    pageViewport.addEventListener('touchstart', onViewportTouchStart, { passive: true });
    pageViewport.addEventListener('touchend', onViewportTouchEnd, { passive: true });
    pageViewport.addEventListener('touchcancel', () => { state.touch = null; }, { passive: true });

    window.addEventListener('resize', () => {
      if (!lightbox.hidden) updateLightboxZoom();
      window.clearTimeout(state.resizeTimer);
      state.resizeTimer = window.setTimeout(() => {
        if (state.loaded) relayoutPreservingPosition();
      }, 120);
    });
    window.addEventListener('orientationchange', () => {
      window.clearTimeout(state.resizeTimer);
      state.resizeTimer = window.setTimeout(() => { if (state.loaded) relayoutPreservingPosition(); }, 180);
    });
    window.addEventListener('pagehide', saveProgress);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveProgress(); });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (!settingsPanel.hidden) { closeSettings(); return; }
        if (!lightbox.hidden) { closeLightbox(); return; }
        if (!searchOverlay.hidden) { closeSearch(); return; }
        if (state.tocOpen && mediaMobile.matches) { setTocOpen(false, false); return; }
      }
      if (!lightbox.hidden) {
        if (e.key === '+' || e.key === '=') { e.preventDefault(); setLightboxZoom(lightboxZoom * 1.25); }
        else if (e.key === '-') { e.preventDefault(); setLightboxZoom(lightboxZoom / 1.25); }
        return;
      }
      if (!searchOverlay.hidden) return;
      if (isTypingTarget(e.target)) return;
      if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        openSearch();
        return;
      }
      if (!settingsPanel.hidden) return;
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const interactive = e.target && e.target.closest && e.target.closest('button, a, input, textarea, select, [contenteditable]');
      if (interactive && (e.key === ' ' || e.key === 'Enter')) return;
      switch (e.key) {
        case 'ArrowRight':
        case 'ArrowDown':
        case 'PageDown':
          e.preventDefault();
          turnPage(1);
          break;
        case ' ':
          e.preventDefault();
          turnPage(e.shiftKey ? -1 : 1);
          break;
        case 'ArrowLeft':
        case 'ArrowUp':
        case 'PageUp':
          e.preventDefault();
          turnPage(-1);
          break;
        case 'Home':
          e.preventDefault();
          goToPage(0);
          break;
        case 'End':
          e.preventDefault();
          goToPage(state.pageCount - 1);
          break;
        default:
          break;
      }
    });
  }

  // -------------------------------------------------------------------------
  // Boot
  // -------------------------------------------------------------------------
  function showFatalError(message) {
    if (!splash) return;
    splash.classList.add('is-error');
    if (splashStatus) splashStatus.textContent = message;
    const author = splash.querySelector('.splash-author');
    if (author) author.textContent = '加载遇到问题';
  }

  async function init() {
    initToc();
    applySettings();
    bindEvents();
    setTocOpen(!mediaMobile.matches, false);

    $('splashBar').style.width = '4%';
    try {
      imageBuffer = await fetchImageArchive((p) => {
        const percent = Math.round(p * 100);
        $('splashBar').style.width = Math.max(4, Math.round(p * 96)) + '%';
        splashStatus.textContent = p < 0.98 ? `正在载入插图资源 ${percent}%` : '正在排版书页…';
      });
      $('splashBar').style.width = '100%';
      splashStatus.textContent = '准备就绪，开始阅读';
    } catch (err) {
      console.error('Image archive failed to load:', err);
      showFatalError('插图资源加载失败，请检查网络连接后刷新页面重试。');
      return;
    }

    const layout = computeLayoutFromDom();
    applyLayoutVars(layout);

    const saved = loadProgress();
    if (saved) showChapter(saved.ci, { restore: saved });
    else showChapter(0, { page: 0 });

    window.setTimeout(() => {
      if (splash) {
        splash.classList.add('is-hiding');
        window.setTimeout(() => { if (splash && splash.parentNode) splash.parentNode.removeChild(splash); }, 520);
      }
      if (saved && (saved.ci > 0 || saved.page > 0)) toast('已恢复上次阅读位置');
    }, 160);
  }

  init().catch((err) => {
    console.error('Reader failed to initialise:', err);
    showFatalError('阅读器初始化失败，请刷新页面重试。');
  });
})();
