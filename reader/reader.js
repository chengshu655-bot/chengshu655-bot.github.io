/* weeiw reader — a small, dependency-free EPUB reader for the static book archive */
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
  const LS_PROGRESS = 'weeiw.reader.progress.psychology8.v1';
  const MAX_SEARCH_RESULTS = 120;
  const DEFAULT_SETTINGS = { theme: 'paper', font: 'serif', fontSize: 19, lineHeight: 1.9, width: 720 };
  const THEME_COLORS = { paper: '#f4eee2', light: '#f6f7f9', sepia: '#eadbbc', dark: '#101318' };
  const THEMES = ['paper', 'light', 'sepia', 'dark'];
  const FONTS = ['serif', 'sans'];
  const LINE_HEIGHTS = [1.65, 1.9, 2.15];
  const WIDTHS = [620, 720, 840];

  const $ = (id) => document.getElementById(id);
  const root = document.documentElement;
  const topbar = $('topbar');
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
  const btnTop = $('btnTop');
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
    loaded: false,
    pct: 0,
    tocOpen: false,
    settings: loadSettings(),
    expandedKeys: new Set(),
    tocLinks: [],
    tocLinkByTarget: new Map(),
    firstLinkByCi: new Map(),
    groupsByCi: new Map(),
    contextByCi: new Map(),
    activeTocEl: null,
    spyHeadings: [],
    searchItems: [],
    searchQuery: '',
    searchTimer: 0,
    saveTimer: 0,
    toastTimer: 0,
    renderToken: 0,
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
  function prefersReducedMotion() {
    return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }
  function topInset() { return (topbar && topbar.offsetHeight) || 58; }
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
        if (Number.isFinite(saved.width)) out.width = clamp(Math.round(saved.width), 620, 840);
      }
    } catch (_) { /* private mode / bad JSON */ }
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
    state.settings = { ...state.settings, ...patch };
    saveSettings();
    applySettings();
  }

  function resetSettings() {
    state.settings = { ...DEFAULT_SETTINGS };
    saveSettings();
    applySettings();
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
    if (state.tocOpen) {
      const active = state.activeTocEl;
      if (active) window.setTimeout(() => scrollTocToActive(active), 200);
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

      state.tocLinks.push({ el: a, node });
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
    if (!link || link === state.activeTocEl) return;
    if (state.activeTocEl) {
      state.activeTocEl.classList.remove('active');
      state.activeTocEl.removeAttribute('aria-current');
    }
    state.activeTocEl = link;
    link.classList.add('active');
    link.setAttribute('aria-current', 'location');
    scrollTocToActive(link);
  }

  function goToTocNode(node) {
    const ci = Number(node.ci);
    if (ci === state.ci) {
      if (node.anchor) {
        scrollToAnchor(node.anchor, true);
        const link = state.tocLinkByTarget.get(`${ci}#${node.anchor}`);
        if (link) setActiveToc(link);
      } else {
        window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
      }
    } else {
      showChapter(ci, { anchor: node.anchor || '' });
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
    scope.querySelectorAll('img[data-img]').forEach((img) => {
      const url = getImageUrl(img.dataset.img);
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

  function renderInlineToc() {
    const host = document.getElementById('inlineToc');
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
  // Chapter rendering, scrolling and progress
  // -------------------------------------------------------------------------
  function scrollToAnchor(anchor, smooth) {
    if (!anchor) return false;
    const el = document.getElementById(anchor);
    if (!el || !content.contains(el)) return false;
    const target = el.getBoundingClientRect().top + window.scrollY - topInset() - 22;
    window.scrollTo({ top: Math.max(0, target), behavior: smooth && !prefersReducedMotion() ? 'smooth' : 'auto' });
    return true;
  }

  function chapterContext(ci) {
    return state.contextByCi.get(ci) || CHAPTERS[ci].title;
  }

  function collectSpyHeadings(ci) {
    state.spyHeadings = [];
    content.querySelectorAll('h1[id], h2[id], h3[id], h4[id]').forEach((el) => {
      const link = state.tocLinkByTarget.get(`${ci}#${el.id}`);
      if (link) state.spyHeadings.push({ el, link });
    });
  }

  function updateActiveHeading() {
    if (!state.loaded || !state.spyHeadings.length) return;
    const threshold = topInset() + 112;
    let current = null;
    for (const h of state.spyHeadings) {
      if (h.el.getBoundingClientRect().top <= threshold) current = h; else break;
    }
    if (current) setActiveToc(current.link);
    else {
      const first = state.firstLinkByCi.get(state.ci);
      if (first) setActiveToc(first);
    }
  }

  function computeProgress() {
    const base = prefixWeights[state.ci] || 0;
    const extra = chapterWeights[state.ci] || 0;
    const max = document.documentElement.scrollHeight - window.innerHeight;
    const frac = max > 2 ? clamp(window.scrollY / max, 0, 1) : 1;
    return clamp(((base + extra * frac) / totalWeight) * 100, 0, 100);
  }

  function updateProgress() {
    const pct = computeProgress();
    state.pct = pct;
    const shown = Math.round(pct);
    const bar = $('progressBar');
    if (bar) bar.style.width = pct.toFixed(2) + '%';
    const pill = $('progressPill');
    if (pill) pill.textContent = shown + '%';
    const side = $('sidebarProgress');
    if (side) side.textContent = '已读 ' + shown + '%';
  }

  function saveProgress() {
    if (!state.loaded) return;
    try {
      localStorage.setItem(LS_PROGRESS, JSON.stringify({
        ci: state.ci,
        y: Math.round(window.scrollY),
        pct: Number(state.pct.toFixed(2)),
        ts: Date.now(),
      }));
    } catch (_) { /* ignore */ }
  }

  function loadProgress() {
    try {
      const p = JSON.parse(localStorage.getItem(LS_PROGRESS) || 'null');
      if (!p || !Number.isInteger(p.ci) || p.ci < 0 || p.ci >= CHAPTERS.length) return null;
      return { ci: p.ci, y: Number.isFinite(p.y) && p.y > 0 ? p.y : 0 };
    } catch (_) { return null; }
  }

  function showChapter(ci, opts = {}) {
    ci = clamp(Number(ci) || 0, 0, CHAPTERS.length - 1);
    const ch = CHAPTERS[ci];
    state.ci = ci;
    const token = ++state.renderToken;

    if (window.CSS && CSS.highlights) CSS.highlights.delete('reader-search');

    if (ch.id === 'toc') {
      content.innerHTML = '<div id="inlineToc" class="inline-toc"></div>';
      renderInlineToc();
    } else {
      content.innerHTML = ch.html;
    }
    hydrateImages(content);

    $('chapterMini').textContent = ch.title;
    $('chapterPosition').textContent = `${ci + 1} / ${CHAPTERS.length}`;
    document.title = `${ch.title} · ${META.shortTitle}（第8版） · weeiw 书房`;
    $('chapterMini').title = ch.title;

    const prev = ci > 0 ? CHAPTERS[ci - 1] : null;
    const next = ci < CHAPTERS.length - 1 ? CHAPTERS[ci + 1] : null;
    $('btnPrev').disabled = !prev;
    $('btnNext').disabled = !next;
    $('prevTitle').textContent = prev ? prev.title : '已经是开头了';
    $('nextTitle').textContent = next ? next.title : '全书读完啦';

    collectSpyHeadings(ci);
    openGroupsForCi(ci);
    const fallback = state.firstLinkByCi.get(ci);
    if (fallback) setActiveToc(fallback);

    if (!prefersReducedMotion() && content.animate) {
      content.animate(
        [{ opacity: 0, transform: 'translateY(7px)' }, { opacity: 1, transform: 'translateY(0)' }],
        { duration: 230, easing: 'cubic-bezier(.22,.61,.36,1)' }
      );
    }

    const applyPosition = () => {
      if (token !== state.renderToken) return;
      if (opts.anchor) {
        const ok = scrollToAnchor(opts.anchor, false);
        if (!ok) window.scrollTo(0, 0);
      } else if (typeof opts.restoreY === 'number' && opts.restoreY > 0) {
        const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
        window.scrollTo(0, Math.min(opts.restoreY, max));
      } else {
        window.scrollTo(0, 0);
      }
      updateProgress();
      updateActiveHeading();
      if (opts.searchJump) {
        window.requestAnimationFrame(() => {
          if (token === state.renderToken) jumpToSearchInCurrent(opts.searchJump.idx, opts.searchJump.query);
        });
      }
    };

    // Layout is synchronous after innerHTML + image dimensions, but a rAF keeps
    // restored positions accurate after the browser finishes the paint pass.
    applyPosition();
    window.requestAnimationFrame(applyPosition);
    state.loaded = true;
    saveProgress();
    if (state.tocOpen) window.setTimeout(() => { if (state.activeTocEl) scrollTocToActive(state.activeTocEl); }, 60);
  }

  function goPrevChapter() {
    if (state.ci > 0) showChapter(state.ci - 1);
  }
  function goNextChapter() {
    if (state.ci < CHAPTERS.length - 1) showChapter(state.ci + 1);
  }

  function onScroll() {
    updateProgress();
    updateActiveHeading();
    if (btnTop) btnTop.hidden = window.scrollY < 900;
    window.clearTimeout(state.saveTimer);
    state.saveTimer = window.setTimeout(saveProgress, 280);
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
        if (item.ci === state.ci) window.requestAnimationFrame(() => jumpToSearchInCurrent(payload.idx, payload.query));
        else showChapter(payload.ci, { searchJump: payload });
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
    const el = startNode.parentElement || startNode.parentNode;
    if (el && el.getBoundingClientRect) {
      const top = el.getBoundingClientRect().top + window.scrollY - topInset() - Math.max(90, window.innerHeight * 0.26);
      window.scrollTo({ top: Math.max(0, top), behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    }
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

  function bindEvents() {
    btnToc.addEventListener('click', () => setTocOpen(!state.tocOpen));
    backdrop.addEventListener('click', () => setTocOpen(false));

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

    $('btnPrev').addEventListener('click', goPrevChapter);
    $('btnNext').addEventListener('click', goNextChapter);
    $('btnTop').addEventListener('click', () => window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' }));

    content.addEventListener('click', (e) => {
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
            if (anchor) scrollToAnchor(anchor, true); else window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
          } else {
            showChapter(target, { anchor });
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

    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', () => {
      if (!lightbox.hidden) updateLightboxZoom();
      updateProgress();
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
      if (e.key === 'ArrowLeft') { e.preventDefault(); goPrevChapter(); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); goNextChapter(); }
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
    state.userToggledToc = false;

    // First stroke of the loader, before binary fetch begins.
    $('splashBar').style.width = '4%';
    try {
      imageBuffer = await fetchImageArchive((p) => {
        const percent = Math.round(p * 100);
        $('splashBar').style.width = Math.max(4, Math.round(p * 96)) + '%';
        splashStatus.textContent = p < 0.98 ? `正在载入插图资源 ${percent}%` : '正在整理最后一页…';
      });
      $('splashBar').style.width = '100%';
      splashStatus.textContent = '准备就绪，开始阅读';
    } catch (err) {
      console.error('Image archive failed to load:', err);
      showFatalError('插图资源加载失败，请检查网络连接后刷新页面重试。');
      return;
    }

    const saved = loadProgress();
    if (saved) showChapter(saved.ci, { restoreY: saved.y });
    else showChapter(0);

    window.setTimeout(() => {
      if (splash) {
        splash.classList.add('is-hiding');
        window.setTimeout(() => { if (splash && splash.parentNode) splash.parentNode.removeChild(splash); }, 520);
      }
      if (saved && (saved.ci > 0 || saved.y > 80)) toast('已恢复上次阅读位置');
    }, 160);
  }

  init();
})();
