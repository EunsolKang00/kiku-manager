// 키쿠위키 문법 해석기 — 나무위키의 "나무마크" 문법을 바탕으로 만든 부분 구현.
// 화면·저장소와 상관없는 순수 함수만 모아둠 (앱 kiku-app.js와 테스트가 같이 씀).
// 안전: 사용자가 쓴 글은 모두 이스케이프한 뒤 정해진 태그만 만들어 넣음.
//       색·길이·스타일 값은 검사를 통과한 것만 쓰고, 링크·이미지는 http(s) 주소만 허용.

export function wesc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function unesc(s) { return String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&'); }
function stripTags(h) { return unesc(String(h).replace(/<[^>]*>/g, '')); }

// ── 문서 이름 ──────────────────────────────────────────────────────
export const WIKI_TITLE_MAX = 80;
export const WIKI_NAMESPACES = ['키쿠위키', '틀', '분류', '사용자'];
export function normTitle(t) {
  return String(t ?? '').normalize('NFC').replace(/[\u0000-\u001f\u007f​﻿]/g, '').replace(/\s+/g, ' ').trim();
}
export function titleError(t) {
  if (!t) return '문서 이름을 입력해주세요.';
  if ([...t].length > WIKI_TITLE_MAX) return `문서 이름은 ${WIKI_TITLE_MAX}자까지 쓸 수 있어요.`;
  if (/[\[\]{}|#<>\\]/.test(t)) return '문서 이름에는 [ ] { } | # < > \\ 를 쓸 수 없어요.';
  if (/^\/|\/$|\/\/|(^|\/)\.\.?(\/|$)/.test(t)) return '문서 이름의 / 앞뒤에는 글자가 있어야 해요. (하위 문서는 "상위/하위" 처럼)';
  if (/^(파일|file):/i.test(t)) return '"파일:"로 시작하는 이름은 쓸 수 없어요. 사진은 편집 화면의 사진 버튼으로 넣어주세요.';
  return '';
}
export function wikiNs(t) { const m = /^(키쿠위키|틀|분류|사용자):/.exec(t || ''); return m ? m[1] : ''; }
export function parentTitle(t) { const i = String(t || '').lastIndexOf('/'); return i > 0 ? t.slice(0, i) : ''; }

// ── 값 검사 (색·길이·스타일) ────────────────────────────────────────
const NAMED_HEX = {
  black: '#000000', white: '#ffffff', gray: '#808080', grey: '#808080', silver: '#c0c0c0', red: '#ff0000', maroon: '#800000',
  orange: '#ffa500', gold: '#ffd700', yellow: '#ffff00', olive: '#808000', lime: '#00ff00', green: '#008000', teal: '#008080',
  aqua: '#00ffff', cyan: '#00ffff', blue: '#0000ff', navy: '#000080', purple: '#800080', fuchsia: '#ff00ff', magenta: '#ff00ff',
  pink: '#ffc0cb', hotpink: '#ff69b4', deeppink: '#ff1493', brown: '#a52a2a', beige: '#f5f5dc', ivory: '#fffff0', khaki: '#f0e68c',
  lavender: '#e6e6fa', skyblue: '#87ceeb', lightblue: '#add8e6', lightgreen: '#90ee90', lightgray: '#d3d3d3', lightgrey: '#d3d3d3',
  lightyellow: '#ffffe0', lightpink: '#ffb6c1', darkgray: '#a9a9a9', darkgrey: '#a9a9a9', darkblue: '#00008b', darkgreen: '#006400',
  darkred: '#8b0000', darkorange: '#ff8c00', crimson: '#dc143c', coral: '#ff7f50', salmon: '#fa8072', tomato: '#ff6347',
  violet: '#ee82ee', indigo: '#4b0082', orchid: '#da70d6', plum: '#dda0dd', tan: '#d2b48c', wheat: '#f5deb3', mintcream: '#f5fffa',
  aliceblue: '#f0f8ff', whitesmoke: '#f5f5f5', gainsboro: '#dcdcdc', royalblue: '#4169e1', steelblue: '#4682b4', dodgerblue: '#1e90ff',
  deepskyblue: '#00bfff', turquoise: '#40e0d0', seagreen: '#2e8b57', forestgreen: '#228b22', limegreen: '#32cd32', chocolate: '#d2691e',
  dimgray: '#696969', dimgrey: '#696969', slategray: '#708090', midnightblue: '#191970', firebrick: '#b22222', peachpuff: '#ffdab9',
};
function parseColor(v) {
  v = String(v ?? '').trim().replace(/^['"]|['"]$/g, '');
  if (v.startsWith('#')) v = v.slice(1);
  if (/^([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(v)) return '#' + v.toLowerCase();
  const lc = v.toLowerCase();
  if (NAMED_HEX[lc] || lc === 'transparent') return lc; // 이름 색은 흔히 쓰는 것만 ({{{#include ...}}} 같은 글이 색으로 잘못 읽히지 않게)
  return '';
}
// "#red" 또는 "#red,#blue"(밝은 화면 색, 어두운 화면 색) → [밝은, 어두운]
function colorPair(v) {
  const [a, b] = String(v ?? '').split(',');
  const l = parseColor(a);
  if (!l) return null;
  return [l, parseColor(b) || l];
}
function lum(c) {
  let h = c.startsWith('#') ? c.slice(1) : (NAMED_HEX[c] || '').slice(1);
  if (!h) return -1;
  if (h.length <= 4) h = h.slice(0, 3).split('').map(x => x + x).join('');
  h = h.slice(0, 6);
  const [r, g, b] = [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16) / 255).map(x => x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
// 배경색만 정했을 때 글자색을 배경에 맞춰 자동으로 (어두운 화면에서 밝은 배경 위 밝은 글자가 안 보이는 문제 방지)
function autoFg(c) { const l = lum(c); return l < 0 ? 'var(--text)' : l > 0.4 ? '#1a1a1a' : '#f7f7f5'; }
function paint(bg, fg) {
  const cls = [], st = [];
  if (bg) { cls.push('wk-bg'); st.push(`--wkb:${bg[0]};--wkbd:${bg[1]}`); }
  if (fg) { cls.push('wk-c'); st.push(`--wkc:${fg[0]};--wkcd:${fg[1]}`); }
  else if (bg) { cls.push('wk-c'); st.push(`--wkc:${autoFg(bg[0])};--wkcd:${autoFg(bg[1])}`); }
  return { cls: cls.join(' '), st: st.join(';') };
}
function safeLen(v) {
  const m = /^(\d{1,4}(?:\.\d{1,2})?)(px|%|em|rem)?$/.exec(String(v ?? '').trim());
  return m ? m[1] + (m[2] || 'px') : '';
}
const CSS_OK = new Set(['color', 'background', 'background-color', 'border', 'border-top', 'border-bottom', 'border-left', 'border-right',
  'border-color', 'border-width', 'border-style', 'border-radius', 'padding', 'padding-top', 'padding-bottom', 'padding-left', 'padding-right',
  'margin', 'margin-top', 'margin-bottom', 'margin-left', 'margin-right', 'text-align', 'font-size', 'font-weight', 'font-style', 'line-height',
  'letter-spacing', 'width', 'max-width', 'min-width', 'height', 'min-height', 'display', 'flex', 'flex-wrap', 'flex-direction', 'gap',
  'justify-content', 'align-items', 'word-break', 'box-shadow', 'opacity', 'text-decoration', 'vertical-align', 'float', 'clear', 'overflow-x']);
export function safeCss(s) {
  return String(s ?? '').split(';').map(d => {
    const i = d.indexOf(':');
    if (i < 0) return '';
    const k = d.slice(0, i).trim().toLowerCase(), v = d.slice(i + 1).trim();
    if (!CSS_OK.has(k) || !v || v.length > 160) return '';
    if (/url\s*\(|expression|javascript|@import|var\s*\(|attr\s*\(/i.test(v)) return '';
    if (!/^[#\w\s.,%()+\-/!]+$/.test(v)) return '';
    if (k === 'display' && !/^(block|inline|inline-block|flex|inline-flex|grid|none)$/.test(v)) return '';
    return `${k}:${v}`;
  }).filter(Boolean).join(';');
}

// ── 날짜 ─────────────────────────────────────────────────────────
function pad2(n) { return String(n).padStart(2, '0'); }
function fmtDateTime(d) { return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`; }
function parseYmd(s) {
  const m = /^\s*(\d{4})-(\d{1,2})-(\d{1,2})\s*$/.exec(String(s ?? ''));
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3]);
  return d.getMonth() === +m[2] - 1 ? d : null;
}
export function ytId(s) {
  s = String(s ?? '').trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(s)) return s;
  const m = s.match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/);
  return m ? m[1] : '';
}

// ── 짝 찾기 ({{{ }}}, [[ ]], [ ]) ────────────────────────────────────
// 짝 위치는 글 한 줄마다 한 번만 계산해서 기억 (닫히지 않은 {{{ [[ 가 잔뜩 있어도 느려지지 않게)
const _pairCache = new Map();
function pairMaps(s) {
  let m = _pairCache.get(s);
  if (m) return m;
  const brace = new Map(), link = new Map(), bs = [], ls = [];
  for (let p = 0; p < s.length;) {
    if (s.startsWith('{{{', p)) { bs.push(p); p += 3; continue; }
    if (s.startsWith('}}}', p) && bs.length) { brace.set(bs.pop(), p); p += 3; continue; }
    p++;
  }
  for (let p = 0; p < s.length;) {
    const e = brace.get(p);
    if (e != null) { p = e + 3; continue; }
    if (s.startsWith('[[', p)) { ls.push(p); p += 2; continue; }
    if (s.startsWith(']]', p) && ls.length) { link.set(ls.pop(), p); p += 2; continue; }
    p++;
  }
  // 각주용 한 겹 [ ] 짝 (\ 다음 글자와 {{{ }}} 안은 건너뜀)
  const sq = new Map(), ss = [];
  for (let p = 0; p < s.length; p++) {
    if (s[p] === '\\') { p++; continue; }
    const e = brace.get(p);
    if (e != null) { p = e + 2; continue; }
    if (s[p] === '[') ss.push(p);
    else if (s[p] === ']' && ss.length) sq.set(ss.pop(), p);
  }
  m = { brace, link, sq };
  if (_pairCache.size > 200) _pairCache.clear();
  _pairCache.set(s, m);
  return m;
}
function findBraceEnd(s, i) { const e = pairMaps(s).brace.get(i); return e == null ? -1 : e; }
// [[ 의 짝 ]] 위치 (from은 [[ 바로 뒤 위치)
function findClose(s, from) { const e = pairMaps(s).link.get(from - 2); return e == null ? -1 : e; }
// [* 각주 ] 의 닫는 ] 위치 (from은 [ 바로 뒤)
function findBracket(s, from) { const e = pairMaps(s).sq.get(from - 1); return e == null ? -1 : e; }
// [[대상|보이는 글]]에서 첫 번째 | 위치 (안쪽 [[ ]]·{{{ }}} 속 |는 건너뜀)
function findPipe(s) {
  for (let p = 0; p < s.length;) {
    if (s.startsWith('{{{', p)) { const e = findBraceEnd(s, p); if (e >= 0) { p = e + 3; continue; } }
    if (s.startsWith('[[', p)) { const e = findClose(s, p + 2, '[[', ']]'); if (e >= 0) { p = e + 2; continue; } }
    if (s[p] === '\\') { p += 2; continue; }
    if (s[p] === '|') return p;
    p++;
  }
  return -1;
}
// 매크로 인자 나누기: 쉼표 기준, 괄호·[[ ]] 안의 쉼표와 \, 는 그대로
function splitArgs(s) {
  const out = []; let cur = '', d = 0;
  for (let p = 0; p < s.length; p++) {
    const c = s[p];
    if (c === '\\' && s[p + 1] === ',') { cur += ','; p++; continue; }
    if (c === '(' || c === '[' || c === '{') d++;
    else if ((c === ')' || c === ']' || c === '}') && d > 0) d--;
    if (c === ',' && d === 0) { out.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  out.push(cur.trim());
  return out;
}
function namedArgs(list) {
  const o = {}, pos = [];
  list.forEach(a => { const m = /^([A-Za-z가-힣_][\w가-힣]*)\s*=(.*)$/s.exec(a); if (m) o[m[1].toLowerCase()] = m[2].trim(); else pos.push(a); });
  return { o, pos };
}

// ── 본문 해석 ─────────────────────────────────────────────────────
const TOC_MARK = '\u0000TOC\u0000';
const SIZES = { '+1': '1.28em', '+2': '1.44em', '+3': '1.6em', '+4': '1.8em', '+5': '2.2em', '-1': '.92em', '-2': '.84em', '-3': '.76em', '-4': '.68em', '-5': '.6em' };
const FMT = [["'''''", 'bi'], ["'''", 'b'], ["''", 'i'], ['__', 'u'], ['~~', 's'], ['--', 's'], ['^^', 'sup'], [',,', 'sub']];
const URL_Y = /https?:\/\/[^\s<>"'`\[\]{}|\\^]+/y;
const MACRO_Y = /\[([A-Za-z가-힣]{1,20})(?:\(((?:[^()\[\]\n]|\([^()\n]*\)|\[\[[^\]\n]*\]\])*)\))?\]/y;
const HEAD_RE = /^(={1,6})(#?)(.*?)(#?)(={1,6})\s*$/;
const LIST_RE = /^([ \t]*)(\*|\d{1,2}\.|[aAiI]\.)(#\d{1,4})?(?:\s+(.*))?$/;
let _seq = 0;

/**
 * 위키 문법을 HTML로 바꿈.
 * opts: cur(현재 문서 이름), exists(이름)→있는 문서인지, getText(이름)→틀 본문(없으면 null),
 *       macro(이름, 인자, 현재문서)→키쿠 전용 매크로 HTML(모르면 null), editable(문단 [편집] 표시), now, pageCount()
 * 결과: { html, headings, categories, links, includes, redirect, sections, footnotes }
 */
export function parseWiki(text, opts = {}) {
  const S = {
    o: { cur: '', exists: () => true, getText: () => null, macro: null, editable: false, now: new Date(), pageCount: () => 0, ...opts },
    idp: 'k' + (++_seq) + '-', fns: [], fnFlushed: 0, fnLabels: {}, links: new Set(), cats: [], includes: new Set(),
    incStack: [normTitle(opts.cur || '')], hasToc: false, sections: [], inFn: false, budget: 400000, nest: 0, inest: 0,
  };
  const src = String(text ?? '').replace(/\r\n?/g, '\n').replace(/\u0000/g, '');
  let lines = src.split('\n').map((t, n) => ({ t, n }));
  let redirect = null, pre = '';
  const rm = /^#(?:redirect|넘겨주기)\s+(.+?)\s*$/i.exec(lines[0]?.t || '');
  if (rm) {
    let tgt = rm[1].replace(/^\[\[|\]\]$/g, ''), anchor = '';
    const hi = tgt.indexOf('#');
    if (hi >= 0) { anchor = tgt.slice(hi + 1).trim(); tgt = tgt.slice(0, hi); }
    tgt = normTitle(tgt);
    if (tgt) {
      redirect = { title: tgt, anchor };
      S.links.add(tgt);
      pre = `<div class="wk-redirect">↪ 이 문서는 <a class="wk-link${S.o.exists(tgt) ? '' : ' wk-red'}" href="#wiki/w/${encodeURIComponent(tgt)}" data-wl="${wesc(tgt)}"${anchor ? ` data-wa="${wesc(anchor)}"` : ''}>${wesc(tgt)}${anchor ? '#' + wesc(anchor) : ''}</a> 문서로 넘겨주는 문서예요.</div>`;
      lines = lines.slice(1);
    }
  }
  const parts = blocks(lines, S, { top: true, src: true });
  const fin = finalize(parts, S);
  return {
    html: pre + fin.html, headings: fin.headings, categories: [...new Set(S.cats)], links: [...S.links], includes: [...S.includes],
    redirect, sections: S.sections, footnotes: S.fns.length,
  };
}

function nested(text, S) {
  return blocks(String(text).split('\n').map(t => ({ t, n: -1 })), S, { top: false }).filter(p => typeof p === 'string').join('');
}

function headMatch(t) {
  const m = HEAD_RE.exec(t);
  if (!m || m[1].length !== m[5].length || m[2] !== m[4]) return null;
  const text = m[3].trim();
  if (!text || /^=|=$/.test(text)) return null;
  return { level: m[1].length, folded: m[2] === '#', text };
}

// 여러 줄에 걸친 {{{ ... }}} 모으기
function collectBrace(lines, i, lead) {
  let d = 0;
  const acc = [];
  for (let k = i; k < lines.length; k++) {
    const t = k === i ? lines[k].t.slice(lead) : lines[k].t;
    for (let p = 0; p < t.length;) {
      if (t.startsWith('{{{', p)) { d++; p += 3; continue; }
      if (t.startsWith('}}}', p)) {
        d--;
        if (d === 0) { acc.push(t.slice(0, p)); return { inner: acc.join('\n').slice(3), end: k, after: t.slice(p + 3) }; }
        p += 3; continue;
      }
      p++;
    }
    acc.push(t);
  }
  return null;
}

function blocks(lines, S, mode) {
  // 인용문·접기·틀이 끝없이 겹친 글에서 멈추지 않게 겹침 깊이 제한
  if (S.nest > 24) return [lines.map(l => wesc(l.t)).join('<br>')];
  S.nest++;
  try { return blocksInner(lines, S, mode); } finally { S.nest--; }
}
function blocksInner(lines, S, mode) {
  lines = lines.slice();
  const parts = [];
  let para = [];
  const flush = () => {
    while (para.length && !para[0].trim()) para.shift();
    while (para.length && !para[para.length - 1].trim()) para.pop();
    if (para.length) parts.push(`<div class="wk-p">${para.map(l => inl(l, S)).join('<br>')}</div>`);
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const L = lines[i], t = L.t, tt = t.trim();
    if (S.budget-- < 0) { para.push(t); continue; }
    if (t.startsWith('##')) continue; // 주석
    if (tt.startsWith('{{{')) {
      const lead = t.indexOf('{{{');
      if (findBraceEnd(t, lead) < 0) {
        const c = collectBrace(lines, i, lead);
        if (c) {
          flush();
          parts.push(braceBlock(c.inner, S));
          if (c.after.trim()) { lines[c.end] = { t: c.after, n: lines[c.end].n }; i = c.end - 1; } else i = c.end;
          continue;
        }
      }
    }
    if (mode.top) {
      const h = headMatch(t);
      if (h) {
        flush();
        parts.push({ head: true, level: h.level, folded: h.folded, html: inl(h.text, S), line: mode.src ? L.n : -1 });
        if (mode.src) S.sections.push({ line: L.n, level: h.level });
        continue;
      }
    }
    if (/^-{4,9}\s*$/.test(t)) { flush(); parts.push('<hr class="wk-hr">'); continue; }
    if (/^\s*\[(목차|tableofcontents|각주|footnote|clearfix)\]\s*$/i.test(t)) { flush(); parts.push(inl(tt, S)); continue; }
    const im = /^\s*\[include\((.*)\)\]\s*$/i.exec(t);
    if (im) { flush(); parts.push(...includeParts(im[1], S, mode)); continue; }
    // 표
    if (tt.startsWith('||') || /^\|[^|]+\|.*\|\|$/.test(tt)) {
      flush();
      const rows = [];
      let j = i;
      while (j < lines.length) {
        const first = lines[j].t.trim();
        if (!(first.startsWith('||') || (!rows.length && /^\|[^|]+\|/.test(first)))) break;
        let acc = first, k = j;
        while (!acc.trimEnd().endsWith('||') && k + 1 < lines.length && !lines[k + 1].t.trim().startsWith('||')) { k++; acc += '\n' + lines[k].t; }
        rows.push(acc.trimEnd());
        j = k + 1;
      }
      parts.push(tableHtml(rows, S));
      i = j - 1;
      continue;
    }
    // 목록
    if (LIST_RE.test(t) && !(/^\d/.test(t) && !/^\d{1,2}\.\s/.test(t))) {
      flush();
      const items = [];
      let j = i;
      while (j < lines.length) {
        const m = LIST_RE.exec(lines[j].t);
        if (m) {
          const sp = m[1].replace(/\t/g, '  ').length;
          const mk = m[2];
          const type = mk === '*' ? 'ul' : /^\d/.test(mk) ? 'ol-1' : 'ol-' + mk[0];
          const start = m[3] ? +m[3].slice(1) : (/^\d/.test(mk) ? parseInt(mk, 10) : 1);
          items.push({ depth: Math.max(1, sp), type, start, lines: [m[4] || ''] });
          j++;
          continue;
        }
        if (items.length && /^[ \t]+\S/.test(lines[j].t) && !lines[j].t.trim().startsWith('||')) { items[items.length - 1].lines.push(lines[j].t.trim()); j++; continue; }
        break;
      }
      // 내용 없는 항목(" * "만 쓴 줄, 틀에서 안 채운 자리)은 빈 점으로 보이지 않게 뺌
      const kept = items.filter(it => it.lines.some(l => l.trim()));
      if (kept.length) parts.push(listHtml(kept, S));
      i = j - 1;
      continue;
    }
    // 인용문
    if (t.startsWith('>')) {
      flush();
      const inner = [];
      let j = i;
      while (j < lines.length && lines[j].t.startsWith('>')) { inner.push({ t: lines[j].t.replace(/^>\s?/, ''), n: -1 }); j++; }
      if (inner.some(l => l.t.replace(/[>\s]/g, ''))) parts.push(`<blockquote class="wk-quote">${blocks(inner, S, { top: false }).filter(p => typeof p === 'string').join('')}</blockquote>`);
      i = j - 1;
      continue;
    }
    // 들여쓰기 (줄 앞 공백)
    if (/^[ \t]+\S/.test(t)) {
      flush();
      const grp = [];
      let j = i;
      while (j < lines.length && /^[ \t]+\S/.test(lines[j].t) && !LIST_RE.test(lines[j].t) && !lines[j].t.trim().startsWith('||')) { grp.push(lines[j].t); j++; }
      if (!grp.length) { para.push(t); continue; }
      const cut = Math.min(...grp.map(x => /^[ \t]*/.exec(x)[0].length));
      parts.push(`<div class="wk-indent">${blocks(grp.map(x => ({ t: x.slice(cut), n: -1 })), S, { top: false }).filter(p => typeof p === 'string').join('')}</div>`);
      i = j - 1;
      continue;
    }
    para.push(t);
  }
  flush();
  return parts;
}

function braceBlock(inner, S) {
  const nl = inner.indexOf('\n');
  const head = nl < 0 ? inner : inner.slice(0, nl);
  const body = (nl < 0 ? '' : inner.slice(nl + 1)).replace(/\n$/, '');
  const rest = (first) => (first ? first + (nl >= 0 ? '\n' + body : '') : body);
  let m;
  if ((m = /^#!folding(?:\s+(.*))?$/i.exec(head))) {
    const title = (m[1] || '').trim();
    return `<details class="wk-fold"><summary>${title ? inl(title, S) : '[ 펼치기 · 접기 ]'}</summary><div class="wk-fold-body">${nested(body, S)}</div></details>`;
  }
  if ((m = /^#!wiki(.*)$/i.exec(head))) {
    const sm = /(?:^|\s)style\s*=\s*"([^"]*)"/i.exec(m[1]);
    const css = safeCss(sm ? sm[1] : '');
    return `<div class="wk-box"${css ? ` style="${wesc(css)}"` : ''}>${nested(body, S)}</div>`;
  }
  if ((m = /^#!syntax(?:\s+(\S+))?/i.exec(head))) return `<pre class="wk-pre"${m[1] ? ` data-lang="${wesc(m[1])}"` : ''}><code>${wesc(body)}</code></pre>`;
  if (/^#!html/i.test(head)) return `<pre class="wk-pre"><code>${wesc(body)}</code></pre>`;
  if ((m = /^([+-][1-5])(?:\s(.*))?$/.exec(head))) return `<div style="font-size:${SIZES[m[1]]}">${nested(rest(m[2]), S)}</div>`;
  if ((m = /^(#[^\s,]+(?:,#?[^\s,]+)?)(?:\s(.*))?$/.exec(head)) && !head.startsWith('#!')) {
    const p = colorPair(m[1]);
    if (p) { const pt = paint(null, p); return `<div class="${pt.cls}" style="${pt.st}">${nested(rest(m[2]), S)}</div>`; }
  }
  return `<pre class="wk-pre"><code>${wesc(head.trim() ? inner.replace(/\n$/, '') : body)}</code></pre>`;
}

function braceInline(c, S) {
  let m;
  if ((m = /^([+-][1-5])\s([\s\S]*)$/.exec(c))) return `<span style="font-size:${SIZES[m[1]]}">${inl(m[2], S)}</span>`;
  if (!c.startsWith('#!') && (m = /^(#[^\s,]+(?:,#?[^\s,]+)?)\s([\s\S]*)$/.exec(c))) {
    const p = colorPair(m[1]);
    if (p) { const pt = paint(null, p); return `<span class="${pt.cls}" style="${pt.st}">${inl(m[2], S)}</span>`; }
  }
  if ((m = /^#!folding\s+([\s\S]*)$/i.exec(c))) return `<details class="wk-fold"><summary>[ 펼치기 · 접기 ]</summary><div class="wk-fold-body">${inl(m[1], S)}</div></details>`;
  return `<code class="wk-code">${wesc(c)}</code>`;
}

function inl(s, S) {
  if (S.inest > 40) return autoLink(s);
  S.inest++;
  try { return inlInner(s, S); } finally { S.inest--; }
}
function inlInner(s, S) {
  let out = '', buf = '', i = 0;
  const n = s.length;
  const flush = () => { if (buf) { out += autoLink(buf); buf = ''; } };
  while (i < n) {
    const c = s[i];
    if (c === '\\' && i + 1 < n) { flush(); out += wesc(s[i + 1]); i += 2; continue; }
    if (c === 'h') {
      URL_Y.lastIndex = i;
      const um = URL_Y.exec(s);
      if (um) { buf += um[0]; i += um[0].length; continue; }
    }
    if (c === '{' && s.startsWith('{{{', i)) {
      const e = findBraceEnd(s, i);
      if (e >= 0) { flush(); out += braceInline(s.slice(i + 3, e), S); i = e + 3; continue; }
    }
    if (c === '[') {
      if (s[i + 1] === '[') {
        const e = findClose(s, i + 2, '[[', ']]');
        if (e >= 0) { flush(); out += linkHtml(s.slice(i + 2, e), S); i = e + 2; continue; }
      } else if (s[i + 1] === '*') {
        const e = findBracket(s, i + 1);
        if (e >= 0 && !S.inFn) { flush(); out += footnote(s.slice(i + 2, e), S); i = e + 1; continue; }
      } else {
        MACRO_Y.lastIndex = i;
        const m = MACRO_Y.exec(s);
        if (m) { const h = macro(m[1], m[2], S); if (h != null) { flush(); out += h; i += m[0].length; continue; } }
      }
    }
    let hit = false;
    for (const [tok, tag] of FMT) {
      if (c !== tok[0] || !s.startsWith(tok, i)) continue;
      if (tok === '--' && (s[i + 2] === '-' || s[i + 2] === '>' || s[i - 1] === '-' || s[i - 1] === '<')) continue;
      const j = findFmtEnd(s, i + tok.length, tok);
      if (j > i + tok.length) {
        flush();
        const inner = inl(s.slice(i + tok.length, j), S);
        out += tag === 'bi' ? `<b><i>${inner}</i></b>` : tag === 's' ? `<del>${inner}</del>` : `<${tag}>${inner}</${tag}>`;
        i = j + tok.length;
        hit = true;
        break;
      }
    }
    if (hit) continue;
    buf += c;
    i++;
  }
  flush();
  return out;
}
function findFmtEnd(s, from, tok) {
  let j = s.indexOf(tok, from), guard = 0;
  while (j >= 0) {
    if (++guard > 500) return -1; // 따옴표·하이픈이 끝없이 이어진 이상한 글에서 멈추지 않게
    if (tok === "''" && s.startsWith("'''", j)) { j = s.indexOf(tok, j + 3); continue; }
    if (tok === '--' && (s[j + 2] === '-' || s[j + 2] === '>' || s[j - 1] === '-')) { j = s.indexOf(tok, j + 2); continue; }
    return j;
  }
  return -1;
}
function autoLink(raw) {
  let out = '', last = 0;
  const re = /https?:\/\/[^\s<>"'`\[\]{}|\\^]+/g;
  let m;
  while ((m = re.exec(raw))) {
    const url = m[0].replace(/[.,!?;:)]+$/, '');
    out += wesc(raw.slice(last, m.index)) + `<a class="wk-ext" href="${wesc(url)}" target="_blank" rel="noopener noreferrer">${wesc(url)}</a>`;
    last = m.index + url.length;
    re.lastIndex = last;
  }
  return out + wesc(raw.slice(last));
}

function linkHtml(inner, S) {
  const pi = findPipe(inner);
  let target = (pi < 0 ? inner : inner.slice(0, pi)).trim();
  const text = pi < 0 ? null : inner.slice(pi + 1);
  if (/^분류:/.test(target)) {
    const c = normTitle(target.slice(3).replace(/#blur$/i, ''));
    if (c && !titleError('분류:' + c)) S.cats.push(c);
    return '';
  }
  let force = false;
  if (target.startsWith(':')) { target = target.slice(1); force = true; }
  if (!force && /^파일:/.test(target)) return imageHtml(target.slice(3).trim(), text);
  if (/^(https?:\/\/|mailto:)/i.test(target)) {
    if (/[\s"'<>]/.test(target)) return wesc('[[' + inner + ']]');
    return `<a class="wk-ext" href="${wesc(target)}" target="_blank" rel="noopener noreferrer">${text != null ? inl(text, S) : wesc(target)}</a>`;
  }
  let anchor = '';
  const hi = target.indexOf('#');
  if (hi >= 0) { anchor = target.slice(hi + 1).trim(); target = target.slice(0, hi); }
  const cur = normTitle(S.o.cur || '');
  let t = target.trim();
  if (t === '..' || t.startsWith('../')) {
    let base = cur;
    while (t === '..' || t.startsWith('../')) { base = parentTitle(base); t = t === '..' ? '' : t.slice(3); }
    t = base ? base + (t ? '/' + t : '') : t;
  } else if (t.startsWith('/')) t = cur + t;
  t = normTitle(t);
  const label = text != null ? inl(text, S) : wesc(inner.trim().replace(/^:/, ''));
  if (!t || t === cur) {
    if (!anchor) return t ? `<strong class="wk-self">${label}</strong>` : label;
    return `<a class="wk-link" href="#" data-goto="${wesc(anchor)}">${label}</a>`;
  }
  if (titleError(t)) return label;
  S.links.add(t);
  const ok = S.o.exists(t);
  return `<a class="wk-link${ok ? '' : ' wk-red'}" href="#wiki/w/${encodeURIComponent(t)}" data-wl="${wesc(t)}"${anchor ? ` data-wa="${wesc(anchor)}"` : ''} title="${wesc(t)}${ok ? '' : ' (아직 없는 문서)'}">${label}</a>`;
}

function imageHtml(src, opt) {
  const o = {};
  String(opt ?? '').split('&').forEach(p => { const k = p.indexOf('='); if (k > 0) o[p.slice(0, k).trim().toLowerCase()] = p.slice(k + 1).trim(); });
  const kk = /^kkimg:([\w-]{1,80})$/.exec(src); // 앱 DB에 저장한 사진 (화면에서 실제 사진으로 채움)
  if (!kk && !/^https:\/\/[^\s"'<>\\]+$/i.test(src)) return `<span class="wk-red">[파일: ${wesc(src)}]</span>`;
  const w = safeLen(o.width), h = safeLen(o.height);
  const al = /^(left|center|right)$/.test(o.align || '') ? o.align : '';
  let st = '';
  if (w) st += `width:${w};`;
  if (h) st += `height:${h};object-fit:contain;`;
  const bg = colorPair(o.bgcolor);
  if (bg) st += `background:${bg[0]};`;
  const r = safeLen(o['border-radius'] || o.radius);
  if (r) st += `border-radius:${r};`;
  const srcAttr = kk ? `src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" data-kkimg="${kk[1]}" data-kkorig="${wesc(src)}"` : `src="${wesc(src)}"`;
  return `<span class="wk-imgbox${al ? ' wk-al-' + al : ''}"><img class="wk-img" ${srcAttr} alt="" loading="lazy" referrerpolicy="no-referrer"${st ? ` style="${st}"` : ''}></span>`;
}

function footnote(c, S) {
  let label = '', body = c;
  if (c && !/^\s/.test(c)) { const sp = c.search(/\s/); label = sp < 0 ? c : c.slice(0, sp); body = sp < 0 ? '' : c.slice(sp + 1); }
  body = body.trim();
  let f;
  if (label && !body && S.fnLabels[label]) f = S.fnLabels[label];
  else {
    S.inFn = true;
    const html = inl(body, S);
    S.inFn = false;
    const num = S.fns.length + 1;
    f = { num, label, html, id: S.idp + 'fn' + num };
    S.fns.push(f);
    if (label) S.fnLabels[label] = f;
  }
  return `<sup class="wk-fn-ref"><a href="#" data-fn="${f.id}" title="${wesc(stripTags(f.html).slice(0, 200))}">[${wesc(label || f.num)}]</a></sup>`;
}
function fnList(S) {
  const list = S.fns.slice(S.fnFlushed);
  S.fnFlushed = S.fns.length;
  if (!list.length) return '';
  return `<div class="wk-fns">${list.map(f => `<div class="wk-fn" data-fn-id="${f.id}"><a href="#" class="wk-fn-back" data-fnback="${f.id}">[${wesc(f.label || f.num)}]</a> <span class="wk-fn-body">${f.html}</span></div>`).join('')}</div>`;
}

function includeParts(argStr, S, mode) {
  const args = splitArgs(argStr);
  const title = normTitle(args.shift() || '');
  if (!title) return [];
  const params = {};
  args.forEach(a => { const k = a.indexOf('='); if (k > 0) params[a.slice(0, k).trim()] = a.slice(k + 1).trim(); });
  S.includes.add(title);
  if (S.incStack.includes(title) || S.incStack.length > 5) return [`<span class="wk-err">[틀 반복: ${wesc(title)}]</span>`];
  const tx = S.o.getText(title);
  if (tx == null) return [`<a class="wk-link wk-red" href="#wiki/w/${encodeURIComponent(title)}" data-wl="${wesc(title)}">[${wesc(title)}]</a>`];
  let body = String(tx).replace(/\r\n?/g, '\n').replace(/@([^@=\s]{1,40})(?:=([^@\n]*))?@/g, (m, k, d) => params[k] != null ? params[k] : (d != null ? d : ''));
  body = body.replace(/^#(?:redirect|넘겨주기)\s.*\n?/i, '');
  S.incStack.push(title);
  const parts = blocks(body.split('\n').map(t => ({ t, n: -1 })), S, { top: mode.top, src: false });
  S.incStack.pop();
  return parts;
}

function macro(name, arg, S) {
  const k = name.toLowerCase();
  const hasArg = arg != null;
  switch (k) {
    case 'br': return '<br>';
    case 'clearfix': return '<div class="wk-clear"></div>';
    case '목차': case 'tableofcontents': S.hasToc = true; return TOC_MARK;
    case '각주': case 'footnote': return fnList(S);
    case 'date': case 'datetime': return wesc(fmtDateTime(S.o.now));
    case 'pagecount': case '문서수': return String(S.o.pageCount());
    case 'age': {
      const d = parseYmd(arg);
      if (!d) return hasArg ? '<span class="wk-err">[age: 날짜는 YYYY-MM-DD]</span>' : null;
      const now = S.o.now;
      let a = now.getFullYear() - d.getFullYear();
      if (now.getMonth() < d.getMonth() || (now.getMonth() === d.getMonth() && now.getDate() < d.getDate())) a--;
      return String(a);
    }
    case 'dday': {
      const d = parseYmd(arg);
      if (!d) return hasArg ? '<span class="wk-err">[dday: 날짜는 YYYY-MM-DD]</span>' : null;
      const now = S.o.now, today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      return String(Math.round((today - d) / 86400000));
    }
    case 'youtube': {
      if (!hasArg) return null;
      const { o, pos } = namedArgs(splitArgs(arg));
      const id = ytId(pos[0]);
      if (!id) return '<span class="wk-err">[youtube: 영상 주소나 ID를 확인해주세요]</span>';
      const q = [];
      if (/^\d{1,6}$/.test(o.start || '')) q.push('start=' + o.start);
      if (/^\d{1,6}$/.test(o.end || '')) q.push('end=' + o.end);
      const w = safeLen(o.width);
      return `<span class="wk-yt"${w ? ` style="max-width:${w}"` : ''}><iframe src="https://www.youtube-nocookie.com/embed/${id}${q.length ? '?' + q.join('&amp;') : ''}" title="YouTube 영상" loading="lazy" allow="accelerometer; encrypted-media; gyroscope; picture-in-picture; fullscreen" allowfullscreen></iframe></span>`;
    }
    case 'ruby': {
      if (!hasArg) return null;
      const { o, pos } = namedArgs(splitArgs(arg));
      return `<ruby>${inl(pos[0] || '', S)}<rp>(</rp><rt>${wesc(o.ruby || '')}</rt><rp>)</rp></ruby>`;
    }
    case 'anchor': return hasArg ? `<a class="wk-anchor" data-anchor="${wesc(arg.trim())}"></a>` : null;
    case 'include': return hasArg ? includeParts(arg, S, { top: false }).filter(p => typeof p === 'string').join('') : null;
  }
  if (S.o.macro) {
    const r = S.o.macro(name, hasArg ? arg : null, S.o.cur, (x) => inl(x, S), (t) => { S.links.add(t); });
    if (r != null) return r;
  }
  return null;
}

function listHtml(items, S) {
  let html = '';
  const stack = [];
  const openList = it => {
    const ol = it.type !== 'ul';
    const typ = ol ? it.type.slice(3) : '';
    stack.push({ depth: it.depth, type: it.type, tag: ol ? 'ol' : 'ul' });
    html += `<${ol ? 'ol' : 'ul'} class="wk-list"${typ && typ !== '1' ? ` type="${typ}"` : ''}${ol && it.start > 1 ? ` start="${it.start}"` : ''}>`;
  };
  const closeTop = () => { const s = stack.pop(); html += `</li></${s.tag}>`; };
  for (const it of items) {
    while (stack.length && stack[stack.length - 1].depth > it.depth) closeTop();
    if (stack.length && stack[stack.length - 1].depth === it.depth && stack[stack.length - 1].type !== it.type) closeTop();
    const body = it.lines.map(l => inl(l, S)).join('<br>');
    if (!stack.length || stack[stack.length - 1].depth < it.depth) { openList(it); html += `<li>${body}`; }
    else html += `</li><li>${body}`;
  }
  while (stack.length) closeTop();
  return html;
}

function splitCells(s) {
  const out = [];
  let cur = '', p = 0;
  while (p < s.length) {
    if (s.startsWith('{{{', p)) { const e = findBraceEnd(s, p); if (e >= 0) { cur += s.slice(p, e + 3); p = e + 3; continue; } }
    if (s.startsWith('[[', p)) { const e = findClose(s, p + 2, '[[', ']]'); if (e >= 0) { cur += s.slice(p, e + 2); p = e + 2; continue; } }
    if (s[p] === '\\' && p + 1 < s.length) { cur += s.slice(p, p + 2); p += 2; continue; }
    if (s.startsWith('||', p)) { out.push(cur); cur = ''; p += 2; continue; }
    cur += s[p++];
  }
  out.push(cur);
  return out;
}

function cellOpt(o, cell, row, T) {
  let m;
  if ((m = /^-(\d{1,2})$/.exec(o))) { cell.colspan = Math.max(1, +m[1]); return true; }
  if ((m = /^([\^v]?)\|(\d{1,2})$/.exec(o))) { cell.rowspan = Math.max(1, +m[2]); cell.valign = m[1] === '^' ? 'top' : m[1] === 'v' ? 'bottom' : ''; return true; }
  if (o === '(') { cell.align = 'left'; return true; }
  if (o === ':') { cell.align = 'center'; return true; }
  if (o === ')') { cell.align = 'right'; return true; }
  if (o === 'nopad') { cell.nopad = true; return true; }
  if (o.startsWith('#')) { const p = colorPair(o); if (p) { cell.bg = p; return true; } return false; }
  if ((m = /^([a-z]+)\s*=\s*(.+)$/i.exec(o))) {
    const k = m[1].toLowerCase(), v = m[2].trim().replace(/^['"]|['"]$/g, '');
    const set = (obj, key, val) => { if (!val) return false; obj[key] = val; return true; };
    switch (k) {
      case 'bgcolor': return set(cell, 'bg', colorPair(v));
      case 'color': return set(cell, 'color', colorPair(v));
      case 'width': return set(cell, 'width', safeLen(v));
      case 'height': return set(cell, 'height', safeLen(v));
      case 'rowbgcolor': return set(row, 'bg', colorPair(v));
      case 'rowcolor': return set(row, 'color', colorPair(v));
      case 'colbgcolor': return set(cell, 'colbg', colorPair(v));
      case 'colcolor': return set(cell, 'colcolor', colorPair(v));
      case 'tablewidth': return set(T, 'width', safeLen(v));
      case 'tablealign': return /^(left|center|right)$/.test(v) ? set(T, 'align', v) : false;
      case 'tablebgcolor': return set(T, 'bg', colorPair(v));
      case 'tablecolor': return set(T, 'color', colorPair(v));
      case 'tablebordercolor': return set(T, 'border', colorPair(v));
    }
  }
  return false;
}

function tableHtml(rows, S) {
  const T = {};
  let caption = '';
  const colBg = [], colColor = [], occ = [];
  let body = '';
  rows.forEach((rowText, r) => {
    let row = rowText;
    if (r === 0 && !row.startsWith('||')) {
      const m = /^\|([^|]*)\|/.exec(row);
      if (m) { caption = m[1]; row = '||' + row.slice(m[0].length); }
    }
    const inner = row.replace(/^\|\|/, '').replace(/\|\|\s*$/, '');
    const cells = splitCells(inner);
    const rowSt = {};
    let tds = '', span = 1, c = 0;
    occ[r] = occ[r] || [];
    for (const raw of cells) {
      if (raw === '') { span++; continue; }
      const cell = { colspan: span, rowspan: 1, align: '', valign: '' };
      span = 1;
      let s = raw.replace(/^[ \t]+(?=<)/, '');
      let any = false;
      for (let guard = 0; guard < 12; guard++) {
        const m = /^<([^<>\n]{1,80})>/.exec(s);
        if (!m || !cellOpt(m[1].trim(), cell, rowSt, T)) break;
        s = s.slice(m[0].length);
        any = true;
      }
      if (!any) s = raw;
      if (!cell.align) {
        const L = /^[ \t]/.test(s), R = /[ \t]$/.test(s);
        cell.align = L && R ? 'center' : L ? 'right' : '';
      }
      while (occ[r][c]) c++;
      for (let rr = r; rr < r + cell.rowspan; rr++) { occ[rr] = occ[rr] || []; for (let cc = c; cc < c + cell.colspan; cc++) occ[rr][cc] = true; }
      if (cell.colbg) colBg[c] = cell.colbg;
      if (cell.colcolor) colColor[c] = cell.colcolor;
      const pt = paint(cell.bg || (!rowSt.bg ? colBg[c] : null), cell.color || colColor[c] || null);
      const st = [pt.st, cell.align ? `text-align:${cell.align}` : '', cell.valign ? `vertical-align:${cell.valign}` : '',
        cell.width ? `width:${cell.width}` : '', cell.height ? `height:${cell.height}` : '', cell.nopad ? 'padding:0' : ''].filter(Boolean).join(';');
      tds += `<td${cell.colspan > 1 ? ` colspan="${cell.colspan}"` : ''}${cell.rowspan > 1 ? ` rowspan="${cell.rowspan}"` : ''}${pt.cls ? ` class="${pt.cls}"` : ''}${st ? ` style="${st}"` : ''}>${nested(s.trim(), S)}</td>`;
      c += cell.colspan;
    }
    const rp = paint(rowSt.bg || null, rowSt.color || null);
    body += `<tr${rp.cls ? ` class="${rp.cls}" style="${rp.st}"` : ''}>${tds}</tr>`;
  });
  const tp = paint(T.bg || null, T.color || null);
  const cls = ['wk-table', tp.cls, T.border ? 'wk-bd' : ''].filter(Boolean).join(' ');
  const st = [T.width ? `width:${T.width}` : '', tp.st, T.border ? `--wkbr:${T.border[0]};--wkbrd:${T.border[1]}` : ''].filter(Boolean).join(';');
  return `<div class="wk-table-wrap${T.align ? ' wk-tal-' + T.align : ''}"><table class="${cls}"${st ? ` style="${st}"` : ''}>${caption ? `<caption>${inl(caption, S)}</caption>` : ''}<tbody>${body}</tbody></table></div>`;
}

function finalize(parts, S) {
  const heads = parts.filter(p => typeof p === 'object' && p.head);
  if (heads.length >= 2 && !S.hasToc) { const k = parts.findIndex(p => typeof p === 'object'); parts.splice(k, 0, TOC_MARK); }
  const base = heads.length ? Math.min(...heads.map(h => h.level)) : 1;
  const cnt = [0, 0, 0, 0, 0, 0, 0, 0];
  let prev = 0, editIdx = 0;
  heads.forEach(h => {
    let d = h.level - base + 1;
    if (d > prev + 1) d = prev + 1;
    prev = d;
    h.depth = d;
    cnt[d]++;
    for (let x = d + 1; x < cnt.length; x++) cnt[x] = 0;
    h.num = cnt.slice(1, d + 1).join('.');
    h.plain = stripTags(h.html).trim();
    if (h.line >= 0) h.edit = editIdx++;
  });
  const toc = heads.length ? `<div class="wk-toc"><div class="wk-toc-title">목차</div>${heads.map(h => `<div class="wk-toc-item" style="padding-left:${((h.depth - 1) * 1.1).toFixed(1)}em"><a href="#" data-goto="s-${h.num}">${h.num}.</a> ${wesc(h.plain)}</div>`).join('')}</div>` : '';
  let html = '';
  const open = [];
  for (const p of parts) {
    if (typeof p === 'string') { html += p; continue; }
    while (open.length && open[open.length - 1] >= p.depth) { html += '</div>'; open.pop(); }
    const tag = 'h' + Math.min(p.depth + 1, 6);
    html += `<${tag} class="wk-h wk-d${p.depth}${p.folded ? ' is-folded' : ''}" data-sec="${p.num}" data-htext="${wesc(p.plain)}"><a href="#" class="wk-hnum" data-goto="toc">${p.num}.</a> <span class="wk-htext">${p.html}</span>${S.o.editable && p.edit != null ? `<a href="#" class="wk-sec-edit" data-sec-edit="${p.edit}">[편집]</a>` : ''}</${tag}>`;
    html += `<div class="wk-sec${p.folded ? ' is-folded' : ''}">`;
    open.push(p.depth);
  }
  html += '</div>'.repeat(open.length);
  html = html.split(TOC_MARK).join(toc);
  html += fnList(S);
  return { html, headings: heads.map(h => ({ num: h.num, text: h.plain, depth: h.depth, line: h.line })) };
}

// 문단 편집: idx번째 문단(하위 문단 포함)의 줄 범위 [start, end)
export function sectionRange(text, idx) {
  const src = String(text ?? '').replace(/\r\n?/g, '\n');
  const secs = parseWiki(src, {}).sections;
  const s = secs[idx];
  if (!s) return null;
  let end = src.split('\n').length;
  for (let k = idx + 1; k < secs.length; k++) if (secs[k].level <= s.level) { end = secs[k].line; break; }
  return { start: s.line, end };
}

// ── 비교 (줄 단위) ──────────────────────────────────────────────────
export function diffLines(a, b) {
  const A = String(a ?? '').replace(/\r\n?/g, '\n').split('\n'), B = String(b ?? '').replace(/\r\n?/g, '\n').split('\n');
  const nA = A.length, nB = B.length;
  let p = 0;
  while (p < nA && p < nB && A[p] === B[p]) p++;
  let q = 0;
  while (q < nA - p && q < nB - p && A[nA - 1 - q] === B[nB - 1 - q]) q++;
  const ops = [];
  for (let k = 0; k < p; k++) ops.push({ t: '=', s: A[k], a: k, b: k });
  const a2 = A.slice(p, nA - q), b2 = B.slice(p, nB - q);
  const n = a2.length, m = b2.length;
  if (n && m && n * m <= 4e6) {
    const W = m + 1, L = new Uint16Array((n + 1) * W);
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
      L[i * W + j] = a2[i] === b2[j] ? L[(i + 1) * W + j + 1] + 1 : Math.max(L[(i + 1) * W + j], L[i * W + j + 1]);
    }
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (a2[i] === b2[j]) { ops.push({ t: '=', s: a2[i], a: p + i, b: p + j }); i++; j++; }
      else if (L[(i + 1) * W + j] >= L[i * W + j + 1]) { ops.push({ t: '-', s: a2[i], a: p + i }); i++; }
      else { ops.push({ t: '+', s: b2[j], b: p + j }); j++; }
    }
    for (; i < n; i++) ops.push({ t: '-', s: a2[i], a: p + i });
    for (; j < m; j++) ops.push({ t: '+', s: b2[j], b: p + j });
  } else {
    a2.forEach((s, i) => ops.push({ t: '-', s, a: p + i }));
    b2.forEach((s, j) => ops.push({ t: '+', s, b: p + j }));
  }
  for (let k = 0; k < q; k++) ops.push({ t: '=', s: A[nA - q + k], a: nA - q + k, b: nB - q + k });
  return ops;
}
function inlineMark(x, y, side) {
  const X = [...x], Y = [...y];
  let p = 0;
  while (p < X.length && p < Y.length && X[p] === Y[p]) p++;
  let q = 0;
  while (q < X.length - p && q < Y.length - p && X[X.length - 1 - q] === Y[Y.length - 1 - q]) q++;
  const s = side === 'del' ? X : Y;
  const mid = s.slice(p, s.length - q).join('');
  return wesc(s.slice(0, p).join('')) + (mid ? `<mark>${wesc(mid)}</mark>` : '') + wesc(s.slice(s.length - q).join(''));
}
export function diffStats(ops) {
  return { add: ops.filter(o => o.t === '+').length, del: ops.filter(o => o.t === '-').length };
}
export function diffHtml(ops, ctx = 3) {
  if (!ops.some(o => o.t !== '=')) return '<div class="wk-diff-same">바뀐 내용이 없어요.</div>';
  const show = new Array(ops.length).fill(false);
  ops.forEach((o, k) => { if (o.t !== '=') for (let x = Math.max(0, k - ctx); x <= Math.min(ops.length - 1, k + ctx); x++) show[x] = true; });
  const row = (a, b, sign, content, cls) => `<tr class="${cls}"><td class="wk-dn">${a}</td><td class="wk-dn">${b}</td><td class="wk-dl"><span class="wk-dsg">${sign}</span>${content || '&nbsp;'}</td></tr>`;
  let html = '<div class="wk-diff-wrap"><table class="wk-diff">', k = 0, gap = false;
  while (k < ops.length) {
    if (!show[k]) { if (!gap) { html += '<tr class="wk-dgap"><td colspan="3">⋯</td></tr>'; gap = true; } k++; continue; }
    gap = false;
    const o = ops[k];
    if (o.t === '=') { html += row(o.a + 1, o.b + 1, '', wesc(o.s), ''); k++; continue; }
    const dels = [], adds = [];
    while (k < ops.length && ops[k].t === '-') dels.push(ops[k++]);
    while (k < ops.length && ops[k].t === '+') adds.push(ops[k++]);
    dels.forEach((d, x) => { const pr = adds[x]; html += row(d.a + 1, '', '−', pr ? inlineMark(d.s, pr.s, 'del') : wesc(d.s), 'wk-ddel'); });
    adds.forEach((a2, x) => { const pr = dels[x]; html += row('', a2.b + 1, '+', pr ? inlineMark(pr.s, a2.s, 'ins') : wesc(a2.s), 'wk-dins'); });
  }
  return html + '</table></div>';
}

// ── 검색·목록용 ─────────────────────────────────────────────────────
// 문법 기호를 걷어낸 대략적인 본문 (검색 미리보기용)
export function wikiPlain(text) {
  return String(text ?? '')
    .replace(/^##.*$/gm, '')
    .replace(/^#(?:redirect|넘겨주기)\s.*$/gim, '')
    .replace(/\{\{\{#!(?:folding|wiki|syntax|html)[^\n]*/gi, '')
    .replace(/\{\{\{(?:[+-][1-5]|#[^\s{}]+)\s/g, '')
    .replace(/\{\{\{|\}\}\}/g, '')
    .replace(/\[\*[^\s\]]*(?:\s[^\]]*)?\]/g, '')
    .replace(/\[\[(?:분류|파일):[^\]]*\]\]/g, '')
    .replace(/\[\[[^\]|]*\|([^\]]*)\]\]/g, '$1')
    .replace(/\[\[([^\]]*)\]\]/g, '$1')
    .replace(/\[(?:include|youtube|anchor|age|dday|회원정보|벙|회원목록)\([^)\]]*\)\]/gi, '')
    .replace(/\[(?:목차|tableofcontents|각주|footnote|br|clearfix|date|datetime|pagecount|회원목록|문서수)\]/gi, ' ')
    .replace(/'''|''|__|~~|\^\^|,,/g, '')
    .replace(/^(=+)#?\s*(.+?)\s*#?\1\s*$/gm, '$2')
    .replace(/<[-|:()^v#\w=%.,]+>/g, '')
    .replace(/\|\|/g, ' ')
    .replace(/^[ \t]*(?:\*|\d{1,2}\.|>+)\s?/gm, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const CHO = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
// 초성만 뽑기 ("키쿠위키" → "ㅋㅋㅇㅋ") — 초성 검색용
export function chosung(s) {
  return [...String(s ?? '')].map(ch => { const c = ch.charCodeAt(0) - 0xac00; return c >= 0 && c < 11172 ? CHO[Math.floor(c / 588)] : ch; }).join('');
}
export function isChosungQuery(q) { return /^[ㄱ-ㅎ\s]+$/.test(q || ''); }
// 가나다 목록 머리글 (ㄱ, ㄴ, …, A~Z, 0~9, あ, 漢, 기타)
export function indexKey(title) {
  const t = String(title ?? '').replace(/^(키쿠위키|틀|분류|사용자):/, '');
  const ch = t[0] || '';
  const c = ch.charCodeAt(0) - 0xac00;
  if (c >= 0 && c < 11172) { const k = CHO[Math.floor(c / 588)]; return ({ 'ㄲ': 'ㄱ', 'ㄸ': 'ㄷ', 'ㅃ': 'ㅂ', 'ㅆ': 'ㅅ', 'ㅉ': 'ㅈ' })[k] || k; }
  if (/[ㄱ-ㅎ]/.test(ch)) return ch;
  if (/[a-z]/i.test(ch)) return ch.toUpperCase();
  if (/[0-9]/.test(ch)) return '0~9';
  if (/[぀-ヿ]/.test(ch)) return 'あ';
  if (/[一-鿿]/.test(ch)) return '漢';
  return '기타';
}
const KEY_ORDER = ['ㄱ', 'ㄴ', 'ㄷ', 'ㄹ', 'ㅁ', 'ㅂ', 'ㅅ', 'ㅇ', 'ㅈ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ', '0~9', 'あ', '漢', '기타'];
export function groupByIndex(titles) {
  const g = new Map();
  [...titles].sort((a, b) => a.localeCompare(b, 'ko')).forEach(t => { const k = indexKey(t); if (!g.has(k)) g.set(k, []); g.get(k).push(t); });
  return [...g.entries()].sort((a, b) => KEY_ORDER.indexOf(a[0]) - KEY_ORDER.indexOf(b[0]));
}
