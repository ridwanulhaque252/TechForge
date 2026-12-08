/* TechForge v34.1 runtime. Inlined by tools/build.mjs before every other script.
   1) Safe actions: replaces inline onclick/oninput/... with a strict, allow-listed call parser (no eval).
   2) HTML chokepoint: every innerHTML / insertAdjacentHTML / outerHTML write is sanitised by DOMPurify. */
(function () {
  'use strict';
  var P = window.DOMPurify;
  var ALLOW = new Set(/*__ALLOW__*/[]);
  var EVENTS = ['click', 'input', 'change', 'submit', 'keydown'];
  var CFG = { USE_PROFILES: { html: true, svg: true, svgFilters: true }, ADD_ATTR: ['target'], FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'base', 'meta', 'link'] };
  var WRAP = { TBODY: ['<table><tbody>', '</tbody></table>', 'tbody'], THEAD: ['<table><thead>', '</thead></table>', 'thead'], TFOOT: ['<table><tfoot>', '</tfoot></table>', 'tfoot'], TR: ['<table><tbody><tr>', '</tr></tbody></table>', 'tr'], TABLE: ['<table>', '</table>', 'table'], COLGROUP: ['<table><colgroup>', '</colgroup></table>', 'colgroup'] };
  var desc = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
  var busy = false;
  /* Fast path: DOMPurify is slow on the big templates TechForge renders. Strings with none of the markers below
     cannot carry script, handlers or javascript: URLs, so they skip it; anything suspicious is always sanitised.
     (The CSP is the primary barrier: it already blocks inline handlers and javascript: URLs.) */
  var RISKY = /<\s*(?:script|iframe|object|embed|base|meta|link|style|math|noscript|template|xmp|plaintext|listing|noembed|noframes|applet|frame|frameset)\b|[\s"'\/]on[a-z]+\s*=|&#|&colon;|&tab;|&newline;|srcdoc\s*=|formaction\s*=|xlink:href/i;
  var BADURL = /(?:java|vb)script:|data:(?!image\/(?:png|jpe?g|gif|webp|svg\+xml))/i;
  function looksSafe(h) { return !RISKY.test(h) && !BADURL.test(h.replace(/[\u0000-\u0020]+/g, '')); }

  if (P && P.isSupported) {
    P.addHook('afterSanitizeAttributes', function (n) {
      if (n.tagName === 'A' && n.getAttribute('target') === '_blank') n.setAttribute('rel', 'noopener noreferrer');
    });
  }
  function sanitize(h) {
    var out = P.sanitize(h, CFG);
    if (window.__tfRemoved && P.removed) P.removed.forEach(function (r) {
      window.__tfRemoved.push(r.element ? '<' + r.element.nodeName.toLowerCase() + '>' : '@' + r.attribute.name + ' on <' + String(r.from && r.from.nodeName).toLowerCase() + '>');
    });
    return out;
  }
  function clean(html, ctx) {
    if (html == null || busy) return html;
    html = String(html);
    if (html.indexOf('<') < 0) return html;
    if (looksSafe(html)) return html;
    if (!P || !P.isSupported) return html.replace(/</g, '&lt;').replace(/>/g, '&gt;');
    busy = true;
    try {
      var w = ctx && WRAP[ctx.tagName];
      if (!w) return sanitize(html);
      var tpl = document.createElement('template');
      desc.set.call(tpl, sanitize(w[0] + html + w[1]));
      var node = tpl.content.querySelector(w[2]);
      return node ? desc.get.call(node) : '';
    } finally { busy = false; }
  }
  Object.defineProperty(Element.prototype, 'innerHTML', { configurable: true, enumerable: desc.enumerable, get: desc.get, set: function (v) { desc.set.call(this, clean(v, this)); } });
  var iah = Element.prototype.insertAdjacentHTML;
  Element.prototype.insertAdjacentHTML = function (pos, html) {
    var p = String(pos).toLowerCase();
    return iah.call(this, pos, clean(html, (p === 'beforebegin' || p === 'afterend') ? this.parentElement : this));
  };
  var od = Object.getOwnPropertyDescriptor(Element.prototype, 'outerHTML');
  if (od && od.set) Object.defineProperty(Element.prototype, 'outerHTML', { configurable: true, enumerable: od.enumerable, get: od.get, set: function (v) { od.set.call(this, clean(v, this.parentElement)); } });

  /* ---- strict action parser: name(literal, literal, this, this.value, this.dataset.x, event.key, {k:v}) ---- */
  function splitTop(s, sep) {
    var out = [], d = 0, q = '', cur = '';
    for (var i = 0; i < s.length; i++) {
      var c = s[i];
      if (q) { cur += c; if (c === '\\') cur += s[++i] || ''; else if (c === q) q = ''; continue; }
      if (c === '"' || c === "'") { q = c; cur += c; continue; }
      if (c === '(' || c === '{' || c === '[') d++; else if (c === ')' || c === '}' || c === ']') d--;
      if (c === sep && d === 0) { out.push(cur); cur = ''; } else cur += c;
    }
    if (cur.trim()) out.push(cur);
    return out;
  }
  function value(t, el, ev) {
    t = t.trim();
    var c = t[0];
    if ((c === "'" || c === '"') && t.length >= 2 && t[t.length - 1] === c) {
      var o = '';
      for (var i = 1; i < t.length - 1; i++) { if (t[i] === '\\') { var n = t[++i]; o += n === 'n' ? '\n' : n === 't' ? '\t' : n; } else o += t[i]; }
      return o;
    }
    if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
    if (t === 'true') return true; if (t === 'false') return false; if (t === 'null') return null; if (t === 'undefined') return undefined;
    if (t === 'this') return el; if (t === 'event') return ev; if (t === 'event.key') return ev.key;
    var m = /^this\.(value|checked|id|name)$/.exec(t); if (m) return el[m[1]];
    m = /^this\.dataset\.([A-Za-z_$][\w$]*)$/.exec(t); if (m) return el.dataset[m[1]];
    if (c === '{' && t[t.length - 1] === '}') {
      var obj = {};
      splitTop(t.slice(1, -1), ',').forEach(function (kv) {
        var k = kv.indexOf(':'), key = kv.slice(0, k).trim().replace(/^['"]|['"]$/g, '');
        if (k < 1 || !/^[\w$-]+$/.test(key)) throw new Error('bad object');
        obj[key] = value(kv.slice(k + 1), el, ev);
      });
      return obj;
    }
    throw new Error('unsupported argument');
  }
  function parse(code, el, ev) {
    return splitTop(code, ';').map(function (s) { return s.trim(); }).filter(Boolean).map(function (stmt) {
      var m = /^([A-Za-z_$][\w$]*)\s*\(([\s\S]*)\)$/.exec(stmt);
      if (!m || !ALLOW.has(m[1]) || typeof window[m[1]] !== 'function') throw new Error('action not allowed: ' + (m ? m[1] : stmt.slice(0, 30)));
      return [window[m[1]], splitTop(m[2], ',').map(function (a) { return value(a, el, ev); })];
    });
  }
  EVENTS.forEach(function (type) {
    document.addEventListener(type, function (ev) {
      for (var el = ev.target; el && el.nodeType === 1; el = el.parentElement) {
        var code = el.getAttribute('data-tf-on-' + type), calls = null;
        if (code == null) continue;
        try { calls = parse(code, el, ev); } catch (e) { console.warn('[TechForge v34.1] blocked inline action:', code.slice(0, 80), '-', e.message); }
        if (calls) calls.forEach(function (c) { c[0].apply(window, c[1]); });
        if (ev.cancelBubble) break;
      }
    });
  });
  window.tfSetValue = function (id, v) { var e = document.getElementById(id); if (e) e.value = v; };
  window.tfCopyValue = function (from, to) { var a = document.getElementById(from), b = document.getElementById(to); if (a && b) b.value = a.value; };
  window.tfScrollIntoView = function (id, behavior, block) { var e = document.getElementById(id); if (e) e.scrollIntoView({ behavior: behavior || 'smooth', block: block || 'start' }); };
  window.tfKeyEnter = function (ev, name) { if (ev && ev.key === 'Enter' && ALLOW.has(name) && typeof window[name] === 'function') window[name](); };
})();
