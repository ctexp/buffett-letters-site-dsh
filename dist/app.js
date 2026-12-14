/* Buffett Letters Library — static front end.
 *
 * Pages:
 *   index.html   year index, decade filter, status filter, jump-to-year, search
 *   reader.html  bilingual pane reader with paragraph-paired sync scrolling
 *
 * Data (all local, no runtime backend):
 *   data/letters.json   index metadata
 *   data/search.json    paragraph-level search rows (~8.6k rows, ~6.5 MB)
 *   content/<Y>/letter.json  aligned segments for the reader
 */
(function () {
  'use strict';

  var BASE = './';
  var DECADES = ['1960s', '1970s', '1980s', '1990s', '2000s', '2010s', '2020s'];
  var MARKED_OPTS = { gfm: true, breaks: false, headerIds: false, mangle: false };

  var state = { letters: [], byYear: {}, decade: 'all', status: 'all', query: '' };

  /* Programmatic scrolls (heading jumps, deep links) move both panes at once.
   * Without this guard each pane's scroll event would re-align the other and
   * the two would fight, landing somewhere neither was asked to go. */
  var syncSuppress = 0;

  function withoutSync(fn) {
    syncSuppress += 1;
    try {
      fn();
    } finally {
      requestAnimationFrame(function () {
        requestAnimationFrame(function () { syncSuppress = Math.max(0, syncSuppress - 1); });
      });
    }
  }

  /* ------------------------------------------------------------- utilities */

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function fmtInt(n) {
    return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  function decadeOf(year) { return Math.floor(year / 10) * 10 + 's'; }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function renderMarkdown(md) {
    if (window.marked && typeof window.marked.parse === 'function') {
      try { return window.marked.parse(md, MARKED_OPTS); } catch (e) { /* fall through */ }
    }
    return '<pre>' + escapeHtml(md) + '</pre>';
  }

  /* A tiny LRU-ish cache so switching back to a letter is instant. */
  var letterCache = {};
  function loadLetter(year) {
    if (letterCache[year]) return Promise.resolve(letterCache[year]);
    return fetch(BASE + 'content/' + year + '/letter.json', { cache: 'default' })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(function (data) {
        letterCache[year] = data;
        return data;
      });
  }

  /* ------------------------------------------------------------ index page */

  function initIndex() {
    fetch(BASE + 'data/letters.json', { cache: 'default' })
      .then(function (r) { return r.json(); })
      .then(function (data) {
        state.letters = data.letters || [];
        state.letters.forEach(function (l) { state.byYear[l.year] = l; });
        buildStats();
        buildDecades();
        buildJump();
        renderIndex();
        bindControls();
        preloadSearchIndex();
      })
      .catch(function (err) {
        $('#index').innerHTML = '<p class="empty-state">无法加载索引数据：' + escapeHtml(err.message) + '</p>';
      });
  }

  function buildStats() {
    var box = $('#stats');
    if (!box) return;
    var total = state.letters.length;
    var withZh = state.letters.filter(function (l) { return l.hasChinese; }).length;
    var withEn = state.letters.filter(function (l) { return l.hasEnglish; }).length;
    var complete = state.letters.filter(function (l) { return l.hasEnglish && l.hasChinese; }).length;
    var years = state.letters.map(function (l) { return l.year; });
    var span = years.length ? Math.min.apply(null, years) + '–' + Math.max.apply(null, years) : '—';

    var items = [
      ['收录年份', span, ''],
      ['信件总数', total, '封'],
      ['中英齐全', complete, '封'],
      ['含英文', withEn, '封'],
      ['含中文', withZh, '封']
    ];
    box.innerHTML = items.map(function (it) {
      var value = typeof it[1] === 'number' ? fmtInt(it[1]) : it[1];
      return '<div class="stat"><dt>' + it[0] + '</dt><dd>' + value +
        (it[2] ? '<small>' + it[2] + '</small>' : '') + '</dd></div>';
    }).join('');
    var hc = $('#hero-count');
    if (hc) hc.textContent = total;
  }

  function buildDecades() {
    var box = $('#decades');
    if (!box) return;
    var counts = {};
    state.letters.forEach(function (l) {
      var d = decadeOf(l.year);
      counts[d] = (counts[d] || 0) + 1;
    });
    var frag = document.createDocumentFragment();
    var all = el('button', 'chip chip-active');
    all.type = 'button';
    all.dataset.decade = 'all';
    all.innerHTML = '全部<span class="chip-num">' + state.letters.length + '</span>';
    frag.appendChild(all);
    DECADES.forEach(function (d) {
      var b = el('button', 'chip');
      b.type = 'button';
      b.dataset.decade = d;
      b.innerHTML = d + '<span class="chip-num">' + (counts[d] || 0) + '</span>';
      if (!counts[d]) { b.disabled = true; b.style.opacity = '.45'; b.style.cursor = 'default'; }
      frag.appendChild(b);
    });
    box.innerHTML = '';
    box.appendChild(frag);
  }

  function buildJump() {
    var sel = $('#jump');
    if (!sel) return;
    state.letters.forEach(function (l) {
      var o = document.createElement('option');
      o.value = String(l.year);
      o.textContent = l.year + ' · ' + shortTitle(l);
      sel.appendChild(o);
    });
  }

  function shortTitle(l) {
    var t = (l.title || '').replace(/^\d{4}\s*(Letter to Berkshire Shareholders)?/i, '').trim();
    return t || '致股东信';
  }

  function statusOf(l) {
    if (l.hasEnglish && l.hasChinese) return 'complete';
    if (l.hasEnglish) return 'missing-zh';
    return 'missing-en';
  }

  function renderIndex() {
    var grid = $('#index');
    if (!grid) return;
    var q = state.query.trim().toLowerCase();
    var rows = state.letters.filter(function (l) {
      if (state.decade !== 'all' && decadeOf(l.year) !== state.decade) return false;
      if (state.status !== 'all' && statusOf(l) !== state.status) return false;
      if (!q) return true;
      if (String(l.year).indexOf(q) !== -1) return true;
      if ((l.title || '').toLowerCase().indexOf(q) !== -1) return true;
      return false;
    });

    grid.innerHTML = rows.map(function (l) {
      var badges = [];
      if (l.hasEnglish) badges.push('<span class="badge badge-en">英文</span>');
      if (l.hasChinese) badges.push('<span class="badge badge-zh">中文</span>');
      if (!l.hasEnglish) badges.push('<span class="badge badge-miss">缺英文</span>');
      if (!l.hasChinese) badges.push('<span class="badge badge-miss">缺中文</span>');
      if (l.hasEnglish && l.hasChinese) badges.push('<span class="badge badge-ok">已收录</span>');
      if (l.hasTable) badges.push('<span class="badge badge-table">含表格</span>');
      var missing = !l.hasEnglish && !l.hasChinese ? ' is-missing' : '';
      return '<a class="year-card' + missing + '" href="./reader.html?year=' + l.year + '">' +
        '<span class="y">' + l.year + '</span>' +
        '<span class="t">' + (l.hasEnglish && l.hasChinese ? fmtInt(Math.round(l.zhChars / 1000)) + 'k 字译文' : '待导入') + '</span>' +
        '<span class="badges">' + badges.join('') + '</span>' +
        '</a>';
    }).join('');

    var rc = $('#result-count');
    if (rc) rc.textContent = rows.length + ' / ' + state.letters.length + ' 封';
    var empty = $('#empty');
    if (empty) empty.hidden = rows.length > 0;

    if (q && searchRows.length) {
      renderSearchResults(q);
    } else {
      var sr = $('#search-results');
      if (sr) { sr.hidden = true; sr.innerHTML = ''; }
    }
  }

  /* ---------------------------------------------------------------- search */

  var searchRows = [];
  var searchLoading = false;

  function preloadSearchIndex() {
    if (searchLoading) return;
    searchLoading = true;
    fetch(BASE + 'data/search.json', { cache: 'default' })
      .then(function (r) { return r.json(); })
      .then(function (data) {
        searchRows = data.rows || [];
        if (state.query.trim()) renderSearchResults(state.query.trim().toLowerCase());
      })
      .catch(function () { /* index search simply stays unavailable */ })
      .then(function () { searchLoading = false; });
  }

  function snippet(text, q, limit) {
    var lower = text.toLowerCase();
    var at = lower.indexOf(q);
    if (at === -1) return null;
    var start = Math.max(0, at - 46);
    var end = Math.min(text.length, at + q.length + (limit || 130));
    var slice = text.slice(start, end);
    if (start > 0) slice = '…' + slice;
    if (end < text.length) slice = slice + '…';
    var re = new RegExp('(' + q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'gi');
    return escapeHtml(slice).replace(re, '<mark>$1</mark>');
  }

  function renderSearchResults(q) {
    var box = $('#search-results');
    if (!box) return;
    if (!searchRows.length) {
      box.hidden = false;
      box.innerHTML = '<h2>正文搜索</h2><div class="hit"><div class="hit-snippet">正文索引加载中…</div></div>';
      return;
    }

    var hits = [];
    var perYear = {};
    for (var i = 0; i < searchRows.length && hits.length < 400; i++) {
      var row = searchRows[i];
      var en = (row.en || '').toLowerCase();
      var zh = (row.zh || '').toLowerCase();
      var inEn = q.length >= 2 && en.indexOf(q) !== -1;
      var inZh = zh.indexOf(q) !== -1;
      if (!inEn && !inZh) continue;
      perYear[row.y] = (perYear[row.y] || 0) + 1;
      if (hits.length < 60) {
        hits.push({ row: row, inEn: inEn, inZh: inZh });
      }
    }

    if (!hits.length) {
      box.hidden = false;
      box.innerHTML = '<h2>正文搜索</h2><div class="hit"><div class="hit-snippet">正文中没有找到「' +
        escapeHtml(q) + '」。</div></div>';
      return;
    }

    var yearCount = Object.keys(perYear).length;
    var total = Object.keys(perYear).reduce(function (a, k) { return a + perYear[k]; }, 0);

    var html = ['<h2>正文命中 ' + fmtInt(total) + ' 段 · 涉及 ' + yearCount + ' 个年份（显示前 ' +
      hits.length + ' 条）</h2>'];

    hits.forEach(function (h) {
      var meta = state.byYear[h.row.y] || {};
      var enSnip = snippet(h.row.en || '', q, 150);
      var zhSnip = snippet(h.row.zh || '', q, 90);
      var lang = h.inEn && h.inZh ? '中英' : (h.inEn ? '英文' : '中文');
      html.push(
        '<a class="hit" href="./reader.html?year=' + h.row.y + '&seg=' + h.row.i + '">' +
          '<div class="hit-head">' +
            '<span class="hit-year">' + h.row.y + '</span>' +
            '<span class="hit-title">' + escapeHtml(meta.title || '') + '</span>' +
            '<span class="hit-lang">' + lang + '</span>' +
          '</div>' +
          '<div class="hit-snippet">' +
            (enSnip ? '<span class="en">' + enSnip + '</span>' : '') +
            (zhSnip ? '<span class="zh-snippet">' + zhSnip + '</span>' : '') +
          '</div>' +
        '</a>'
      );
    });

    box.innerHTML = html.join('');
    box.hidden = false;
  }

  function bindControls() {
    var input = $('#search');
    var hint = $('#search-hint');
    var timer = null;
    if (input) {
      input.addEventListener('input', function () {
        state.query = input.value;
        if (hint) hint.textContent = state.query ? '检索中…' : '';
        clearTimeout(timer);
        timer = setTimeout(function () {
          renderIndex();
          if (hint) {
            hint.textContent = searchRows.length ? '' : '';
          }
        }, 130);
      });
    }

    var decades = $('#decades');
    if (decades) {
      decades.addEventListener('click', function (e) {
        var b = e.target.closest('.chip');
        if (!b || b.disabled) return;
        $$('.chip', decades).forEach(function (c) { c.classList.remove('chip-active'); });
        b.classList.add('chip-active');
        state.decade = b.dataset.decade;
        renderIndex();
      });
    }

    var sf = $('#status-filter');
    if (sf) {
      sf.addEventListener('click', function (e) {
        var b = e.target.closest('.chip');
        if (!b) return;
        $$('.chip', sf).forEach(function (c) { c.classList.remove('chip-active'); });
        b.classList.add('chip-active');
        state.status = b.dataset.status;
        renderIndex();
      });
    }

    var jump = $('#jump');
    if (jump) {
      jump.addEventListener('change', function () {
        if (jump.value) window.location.href = './reader.html?year=' + jump.value;
      });
    }
  }

  /* ----------------------------------------------------------- reader page */

  function initReader() {
    var params = new URLSearchParams(window.location.search);
    var year = parseInt(params.get('year'), 10);
    if (!year) { window.location.replace('./index.html'); return; }
    var focusSeg = parseInt(params.get('seg'), 10);

    fetch(BASE + 'data/letters.json', { cache: 'default' })
      .then(function (r) { return r.json(); })
      .then(function (data) {
        state.letters = (data.letters || []).sort(function (a, b) { return a.year - b.year; });
        state.letters.forEach(function (l) { state.byYear[l.year] = l; });
        return loadLetter(year);
      })
      .then(function (letter) {
        renderLetter(letter, focusSeg);
        bindReaderControls();
        wireNeighbours(year);
      })
      .catch(function (err) {
        var pane = $('#pane-en');
        if (pane) pane.innerHTML = '<p>无法加载 ' + year + ' 年信件：' + escapeHtml(err.message) + '</p>';
      });
  }

  function renderLetter(letter, focusSeg) {
    var meta = letter.meta || {};
    var year = letter.year;
    var title = meta.title || (year + ' Letter to Berkshire Shareholders');

    document.title = year + ' · ' + title + ' · 巴菲特致股东信资料库';
    var tEl = $('#reader-title'); if (tEl) tEl.textContent = title;
    var yEl = $('#reader-year'); if (yEl) yEl.textContent = year + ' 年';

    var hasZh = letter.segments.some(function (s) { return s.zh; });
    var hasEn = letter.segments.some(function (s) { return s.en; });

    document.body.dataset.mode = hasEn && hasZh ? 'both' : (hasEn ? 'en' : 'zh');

    renderMeta(letter);

    var enHtml = [];
    var zhHtml = [];
    var headings = [];
    var anchorIdx = 0;

    letter.segments.forEach(function (seg, i) {
      if (seg.kind === 'rule') {
        enHtml.push('<hr data-seg="' + i + '">');
        return;
      }
      if (seg.kind === 'table') {
        var tableMd = seg.en || '';
        var rendered = renderMarkdown(tableMd);
        enHtml.push('<div data-seg="' + i + '">' + rendered + '</div>');
        zhHtml.push('<div data-seg="' + i + '">' + rendered + '</div>');
        return;
      }
      if (seg.kind === 'heading') {
        var raw = (seg.en || seg.zh || '').replace(/^#+\s*/, '').trim();
        var level = ((seg.en || seg.zh || '').match(/^#+/) || ['#'])[0].length;
        var lvl = Math.min(Math.max(level, 2), 3);
        if (raw) {
          var ids = 'h-' + year + '-' + anchorIdx;
          anchorIdx += 1;
          headings.push({ id: ids, text: raw, level: lvl });
          enHtml.push('<h' + lvl + ' id="' + ids + '" data-seg="' + i + '">' + escapeHtml(raw) + '</h' + lvl + '>');
          zhHtml.push('<h' + lvl + ' id="' + ids + '-zh" data-seg="' + i + '">' + escapeHtml(raw) + '</h' + lvl + '>');
        }
        return;
      }
      // paragraph / list / quote
      var enText = seg.en || '';
      var zhText = seg.zh || '';
      var enRendered = enText ? renderMarkdown(enText) : '';
      var zhRendered = zhText ? renderMarkdown(zhText) : '';
      enHtml.push('<div class="seg" data-seg="' + i + '">' + (enRendered || '<span class="gap"></span>') + '</div>');
      zhHtml.push('<div class="seg" data-seg="' + i + '">' + (zhRendered || '<span class="gap"></span>') + '</div>');
    });

    $('#pane-en').innerHTML = enHtml.join('\n');
    $('#pane-zh').innerHTML = zhHtml.join('\n');

    if (!hasZh) {
      showNotice('这封信目前只有英文原文，中文译文待导入。');
    } else if (!hasEn) {
      showNotice('这封信目前只有中文译文，英文原文待导入。');
    } else if (letter.segments.some(function (s) { return s.kind === 'table'; })) {
      showNotice('提示：原信财务表格在两侧均保留英文原样，数字与科目名称未逐格翻译。');
    } else {
      showNotice('');
    }

    renderFootnotes(letter);
    buildToc(headings);
    setupSync();
    setupProgress();
    if (focusSeg && !isNaN(focusSeg)) {
      // Offsets are not final until fonts and the hidden panes have laid out,
      // so jump after the next frames instead of during the first paint.
      requestAnimationFrame(function () {
        requestAnimationFrame(function () {
          setTimeout(function () { jumpToSeg(focusSeg); }, 60);
        });
      });
    }
  }

  function showNotice(msg) {
    var n = $('#notice');
    if (!n) return;
    if (!msg) { n.hidden = true; n.textContent = ''; return; }
    n.hidden = false;
    n.textContent = msg;
  }

  function renderMeta(letter) {
    var card = $('#meta-card');
    if (!card) return;
    var m = letter.meta || {};
    var items = [];
    function push(k, v, isLink) {
      if (!v) return;
      if (isLink) {
        items.push('<div class="meta-item"><dt>' + k + '</dt><dd><a href="' +
          escapeHtml(v) + '" target="_blank" rel="noopener">查看原文 ↗</a></dd></div>');
      } else {
        items.push('<div class="meta-item"><dt>' + k + '</dt><dd>' + escapeHtml(v) + '</dd></div>');
      }
    }
    push('年份', letter.year);
    push('作者', m.author);
    push('原始发布日期', m.published);
    push('中文译文来源', m.translator);
    push('整理', m.editor);
    push('校译', m.proofreader);
    push('英文原文来源', m.source_url, true);

    var hasTable = letter.segments.some(function (s) { return s.kind === 'table'; });
    if (hasTable) {
      items.push('<div class="meta-item"><dt>表格与附录</dt><dd>财务表格保留英文原样，未逐格翻译</dd></div>');
    }
    if (!items.length) { card.hidden = true; return; }
    card.innerHTML = '<h2>来源与版本信息</h2><dl class="meta-grid">' + items.join('') + '</dl>';
    card.hidden = false;
  }

  function renderFootnotes(letter) {
    var notes = letter.footnotes || [];
    if (!notes.length) return;
    var html = ['<hr><h2>原信注释</h2>'];
    notes.forEach(function (fn) {
      html.push('<div class="seg footnote">' + renderMarkdown(fn.text) + '</div>');
    });
    $('#pane-en').insertAdjacentHTML('beforeend', html.join(''));
  }

  function buildToc(headings) {
    var list = $('#toc-list');
    if (!list) return;
    var toc = $('#toc');
    var btn = $('#toc-toggle');
    if (!headings.length) {
      if (toc) toc.hidden = true;
      if (btn) btn.hidden = true;
      return;
    }
    if (toc) toc.hidden = false;
    if (btn) btn.hidden = false;
    list.innerHTML = headings.map(function (h) {
      return '<li><a href="#' + h.id + '" class="lvl-' + h.level + '" data-target="' + h.id + '">' +
        escapeHtml(h.text) + '</a></li>';
    }).join('');

    list.addEventListener('click', function (e) {
      var a = e.target.closest('a[data-target]');
      if (!a) return;
      e.preventDefault();
      scrollToHeading(a.dataset.target);
    });
  }

  /* Heading navigation must move both panes in one shot: a smooth scroll on one
   * pane would be interrupted by the sync handler re-aligning it to the other,
   * so the pair is repositioned directly and the sync lock is engaged. */
  var syncLock = null;

  function scrollPair(srcPane, srcNode, dstPane, dstNode, pad) {
    pad = pad || 8;
    withoutSync(function () {
      var srcBox = srcPane.getBoundingClientRect();
      var nodeBox = srcNode.getBoundingClientRect();
      srcPane.scrollTop = Math.max(0, srcPane.scrollTop + (nodeBox.top - srcBox.top) - pad);
      if (!dstPane || !dstNode) return;
      var dstBox = dstPane.getBoundingClientRect();
      var twinBox = dstNode.getBoundingClientRect();
      dstPane.scrollTop = Math.max(0, dstPane.scrollTop + (twinBox.top - dstBox.top) - pad);
    });
  }

  function scrollToHeading(id) {
    var target = $('#pane-en').querySelector('[id="' + id + '"]') ||
                 $('#pane-zh').querySelector('[id="' + id + '-zh"]');
    if (!target) return;
    var pane = target.closest('.pane-body');
    var seg = target.dataset.seg;
    if (!pane) {
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    var other = panes().filter(function (p) { return p !== pane; })[0];
    var twin = other && seg != null ? other.querySelector('[data-seg="' + seg + '"]') : null;
    scrollPair(pane, target, other, twin, 8);
  }

  function panes() {
    return [$('#pane-en'), $('#pane-zh')].filter(Boolean);
  }

  /* --------------------------------------------------- paired sync scrolling
   * Segments in both panes share data-seg. Whichever pane the user drives, we
   * find the segment at its top edge and align the twin segment in the other
   * pane, preserving the sub-segment offset so long paragraphs leave in step.
   */
  function setupSync() {
    var [a, b] = panes();
    if (!a || !b) return;
    var syncBox = $('#sync');
    var lock = null;

    function segList(pane) {
      return Array.prototype.slice.call(pane.querySelectorAll('[data-seg]'));
    }

    function alignFrom(src, dst) {
      if (syncSuppress > 0) return;
      if (syncBox && !syncBox.checked) return;
      if (lock && lock !== src) return;
      lock = src;

      var list = segList(src);
      if (!list.length) { lock = null; return; }
      var top = src.scrollTop;
      var anchor = null;
      for (var i = 0; i < list.length; i++) {
        if (list[i].offsetTop - src.offsetTop >= top) { anchor = list[i]; break; }
      }
      if (!anchor) anchor = list[list.length - 1];
      var idx = anchor.dataset.seg;
      var twin = dst.querySelector('[data-seg="' + idx + '"]');
      if (twin) {
        var delta = top - (anchor.offsetTop - src.offsetTop);
        var target = Math.max(0, twin.offsetTop - dst.offsetTop + delta);
        dst.scrollTop = target;
      }
      requestAnimationFrame(function () { lock = null; });
    }

    var raf = { a: 0, b: 0 };
    a.addEventListener('scroll', function () {
      if (raf.a) return;
      raf.a = requestAnimationFrame(function () { raf.a = 0; alignFrom(a, b); });
    }, { passive: true });
    b.addEventListener('scroll', function () {
      if (raf.b) return;
      raf.b = requestAnimationFrame(function () { raf.b = 0; alignFrom(b, a); });
    }, { passive: true });
  }

  function setupProgress() {
    var bar = $('#progress');
    if (!bar) return;
    var barEl = el('div', 'progress-bar');
    bar.appendChild(barEl);
    var pane = $('#pane-en') || $('#pane-zh');
    if (!pane) return;
    function update() {
      var max = pane.scrollHeight - pane.clientHeight;
      var pct = max > 0 ? Math.min(100, (pane.scrollTop / max) * 100) : 0;
      barEl.style.width = pct + '%';
    }
    pane.addEventListener('scroll', update, { passive: true });
    update();
  }

  function jumpToSeg(seg) {
    var targets = ['#pane-en', '#pane-zh'].map(function (sel) {
      var pane = $(sel);
      if (!pane) return null;
      var node = pane.querySelector('[data-seg="' + seg + '"]');
      if (!node) return null;
      return { pane: pane, node: node };
    }).filter(Boolean);
    if (!targets.length) return;
    withoutSync(function () {
      targets.forEach(function (t) {
        var paneBox = t.pane.getBoundingClientRect();
        var nodeBox = t.node.getBoundingClientRect();
        var top = Math.max(0, t.pane.scrollTop + (nodeBox.top - paneBox.top) - 80);
        t.pane.scrollTop = top;
      });
    });
    targets[0].node.classList.add('flash');
    setTimeout(function () { targets[0].node.classList.remove('flash'); }, 1400);
  }

  function wireNeighbours(year) {
    var years = state.letters.map(function (l) { return l.year; });
    var i = years.indexOf(year);
    var prev = i > 0 ? years[i - 1] : null;
    var next = i >= 0 && i < years.length - 1 ? years[i + 1] : null;
    [['#nav-prev', prev], ['#foot-prev', prev], ['#nav-next', next], ['#foot-next', next]]
      .forEach(function (pair) {
        var node = $(pair[0]);
        if (!node) return;
        if (pair[1]) {
          node.href = './reader.html?year=' + pair[1];
          node.textContent = (pair[0].indexOf('prev') !== -1 ? '← ' : '') + pair[1] + ' 年' +
            (pair[0].indexOf('prev') === -1 ? ' →' : '');
        } else {
          node.style.visibility = 'hidden';
        }
      });
  }

  function bindReaderControls() {
    // mode
    $$('.seg-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        $$('.seg-btn').forEach(function (b) { b.classList.remove('seg-active'); });
        btn.classList.add('seg-active');
        document.body.dataset.mode = btn.dataset.mode;
        savePref('mode', btn.dataset.mode);
        if (btn.dataset.mode !== 'both') {
          var box = $('#sync');
          if (box) box.disabled = true;
        } else {
          var box2 = $('#sync');
          if (box2) box2.disabled = false;
        }
      });
    });

    // font size
    var size = parseFloat(localStorage.getItem('bl.fontSize') || '17');
    applyFont(size);
    var up = $('#font-up');
    var down = $('#font-down');
    if (up) up.addEventListener('click', function () { size = Math.min(24, size + 1); applyFont(size); });
    if (down) down.addEventListener('click', function () { size = Math.max(13, size - 1); applyFont(size); });

    // toc toggle (mobile)
    var tocBtn = $('#toc-toggle');
    if (tocBtn) {
      tocBtn.addEventListener('click', function () {
        var toc = $('#toc');
        if (!toc) return;
        var open = toc.classList.toggle('is-open-mobile');
        tocBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
        if (window.innerWidth > 1080) toc.hidden = false;
      });
    }

    // sync toggle persistence
    var sync = $('#sync');
    if (sync) {
      sync.checked = localStorage.getItem('bl.sync') !== '0';
      sync.addEventListener('change', function () {
        localStorage.setItem('bl.sync', sync.checked ? '1' : '0');
      });
    }
  }

  function applyFont(px) {
    document.documentElement.style.setProperty('--reading-size', px + 'px');
    localStorage.setItem('bl.fontSize', String(px));
  }

  function savePref(k, v) { localStorage.setItem('bl.' + k, v); }

  /* ------------------------------------------------------------------ boot */

  document.addEventListener('DOMContentLoaded', function () {
    var page = document.body.dataset.page;
    if (page === 'home') initIndex();
    else if (page === 'reader') initReader();
  });
})();
