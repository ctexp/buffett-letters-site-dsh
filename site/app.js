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
      var target = h.row.k === 'footnote'
        ? './reader.html?year=' + h.row.y + '&note=' + h.row.f
        : './reader.html?year=' + h.row.y + '&seg=' + h.row.i;
      html.push(
        '<a class="hit" href="' + target + '">' +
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
    var focusNote = parseInt(params.get('note'), 10);

    fetch(BASE + 'data/letters.json', { cache: 'default' })
      .then(function (r) { return r.json(); })
      .then(function (data) {
        state.letters = (data.letters || []).sort(function (a, b) { return a.year - b.year; });
        state.letters.forEach(function (l) { state.byYear[l.year] = l; });
        return loadLetter(year);
      })
      .then(function (letter) {
        renderLetter(letter, focusSeg, focusNote);
        bindReaderControls();
        wireNeighbours(year);
        if (localStorage.getItem('bl.focus') === '1') setFocus(true);
        updateActiveHeading();
      })
      .catch(function (err) {
        var host = $('#bilingual');
        if (host) {
          host.innerHTML = '<p class="empty-state">无法加载 ' + year + ' 年信件：' +
            escapeHtml(err.message) + '</p>';
        }
      });
  }

  /* A schedule header in the corpus is often bilingual in one cell:
   *   No. of Shares<br>股份数量
   * Splitting it into language-tagged spans lets the single-language modes show
   * only their own half instead of both.
   */
  var CJK_RE = /[\u4e00-\u9fff]/;
  var LATIN_RE = /[A-Za-z]{2,}/;

  function splitHeaderCell(inner) {
    var parts = inner.split(/<br\s*\/?>/i)
      .map(function (p) { return p.trim(); })
      .filter(function (p) { return p; });
    if (parts.length < 2) return inner;

    var zh = [], en = [], other = [];
    parts.forEach(function (p) {
      var text = p.replace(/<[^>]+>/g, '');
      if (CJK_RE.test(text) && !LATIN_RE.test(text)) zh.push(p);
      else if (!CJK_RE.test(text) && LATIN_RE.test(text)) en.push(p);
      else other.push(p);
    });
    if (!zh.length || !en.length) return inner;

    var out = [];
    if (en.length) out.push('<span class="th-en">' + en.join('<br>') + '</span>');
    if (zh.length) out.push('<span class="th-zh">' + zh.join('<br>') + '</span>');
    out.push(other.join(' '));
    return out.join('');
  }

  function renderLetter(letter, focusSeg, focusNote) {
    var meta = letter.meta || {};
    var year = letter.year;
    var title = meta.title || (year + ' Letter to Berkshire Hathaway Shareholders');

    document.title = year + ' · ' + title + ' · 巴菲特致股东信资料库';
    var tEl = $('#reader-title'); if (tEl) tEl.textContent = title;
    var yEl = $('#reader-year'); if (yEl) yEl.textContent = year + ' 年';

    var hasZh = letter.segments.some(function (s) { return s.zh; });
    var hasEn = letter.segments.some(function (s) { return s.en; });
    // Default to the English text alone: the letter is English in origin, and
    // readers who want the translation opt in. The choice is remembered.
    var mode = resolveMode(hasEn, hasZh);
    document.body.dataset.mode = mode;
    syncModeButtons(mode);

    renderMeta(letter);

    /* Layout: one scroll container, two columns, one grid ROW per paired
     * segment. Because the English and Chinese halves of a paragraph live in
     * the same row, they always start on the same baseline -- independent
     * pane scrolling could never guarantee that, since the two languages
     * differ in height for the same paragraph. */
    var rows = [];
    var headings = [];
    var anchorIdx = 0;

    letter.segments.forEach(function (seg, i) {
      if (seg.kind === 'rule') {
        rows.push('<div class="row row-rule" data-seg="' + i + '"><div class="cell cell-en"><hr></div><div class="cell cell-zh"><hr></div></div>');
        return;
      }

      if (seg.kind === 'table') {
        var rendered = renderMarkdown(seg.en || '')
          .replace(/<(t[hd])((?:\s[^>]*)?)>([\s\S]*?)<\/\1>/g, function (m, tag, attrs, inner) {
            return '<' + tag + attrs + '>' + splitHeaderCell(inner) + '</' + tag + '>';
          });
        rows.push(
          '<div class="row row-table" data-seg="' + i + '">' +
            '<div class="cell cell-en">' + rendered + '</div>' +
            '<div class="cell cell-zh">' + rendered + '</div>' +
          '</div>'
        );
        return;
      }

      if (seg.kind === 'heading') {
        var enSource = seg.en || seg.zh || '';
        var zhSource = seg.zh || seg.en || '';
        var enRaw = enSource.replace(/^#+\s*/, '').trim();
        var zhRaw = zhSource.replace(/^#+\s*/, '').trim();
        var level = (enSource.match(/^#+/) || zhSource.match(/^#+/) || ['#'])[0].length;
        var lvl = Math.min(Math.max(level, 2), 3);
        if (!enRaw && !zhRaw) return;
        var id = 'h-' + year + '-' + anchorIdx;
        anchorIdx += 1;
        headings.push({ id: id, text: enRaw || zhRaw, level: lvl });
        rows.push(
          '<div class="row row-heading" data-seg="' + i + '" id="' + id + '">' +
            '<h' + lvl + ' class="cell cell-en">' + escapeHtml(enRaw) + '</h' + lvl + '>' +
            '<h' + lvl + ' class="cell cell-zh">' + escapeHtml(zhRaw) + '</h' + lvl + '>' +
          '</div>'
        );
        return;
      }

      var enRendered = seg.en ? renderMarkdown(seg.en) : '';
      var zhRendered = seg.zh ? renderMarkdown(seg.zh) : '';
      if (!enRendered && !zhRendered) return;
      rows.push(
        '<div class="row" data-seg="' + i + '">' +
          '<div class="cell cell-en">' + (enRendered || '') + '</div>' +
          '<div class="cell cell-zh">' + (zhRendered || '') + '</div>' +
        '</div>'
      );
    });

    var bilingual = $('#bilingual');
    bilingual.innerHTML = rows.join('\n');
    bilingual.scrollTop = 0;

    if (!hasZh) {
      showNotice('这封信目前只有英文原文，中文译文待导入。');
    } else if (!hasEn) {
      showNotice('这封信目前只有中文译文，英文原文待导入。');
    } else {
      showNotice('');
    }

    appendFootnotes(letter);
    buildToc(headings);
    setupProgress();

    if (!isNaN(focusSeg) || !isNaN(focusNote)) {
      requestAnimationFrame(function () {
        requestAnimationFrame(function () {
          setTimeout(function () {
            if (!isNaN(focusNote)) jumpToNote(focusNote);
            else jumpToSeg(focusSeg);
          }, 60);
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
    if (!items.length) {
      card.innerHTML = '<p class="muted">这封信没有记录来源信息。</p>';
      return;
    }
    card.innerHTML = '<dl class="meta-grid">' + items.join('') + '</dl>';
  }

  function appendFootnotes(letter) {
    var notes = letter.footnotes || [];
    if (!notes.length) return;
    var html = ['<div class="row row-rule"><div class="cell cell-en"><hr></div><div class="cell cell-zh"><hr></div></div>'];
    html.push(
      '<div class="row row-heading"><h2 class="cell cell-en">原信注释</h2><h2 class="cell cell-zh">原信注释</h2></div>'
    );
    notes.forEach(function (fn, i) {
      var rendered = renderMarkdown(fn.text);
      html.push(
        '<div class="row row-note" data-note="' + i + '"><div class="cell cell-en">' + rendered +
        '</div><div class="cell cell-zh"></div></div>'
      );
    });
    var bilingual = $('#bilingual');
    if (bilingual) bilingual.insertAdjacentHTML('beforeend', html.join(''));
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
    if (btn) btn.hidden = false;
    list.innerHTML = headings.map(function (h) {
      return '<li><a href="#' + h.id + '" class="lvl-' + h.level + '" data-target="' + h.id + '">' +
        escapeHtml(h.text) + '</a></li>';
    }).join('');

    if (!list.dataset.bound) {
      list.dataset.bound = '1';
      list.addEventListener('click', function (e) {
        var a = e.target.closest('a[data-target]');
        if (!a) return;
        e.preventDefault();
        scrollToHeading(a.dataset.target);
        markActiveToc(a);
        // On a narrow screen the drawer would cover the text it just jumped to.
        if (window.matchMedia('(max-width: 900px)').matches) setDrawer('toc', false);
      });
    }
  }

  /* With one scroll container, "keeping the two languages together" is a layout
   * property rather than something to synchronise: a heading jump is a single
   * scroll of that container. */
  function scrollToHeading(id) {
    scrollToNode(document.getElementById(id));
  }

  function scrollToNode(node, pad) {
    var scroller = $('#bilingual');
    if (!node || !scroller) return;
    pad = pad == null ? 12 : pad;
    var box = scroller.getBoundingClientRect();
    var nodeBox = node.getBoundingClientRect();
    // Set scrollTop directly: overlapping smooth scrolls (repeated TOC clicks,
    // or a jump requested while another is still animating) get cancelled by
    // each other and the view never arrives.
    scroller.scrollTop = Math.max(0, scroller.scrollTop + (nodeBox.top - box.top) - pad);
  }

  function setupProgress() {
    var bar = $('#progress');
    var scroller = $('#bilingual');
    if (!bar || !scroller) return;
    var barEl = bar.querySelector('.progress-bar') || el('div', 'progress-bar');
    if (!barEl.parentNode) bar.appendChild(barEl);
    function update() {
      var max = scroller.scrollHeight - scroller.clientHeight;
      barEl.style.width = (max > 0 ? Math.min(100, (scroller.scrollTop / max) * 100) : 0) + '%';
    }
    if (!scroller.dataset.progressBound) {
      scroller.addEventListener('scroll', update, { passive: true });
      scroller.dataset.progressBound = '1';
    }
    update();
  }

  function jumpToSeg(seg) {
    var row = $('#bilingual').querySelector('[data-seg="' + seg + '"]');
    if (!row) return;
    scrollToNode(row, 12);
    row.classList.add('flash');
    setTimeout(function () { row.classList.remove('flash'); }, 1400);
  }

  function jumpToNote(note) {
    var row = $('#bilingual').querySelector('[data-note="' + note + '"]');
    if (!row) return;
    scrollToNode(row, 12);
    row.classList.add('flash');
    setTimeout(function () { row.classList.remove('flash'); }, 1400);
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

  function resolveMode(hasEn, hasZh) {
    if (!hasEn) return 'zh';
    if (!hasZh) return 'en';
    var saved = localStorage.getItem('bl.mode');
    if (saved === 'en' || saved === 'zh' || saved === 'both') return saved;
    return 'en';
  }

  function syncModeButtons(mode) {
    $$('.seg-btn').forEach(function (b) {
      b.classList.toggle('seg-active', b.dataset.mode === mode);
    });
  }

  /* --------------------------------------------------------------- drawers
   * TOC and source metadata are overlays so neither takes reading space.
   * They stay shut by default and are mutually exclusive.
   */
  function setDrawer(name, open) {
    ['toc', 'meta-drawer'].forEach(function (id) {
      var drawer = document.getElementById(id);
      if (!drawer) return;
      var btn = document.querySelector('[aria-controls="' + id + '"]');
      if (id === name) {
        drawer.hidden = !open;
        if (btn) btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      } else if (open) {
        drawer.hidden = true;
        if (btn) btn.setAttribute('aria-expanded', 'false');
      }
    });
  }

  function toggleDrawer(name) {
    var drawer = document.getElementById(name);
    if (!drawer) return;
    setDrawer(name, drawer.hidden);
  }

  function closeAllDrawers() {
    setDrawer('toc', false);
    setDrawer('meta-drawer', false);
  }

  function markActiveToc(link) {
    $$('#toc-list a').forEach(function (a) { a.classList.remove('active'); });
    if (link) link.classList.add('active');
  }

  function setFocus(on) {
    document.body.classList.toggle('is-focus', on);
    var exit = $('#focus-exit');
    if (exit) exit.hidden = !on;
    var btn = $('#focus-toggle');
    if (btn) btn.setAttribute('aria-expanded', on ? 'true' : 'false');
    savePref('focus', on ? '1' : '0');
  }

  function bindReaderControls() {
    $$('.seg-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        $$('.seg-btn').forEach(function (b) { b.classList.remove('seg-active'); });
        btn.classList.add('seg-active');
        document.body.dataset.mode = btn.dataset.mode;
        savePref('mode', btn.dataset.mode);
      });
    });

    var up = $('#font-up');
    var down = $('#font-down');
    if (up) up.addEventListener('click', function () {
      applyFont(Math.min(26, currentSize() + 1));
    });
    if (down) down.addEventListener('click', function () {
      applyFont(Math.max(13, currentSize() - 1));
    });

    var tocBtn = $('#toc-toggle');
    if (tocBtn) tocBtn.addEventListener('click', function () { toggleDrawer('toc'); });

    var metaBtn = $('#meta-toggle');
    if (metaBtn) metaBtn.addEventListener('click', function () { toggleDrawer('meta-drawer'); });

    $$('.drawer-close').forEach(function (b) {
      b.addEventListener('click', function () { setDrawer(b.dataset.close, false); });
    });

    var focusBtn = $('#focus-toggle');
    if (focusBtn) focusBtn.addEventListener('click', function () {
      setFocus(!document.body.classList.contains('is-focus'));
    });
    var focusExit = $('#focus-exit');
    if (focusExit) focusExit.addEventListener('click', function () { setFocus(false); });

    // Highlight the section currently in view as the reader scrolls.
    var scroller = $('#bilingual');
    if (scroller && !scroller.dataset.spyBound) {
      scroller.dataset.spyBound = '1';
      var ticking = false;
      scroller.addEventListener('scroll', function () {
        if (ticking) return;
        ticking = true;
        requestAnimationFrame(function () {
          ticking = false;
          updateActiveHeading();
        });
      }, { passive: true });
    }

    // Clicking the reading area dismisses whichever drawer is open.
    var stage = document.querySelector('.reader-stage');
    if (stage && !stage.dataset.dismissBound) {
      stage.dataset.dismissBound = '1';
      stage.addEventListener('click', function (e) {
        if (e.target.closest('.drawer')) return;
        if (e.target.closest('#toc-toggle, #meta-toggle')) return;
        closeAllDrawers();
      });
    }

    document.addEventListener('keydown', onReaderKey);
  }

  function currentSize() {
    return parseFloat(localStorage.getItem('bl.fontSize') || '17');
  }

  function updateActiveHeading() {
    var scroller = $('#bilingual');
    if (!scroller) return;
    var top = scroller.getBoundingClientRect().top + 24;
    var headings = $$('#bilingual .row-heading');
    var current = null;
    for (var i = 0; i < headings.length; i++) {
      if (headings[i].getBoundingClientRect().top <= top) current = headings[i];
      else break;
    }
    if (!current) return;
    var link = document.querySelector('#toc-list a[data-target="' + current.id + '"]');
    if (link && !link.classList.contains('active')) markActiveToc(link);
  }

  var KEYMAP = {
    t: function () { toggleDrawer('toc'); },
    i: function () { toggleDrawer('meta-drawer'); },
    f: function () { setFocus(!document.body.classList.contains('is-focus')); },
    e: function () { document.querySelector('[data-mode="en"]').click(); },
    c: function () { document.querySelector('[data-mode="zh"]').click(); },
    d: function () { document.querySelector('[data-mode="both"]').click(); },
    '=': function () { applyFont(Math.min(26, currentSize() + 1)); },
    '+': function () { applyFont(Math.min(26, currentSize() + 1)); },
    '-': function () { applyFont(Math.max(13, currentSize() - 1)); }
  };

  function onReaderKey(e) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    var tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;

    if (e.key === 'Escape') {
      closeAllDrawers();
      if (document.body.classList.contains('is-focus')) setFocus(false);
      return;
    }
    if (e.key === ' ' || e.key === 'PageDown' || e.key === 'PageUp') {
      // Let the focused scroller handle its own paging.
      if (e.target === $('#bilingual')) return;
    }
    var fn = KEYMAP[e.key];
    if (fn) {
      e.preventDefault();
      fn();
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
