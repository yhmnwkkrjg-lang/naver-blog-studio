/* 네이버 블로그 AI 스튜디오 — 화면 로직 (외부 라이브러리 없음) */
(function () {
  'use strict';

  var STORAGE_STATE = 'bs_state_v1';
  var STORAGE_SETTINGS = 'bs_settings_v1';

  var state = null;
  var settings = { provider: 'gemini', keys: { gemini: '', openai: '' }, models: { gemini: '', openai: '' } };
  var fileKey = false;
  var maxVisited = 1;
  var bgPhoto = null;        // { img: Image, name: string, dataUrl: string }  (새로고침하면 사라짐)
  var lastSavedDir = '';     // 마지막으로 저장한 saved_images 폴더 (예: saved_images/2026-12-11)

  // ------------------------------------------------------------------ helpers
  function $(id) { return document.getElementById(id); }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  }
  function esc(s) {
    return String(s === undefined || s === null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function toast(msg, isErr) {
    var t = $('toast');
    if (!t) return;
    t.textContent = msg;
    t.className = 'toast show' + (isErr ? ' err' : '');
    clearTimeout(t._timer);
    t._timer = setTimeout(function () { t.className = 'toast'; }, isErr ? 4200 : 2400);
  }
  function saveLater() {
    clearTimeout(saveLater._t);
    saveLater._t = setTimeout(saveState, 400);
  }
  function slug(s) {
    return String(s || 'image').replace(/[\\/:*?"<>|\n\r\t]/g, '').replace(/\s+/g, '_').slice(0, 28) || 'image';
  }
  function todayLabel() {
    var d = new Date();
    var mm = String(d.getMonth() + 1).padStart(2, '0');
    var dd = String(d.getDate()).padStart(2, '0');
    var hh = String(d.getHours()).padStart(2, '0');
    var mi = String(d.getMinutes()).padStart(2, '0');
    return d.getFullYear() + '. ' + mm + '. ' + dd + '. ' + hh + ':' + mi;
  }
  function debounce(fn, ms) {
    var t;
    return function () {
      clearTimeout(t);
      t = setTimeout(fn, ms);
    };
  }

  // ------------------------------------------------------------------ clipboard
  function fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    document.body.removeChild(ta);
    return ok;
  }
  function copyText(text, label) {
    text = String(text || '');
    if (!text.trim()) { toast('복사할 내용이 없습니다.', true); return; }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () {
        toast((label || '복사') + ' 완료');
      }).catch(function () {
        var ok = fallbackCopy(text);
        toast(ok ? (label || '복사') + ' 완료' : '복사에 실패했습니다. 직접 선택해 주세요.', !ok);
      });
    } else {
      var ok2 = fallbackCopy(text);
      toast(ok2 ? (label || '복사') + ' 완료' : '복사에 실패했습니다.', !ok2);
    }
  }
  function copyRich(html, plain, label) {
    if (navigator.clipboard && window.ClipboardItem) {
      var item = new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([plain], { type: 'text/plain' })
      });
      navigator.clipboard.write([item]).then(function () {
        toast((label || '서식 복사') + ' 완료');
      }).catch(function () {
        copyText(plain, '본문');
      });
    } else {
      copyText(plain, '본문');
    }
  }

  // ------------------------------------------------------------------ api
  function api(path, options) {
    return fetch(path, options).then(function (r) {
      return r.json().catch(function () {
        throw new Error('서버 응답을 읽지 못했습니다. 창을 새로고침해 주세요.');
      }).then(function (data) {
        if (!r.ok && !data.error) throw new Error('요청 실패 (' + r.status + ')');
        return data;
      });
    });
  }
  function apiGet(path) { return api(path, { method: 'GET' }); }
  function apiPost(path, body) {
    return api(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    });
  }
  function busy(btn, on, text) {
    if (!btn) return;
    if (on) {
      btn._html = btn.innerHTML;
      btn.disabled = true;
      btn.innerHTML = '<span class="spinner"></span>' + (text || ' 처리 중');
    } else {
      btn.disabled = false;
      if (btn._html) btn.innerHTML = btn._html;
    }
  }

  // ------------------------------------------------------------------ state
  function defaultState() {
    return {
      step: 1,
      topic: '', category: '정부지원금·복지', target: '40~60대', tone: '담백한 정보형',
      keywords: [], suggestions: [], counts: {}, competition: null, kwQuery: '',
      bench: null, useBench: false,
      ref: null, useRef: false, refUrl: '',
      direction: '', plans: [], planIndex: -1,
      titles: [], title: '',
      body: '', tags: [],
      image: storyImage(),
      author: '챨챨이',
      prompts: {}
    };
  }
  function storyImage() {
    return {
      kind: 'thumb', title: '', badge: '', sub: '', theme: 'green', size: 100,
      align: 'left', pattern: 'dots', watermark: '오늘의 지원금 연구소', cards: [],
      scrim: 65, prompt: '', promptEdited: false
    };
  }
  function loadState() {
    var base = defaultState();
    try {
      var raw = localStorage.getItem(STORAGE_STATE);
      if (raw) {
        var s = JSON.parse(raw);
        if (s && typeof s === 'object') {
          for (var k in base) {
            if (Object.prototype.hasOwnProperty.call(s, k) && s[k] !== null) base[k] = s[k];
          }
          if (!base.image || typeof base.image !== 'object') base.image = storyImage();
          if (!base.image.cards) base.image.cards = [];
          if (typeof base.image.promptEdited !== 'boolean') base.image.promptEdited = false;
        }
      }
    } catch (e) { /* 무시하고 기본값 */ }
    return base;
  }
  function saveState() {
    try { localStorage.setItem(STORAGE_STATE, JSON.stringify(state)); } catch (e) { /* 저장공간 부족 무시 */ }
  }
  function loadSettings() {
    try {
      var raw = localStorage.getItem(STORAGE_SETTINGS);
      if (!raw) return;
      var s = JSON.parse(raw);
      if (!s) return;
      if (s.provider) settings.provider = s.provider;
      if (s.keys) {
        settings.keys.gemini = s.keys.gemini || '';
        settings.keys.openai = s.keys.openai || '';
      }
      if (s.models) {
        settings.models.gemini = s.models.gemini || '';
        settings.models.openai = s.models.openai || '';
      }
    } catch (e) { /* 무시 */ }
  }
  function saveSettings() {
    try { localStorage.setItem(STORAGE_SETTINGS, JSON.stringify(settings)); } catch (e) { /* 무시 */ }
  }

  // ------------------------------------------------------------------ steps
  var STEP_HINTS = {
    1: '주제를 입력하고 다음을 누르세요.',
    2: '마음에 드는 기획안을 하나 고르세요.',
    3: '제목을 고르거나 직접 고쳐 쓰세요.',
    4: '원고를 쓰고 태그를 확인하세요.',
    5: '카드 이미지를 만들고 PNG로 저장하세요.',
    6: '복사해서 네이버 글쓰기에 붙여넣으면 끝입니다.'
  };

  function goStep(n) {
    n = Math.max(1, Math.min(6, n));
    state.step = n;
    maxVisited = Math.max(maxVisited, n);
    var panels = document.querySelectorAll('.panel');
    for (var i = 0; i < panels.length; i++) {
      panels[i].classList.toggle('active', Number(panels[i].getAttribute('data-panel')) === n);
    }
    updateStepper();
    $('stepHint').textContent = STEP_HINTS[n] || '';
    $('btnPrev').disabled = n === 1;
    $('btnNext').disabled = n === 6;
    $('btnNext').textContent = n === 5 ? '미리보기 →' : '다음 →';
    if (n === 5) { ensureImageDefaults(); drawMain(); }
    if (n === 6) renderPreview();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    saveLater();
  }

  function stepDone(n) {
    switch (n) {
      case 1: return !!state.topic.trim();
      case 2: return state.plans.length > 0 && state.planIndex >= 0;
      case 3: return !!state.title.trim();
      case 4: return countChars(state.body).excl >= 300;
      case 5: return true;
      default: return false;
    }
  }

  function updateStepper() {
    var steps = document.querySelectorAll('.step');
    for (var i = 0; i < steps.length; i++) {
      var n = Number(steps[i].getAttribute('data-step'));
      steps[i].classList.toggle('active', n === state.step);
      steps[i].classList.toggle('done', n !== state.step && stepDone(n));
    }
  }

  function next() {
    if (state.step === 1 && !state.topic.trim()) { toast('주제를 먼저 입력해 주세요.', true); $('inpTopic').focus(); return; }
    if (state.step === 2 && state.plans.length === 0) { toast('기획안을 먼저 만들어 주세요.', true); return; }
    if (state.step === 2 && state.planIndex < 0) { toast('기획안을 하나 골라 주세요.', true); return; }
    if (state.step === 3 && !state.title.trim()) { toast('제목을 고르거나 직접 입력해 주세요.', true); return; }
    if (state.step === 4 && countChars(state.body).excl < 300) { toast('원고를 먼저 써 주세요.', true); return; }
    goStep(state.step + 1);
  }

  // ------------------------------------------------------------------ AI 호출
  function currentPlan() {
    return (state.planIndex >= 0 && state.plans[state.planIndex]) ? state.plans[state.planIndex] : null;
  }
  function aiBody(action, extra) {
    var provider = settings.provider;
    var body = {
      action: action,
      provider: provider === 'none' ? 'none' : provider,
      apiKey: provider === 'none' ? '' : (settings.keys[provider] || ''),
      model: provider === 'none' ? '' : (settings.models[provider] || ''),
      topic: state.topic,
      category: state.category,
      target: state.target,
      tone: state.tone,
      keywords: state.keywords,
      direction: state.direction,
      plan: currentPlan(),
      title: state.title,
      body: state.body,
      benchmark: state.useBench ? state.bench : null,
      refStyle: (state.useRef && state.ref && state.ref.styleGuide) ? state.ref.styleGuide : null
    };
    if (extra) { for (var k in extra) { if (Object.prototype.hasOwnProperty.call(extra, k)) body[k] = extra[k]; } }
    return body;
  }
  function rememberPrompt(action, res) {
    if (res && res.prompt) state.prompts[action] = res.prompt;
  }
  function updateModeBadge(res) {
    var b = $('badgeMode');
    if (!b) return;
    var mode = (res && res.mode) || (settings.provider === 'none' ? 'template' : (settings.keys[settings.provider] || fileKey ? 'ai' : 'template'));
    if (mode === 'ai') {
      b.className = 'badge ai';
      b.textContent = 'AI 연결됨 · ' + ((res && res.provider) || settings.provider);
      b.title = res && res.model ? ('사용 모델: ' + res.model) : '';
    } else {
      b.className = 'badge tpl';
      b.textContent = '템플릿 모드';
      b.title = '설정에서 API 키를 넣으면 실제 원고가 생성됩니다.';
    }
  }

  // ------------------------------------------------------------------ step 1: 키워드
  function renderSuggestions() {
    var box = $('kwSuggest');
    box.innerHTML = '';
    if (!state.suggestions.length) {
      box.appendChild(el('span', 'muted small', '키워드를 찾으면 추천 키워드가 여기에 나옵니다.'));
      return;
    }
    state.suggestions.forEach(function (kw) {
      var picked = state.keywords.indexOf(kw) >= 0;
      var c = el('button', 'chip' + (picked ? ' on' : ''));
      c.type = 'button';
      c.appendChild(el('span', '', kw));
      if (state.counts[kw] !== undefined && state.counts[kw] !== null) {
        c.appendChild(el('span', 'cnt', fmtCount(state.counts[kw])));
      }
      c.onclick = function () { toggleKeyword(kw); };
      box.appendChild(c);
    });
  }
  function renderPicked() {
    var box = $('kwPicked');
    box.innerHTML = '';
    if (!state.keywords.length) {
      box.appendChild(el('span', 'muted small', '아직 없습니다. 위 추천 키워드를 눌러 담아 주세요.'));
      return;
    }
    state.keywords.forEach(function (kw) {
      var c = el('button', 'chip on');
      c.type = 'button';
      c.appendChild(el('span', '', kw));
      c.appendChild(el('span', 'x', '×'));
      c.onclick = function () { toggleKeyword(kw); };
      box.appendChild(c);
    });
  }
  function toggleKeyword(kw) {
    var i = state.keywords.indexOf(kw);
    if (i >= 0) state.keywords.splice(i, 1);
    else if (state.keywords.length < 8) state.keywords.push(kw);
    else { toast('키워드는 8개까지 담을 수 있습니다.', true); return; }
    renderSuggestions();
    renderPicked();
    saveLater();
  }
  function fmtCount(n) {
    if (n === null || n === undefined) return '';
    if (n >= 10000) return (Math.round(n / 1000) / 10) + '만';
    return n.toLocaleString('ko-KR');
  }
  function levelOf(total) {
    if (total === null || total === undefined) return { cls: '', text: '확인 불가' };
    if (total < 3000) return { cls: 'low', text: '낮음' };
    if (total < 30000) return { cls: 'mid', text: '보통' };
    return { cls: 'high', text: '높음' };
  }

  function fetchKeywords() {
    var q = ($('inpKeyword').value || '').trim() || state.topic.trim();
    if (!q) { toast('키워드를 입력해 주세요.', true); $('inpKeyword').focus(); return; }
    var btn = $('btnKeywords');
    busy(btn, true, ' 찾는 중');
    $('kwStatus').textContent = '네이버 공개 데이터를 읽는 중…';
    apiGet('/api/keywords?q=' + encodeURIComponent(q)).then(function (res) {
      busy(btn, false);
      if (!res.ok) { toast(res.error || '키워드를 가져오지 못했습니다.', true); $('kwStatus').textContent = ''; return; }
      state.kwQuery = q;
      state.suggestions = res.related.concat(res.suggestions.filter(function (k) { return res.related.indexOf(k) < 0; })).slice(0, 24);
      state.counts = res.counts || {};
      state.competition = res.competition || null;
      if (state.topic.trim() && !state.keywords.length && res.suggestions.length) {
        // 첫 키워드는 자동으로 담아 준다
        state.keywords = [res.suggestions[0]];
      }
      var lv = levelOf(state.competition ? state.competition.totalCount : null);
      $('kwStatus').innerHTML = '공개 블로그 글 <b>' + (state.competition && state.competition.totalCount !== null
        ? fmtCount(state.competition.totalCount) + (state.competition.capped ? '+' : '') : '?') + '건</b> · 경쟁 <span class="kw-level ' + lv.cls + '">' + lv.text + '</span>';
      renderSuggestions();
      renderPicked();
      renderCompetition();
      saveLater();
    }).catch(function (e) {
      busy(btn, false);
      $('kwStatus').textContent = '';
      toast(e.message || '키워드 조회 실패', true);
    });
  }

  function renderCompetition() {
    var box = $('benchBox');
    var comp = state.competition;
    if (!comp || !comp.posts || !comp.posts.length) { box.classList.add('hidden'); return; }
    box.classList.remove('hidden');
    var lv = levelOf(comp.totalCount);
    var html = '<div class="competition">'
      + '<span>공개 글 <b>' + (comp.totalCount === null ? '?' : fmtCount(comp.totalCount) + (comp.capped ? '+' : '')) + '건</b></span>'
      + '<span>경쟁 <span class="kw-level ' + lv.cls + '">' + lv.text + '</span></span>'
      + '<span class="muted tiny">1,000건에서 멈춰 보이는 값입니다</span>'
      + '</div>';
    html += '<div class="comp-list">';
    comp.posts.slice(0, 5).forEach(function (p, i) {
      html += '<div class="comp-item"><span class="rank">' + (i + 1) + '</span><div>'
        + '<a href="' + esc(p.url) + '" target="_blank" rel="noreferrer">' + esc(p.title) + '</a>'
        + '<div class="meta">' + esc(p.blogName || p.nickName || '') + '</div></div></div>';
    });
    html += '</div>';
    box.innerHTML = html;
  }

  function runBenchmark() {
    var q = state.kwQuery || ($('inpKeyword').value || '').trim() || state.topic.trim();
    if (!q) { toast('키워드를 먼저 입력해 주세요.', true); return; }
    var btn = $('btnBench');
    busy(btn, true, ' 분석 중');
    $('benchStatus').textContent = '상위 공개 글 4편을 읽는 중…';
    apiPost('/api/benchmark', { keyword: q, count: 4 }).then(function (res) {
      busy(btn, false);
      if (!res.ok) { toast(res.error || '분석하지 못했습니다.', true); $('benchStatus').textContent = ''; return; }
      state.bench = res;
      $('benchStatus').textContent = '';
      renderBench();
      saveLater();
    }).catch(function (e) {
      busy(btn, false);
      $('benchStatus').textContent = '';
      toast(e.message || '분석 실패', true);
    });
  }

  function renderBench() {
    var box = $('benchBox');
    var b = state.bench;
    if (!b) { box.classList.add('hidden'); return; }
    box.classList.remove('hidden');
    var s = b.summary || {};
    var ts = s.titleStats || {};
    var html = '<div class="kw-head"><h3 style="margin:0">경쟁 글 구조</h3>'
      + '<span class="small muted">' + esc(b.keyword || '') + ' · ' + (b.posts || []).length + '편 분석</span></div>';
    html += '<div class="bench-metrics mt10">'
      + metric('평균 본문', s.avgChars, '자') + metric('평균 이미지', s.avgImages, '장')
      + metric('평균 소제목', s.avgSubheads, '개') + metric('평균 제목', ts.avgLength, '자')
      + '</div>';
    if (b.notes && b.notes.length) {
      html += '<ul class="notes">';
      b.notes.forEach(function (n) { html += '<li>' + esc(n) + '</li>'; });
      html += '</ul>';
    }
    if (s.topTags && s.topTags.length) {
      html += '<div class="small muted mt10">자주 쓰는 태그</div><div class="chips">';
      s.topTags.slice(0, 10).forEach(function (t) {
        html += '<button type="button" class="chip" data-tag="' + esc(t.tag) + '">' + esc(t.tag) + '<span class="cnt">' + t.count + '</span></button>';
      });
      html += '</div>';
    }
    if (b.structure && b.structure.length) {
      html += '<div class="comp-list mt10">';
      b.structure.forEach(function (p, i) {
        html += '<div class="comp-item"><span class="rank">' + (i + 1) + '</span><div>'
          + '<a href="' + esc(p.url) + '" target="_blank" rel="noreferrer">' + esc(p.title) + '</a>'
          + '<div class="meta">본문 ' + (p.chars === null ? '?' : p.chars) + '자 · 이미지 ' + (p.images === null ? '?' : p.images)
          + '장 · 소제목 ' + (p.subheads === null ? '?' : p.subheads) + '개</div></div></div>';
      });
      html += '</div>';
    }
    html += '<div class="row mt10"><label class="row small muted" style="gap:6px">'
      + '<input type="checkbox" id="chkUseBench2"' + (state.useBench ? ' checked' : '') + '> 원고 목표에 반영</label></div>';
    box.innerHTML = html;
    var chk2 = $('chkUseBench2');
    if (chk2) chk2.onchange = function () { setUseBench(this.checked); };
    var tagBtns = box.querySelectorAll('[data-tag]');
    for (var i = 0; i < tagBtns.length; i++) {
      tagBtns[i].onclick = function () { toggleKeyword(this.getAttribute('data-tag')); };
    }
  }
  function metric(k, v, unit) {
    var val = (v === null || v === undefined) ? '?' : v;
    return '<div class="metric"><div class="k">' + k + '</div><div class="v">' + val + ' <small>' + unit + '</small></div></div>';
  }
  function fmtNum(v) {
    if (typeof v !== 'number' || !isFinite(v)) return (v === null || v === undefined) ? '?' : String(v);
    var parts = String(Math.round(v * 10) / 10).split('.');
    parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return parts.join('.');
  }
  function setUseBench(on) {
    state.useBench = !!on;
    var a = $('chkUseBench'), b = $('chkUseBench2');
    if (a) a.checked = state.useBench;
    if (b) b.checked = state.useBench;
    saveLater();
  }

  // ------------------------------------------------------------------ step 1: 참고 글 링크 심층 분석
  function analyzeRef() {
    var inp = $('inpRefUrl');
    var url = (inp ? inp.value : '').trim();
    if (!url) { toast('참고 글 주소를 넣어 주세요.', true); if (inp) inp.focus(); return; }
    var btn = $('btnAnalyzeRef');
    busy(btn, true, ' 분석 중');
    if ($('refStatus')) $('refStatus').textContent = '공개 글을 읽고 구조를 세는 중…';
    apiPost('/api/analyze_post_url', {
      url: url,
      topic: state.topic,
      category: state.category,
      keywords: state.keywords,
      direction: state.direction
    }).then(function (res) {
      busy(btn, false);
      if ($('refStatus')) $('refStatus').textContent = '';
      if (!res || !res.ok) { toast((res && res.error) || '분석하지 못했습니다.', true); return; }
      state.ref = res;
      state.refUrl = url;
      state.useRef = true;
      // 5단계 AI 이미지 설명은 손으로 고친 적이 없을 때만 참고 글 프롬프트로 채운다
      if (res.imagePrompt && !state.image.promptEdited) {
        state.image.prompt = res.imagePrompt;
        if ($('inpImgPrompt')) $('inpImgPrompt').value = res.imagePrompt;
      }
      renderRef();
      saveLater();
      var a = res.analysis || {};
      var short = [];
      if (a.charsExcl) short.push(a.charsExcl.toLocaleString('ko-KR') + '자');
      if (a.tone) short.push(a.tone);
      if (a.subheadCount !== undefined) short.push('소제목 ' + a.subheadCount + '개');
      toast('분석 완료 · ' + short.join(' · ') + ' — 스타일을 내 글에 반영합니다.');
    }).catch(function (e) {
      busy(btn, false);
      if ($('refStatus')) $('refStatus').textContent = '';
      toast(e.message || '참고 글을 분석하지 못했습니다.', true);
    });
  }

  function renderRef() {
    var box = $('refBox');
    if (!box) return;
    var r = state.ref;
    var a = (r && r.analysis) || null;
    if (!a) { box.classList.add('hidden'); box.innerHTML = ''; return; }
    box.classList.remove('hidden');

    var html = '<div class="ref-head"><div>'
      + '<b class="ref-title">' + esc(a.title || '(제목 없음)') + '</b>'
      + '<div class="small muted">' + esc(a.blogName || a.blogId || '') + (a.author ? ' · ' + esc(a.author) : '')
      + (a.postDate ? ' · ' + esc(a.postDate) : '') + '</div></div>'
      + '<a class="btn ghost small" href="' + esc(r.url || '#') + '" target="_blank" rel="noreferrer">원문 열기</a></div>';

    html += '<div class="bench-metrics mt10">'
      + metric('본문 글자', fmtNum(a.charsExcl), '자') + metric('줄 수', fmtNum(a.lineCount), '줄')
      + metric('말투', a.tone || '?', '') + metric('소제목', fmtNum(a.subheadCount), '개')
      + '</div>';
    html += '<div class="bench-metrics mt8 ref-metrics-3">'
      + metric('1문장 1줄', fmtNum(a.sentencePerLine), '%')
      + metric('이미지', fmtNum(a.images), '장')
      + metric('인용 박스', fmtNum(a.quotes), '곳')
      + '</div>';

    if (a.subheads && a.subheads.length) {
      html += '<div class="small muted mt10">소제목 뼈대</div><ol class="ref-subheads">';
      a.subheads.forEach(function (s) { html += '<li>' + esc(s) + '</li>'; });
      html += '</ol>';
    }
    if (a.toneMixText) {
      html += '<div class="small muted mt8">말투 비율 · ' + esc(a.toneMixText) + '</div>';
    }

    html += '<label class="ref-use mt10"><input type="checkbox" id="chkUseRef"'
      + (state.useRef ? ' checked' : '') + '> <span>이 글 스타일을 내 글·이미지에 반영</span></label>';
    html += '<div class="ref-actions">'
      + '<button class="btn soft small" type="button" id="btnCopyRefImage">📋 비슷한 이미지 프롬프트 복사</button>'
      + '<button class="btn soft small" type="button" id="btnCopyRefPost">📋 비슷한 글쓰기 프롬프트 복사</button>'
      + '</div>';
    html += '<div class="inline-hint">이미지 프롬프트는 5단계 ‘AI 이미지 설명’에도 자동으로 들어갑니다. 글쓰기 프롬프트는 Gemini·ChatGPT에 그대로 붙여넣으세요.</div>';
    box.innerHTML = html;

    var chk = $('chkUseRef');
    if (chk) {
      chk.onchange = function () {
        state.useRef = !!this.checked;
        saveLater();
        toast(state.useRef ? '참고 글 스타일을 기획안·원고에 반영합니다.' : '참고 글 스타일 반영을 껐습니다.');
      };
    }
    var bImg = $('btnCopyRefImage');
    if (bImg) bImg.onclick = function () { copyText(state.ref ? state.ref.imagePrompt : '', '이미지 프롬프트'); };
    var bPost = $('btnCopyRefPost');
    if (bPost) bPost.onclick = function () { copyText(state.ref ? state.ref.postPrompt : '', '글쓰기 프롬프트'); };
  }

  // ------------------------------------------------------------------ step 2: 기획안
  function generatePlans() {
    if (!state.topic.trim()) { toast('주제를 먼저 입력해 주세요.', true); goStep(1); return; }
    var btn = $('btnPlans');
    busy(btn, true, ' 만드는 중');
    $('planStatus').textContent = settings.provider === 'none' || !settings.keys[settings.provider] && !fileKey
      ? '템플릿으로 만드는 중…' : 'AI가 기획안을 만드는 중… (10~25초)';
    apiPost('/api/ai', aiBody('outline')).then(function (res) {
      busy(btn, false);
      rememberPrompt('outline', res);
      updateModeBadge(res);
      $('planStatus').textContent = '';
      if (!res.ok) { toast(res.error || '기획안 생성에 실패했습니다.', true); return; }
      var plans = (res.data && res.data.plans) || [];
      if (!plans.length) { toast('기획안 형식이 예상과 다릅니다. 다시 시도해 주세요.', true); return; }
      state.plans = plans;
      state.planIndex = 0;
      renderPlans();
      updateStepper();
      saveLater();
      if (res.mode === 'template') toast('템플릿 모드로 만들었습니다. 설정에서 AI 키를 넣으면 실제 기획이 나옵니다.');
    }).catch(function (e) {
      busy(btn, false);
      $('planStatus').textContent = '';
      toast(e.message || '기획안 생성 실패', true);
    });
  }

  function renderPlans() {
    var box = $('planList');
    box.innerHTML = '';
    if (!state.plans.length) {
      box.appendChild(el('div', 'empty', '위 버튼을 누르면 기획안 3개가 여기에 나옵니다.'));
      return;
    }
    state.plans.forEach(function (p, i) {
      var card = el('div', 'plan' + (state.planIndex === i ? ' selected' : ''));
      card.setAttribute('data-i', String(i));
      var top = el('div', 'p-top');
      top.appendChild(el('span', 'p-no', String(i + 1)));
      top.appendChild(el('span', 'angle', p.angle || ('기획안 ' + (i + 1))));
      card.appendChild(top);
      card.appendChild(el('span', 'pick', '선택됨 ✓'));
      if (p.target) card.appendChild(el('div', 'target', '독자: ' + p.target));
      if (p.questions && p.questions.length) {
        var ul = el('ul');
        p.questions.slice(0, 4).forEach(function (q) { ul.appendChild(el('li', '', q)); });
        card.appendChild(ul);
      }
      if (p.structure && p.structure.length) {
        var hbox = el('div', 'h2s');
        p.structure.slice(0, 4).forEach(function (s, si) {
          var row = el('div', 'h2row');
          row.appendChild(el('span', '', String(si + 1)));
          row.appendChild(el('span', '', s.h2 || ''));
          hbox.appendChild(row);
        });
        card.appendChild(hbox);
      }
      if (p.keywords && p.keywords.length) {
        var kw = el('div', 'kw');
        p.keywords.slice(0, 6).forEach(function (k) { kw.appendChild(el('span', '', k)); });
        card.appendChild(kw);
      }
      card.onclick = function () { selectPlan(i); };
      box.appendChild(card);
    });
  }

  function selectPlan(i) {
    state.planIndex = i;
    var cards = $('planList').querySelectorAll('.plan');
    for (var j = 0; j < cards.length; j++) cards[j].classList.toggle('selected', Number(cards[j].getAttribute('data-i')) === i);
    updateStepper();
    saveLater();
    var p = currentPlan();
    if (p && p.keywords && p.keywords.length) {
      p.keywords.forEach(function (k) {
        if (state.keywords.indexOf(k) < 0 && state.keywords.length < 8) state.keywords.push(k);
      });
      renderSuggestions();
      renderPicked();
    }
    toast('기획안 ' + (i + 1) + '번을 골랐습니다.');
  }

  // ------------------------------------------------------------------ step 3: 제목
  function generateTitles() {
    if (!state.topic.trim()) { toast('주제를 먼저 입력해 주세요.', true); goStep(1); return; }
    var btn = $('btnTitles');
    busy(btn, true, ' 만드는 중');
    $('titleStatus').textContent = '제목 5개를 쓰는 중…';
    apiPost('/api/ai', aiBody('titles')).then(function (res) {
      busy(btn, false);
      rememberPrompt('titles', res);
      updateModeBadge(res);
      $('titleStatus').textContent = '';
      if (!res.ok) { toast(res.error || '제목 생성에 실패했습니다.', true); return; }
      var list = (res.data && res.data.titles) || [];
      if (!list.length) { toast('제목 형식이 예상과 다릅니다.', true); return; }
      state.titles = list;
      renderTitles();
      if (list.length) selectTitle(0);
      saveLater();
    }).catch(function (e) {
      busy(btn, false);
      $('titleStatus').textContent = '';
      toast(e.message || '제목 생성 실패', true);
    });
  }

  function titleLenClass(n) {
    if (n >= 25 && n <= 35) return 'ok';
    if (n < 25) return 'warn';
    return 'bad';
  }

  function renderTitles() {
    var box = $('titleList');
    box.innerHTML = '';
    if (!state.titles.length) {
      box.appendChild(el('div', 'empty', '제목 후보가 여기에 나옵니다.'));
      return;
    }
    state.titles.forEach(function (t, i) {
      var row = el('div', 'title-row' + (state.title === t.title ? ' selected' : ''));
      var main = el('div', 't-main');
      main.appendChild(el('div', 't-text', t.title || ''));
      var meta = el('div', 't-meta');
      var n = (t.title || '').length;
      meta.appendChild(el('span', 't-len ' + titleLenClass(n), n + '자'));
      if (t.type) meta.appendChild(el('span', 'type-tag', t.type));
      if (t.reason) meta.appendChild(el('span', '', t.reason));
      main.appendChild(meta);
      row.appendChild(main);
      row.appendChild(el('span', 'small', state.title === t.title ? '✓ 선택' : '선택'));
      row.onclick = function () { selectTitle(i); };
      box.appendChild(row);
    });
  }

  function selectTitle(i) {
    var t = state.titles[i];
    if (!t) return;
    var prev = state.title;
    state.title = t.title || '';
    $('inpTitle').value = state.title;
    updateTitleCount();
    renderTitles();
    if (!state.image.title || state.image.title === prev) {
      state.image.title = state.title;
      if ($('inpImgTitle')) $('inpImgTitle').value = state.image.title;
    }
    updateStepper();
    saveLater();
  }

  function updateTitleCount() {
    var v = $('inpTitle').value || '';
    var n = v.length;
    var c = $('titleCount');
    var cls = titleLenClass(n);
    c.innerHTML = '<b class="' + (cls === 'ok' ? 'ok' : cls === 'warn' ? 'bad' : 'bad') + '">' + n + '자</b>';
  }

  // ------------------------------------------------------------------ step 4: 원고
  function countChars(text) {
    text = text || '';
    var noSpace = text.replace(/\s/g, '').length;
    var lines = text.split('\n').filter(function (l) { return l.trim().length > 0; }).length;
    var subs = 0;
    text.split('\n').forEach(function (l) { if (/^#{1,4}\s+/.test(l.trim())) subs++; });
    return { excl: noSpace, total: text.length, lines: lines, subs: subs };
  }

  function updateEditorStats() {
    var c = countChars(state.body);
    $('statChars').querySelector('b').textContent = c.excl.toLocaleString('ko-KR');
    $('statTotal').querySelector('b').textContent = c.total.toLocaleString('ko-KR');
    $('statLines').querySelector('b').textContent = c.lines;
    $('statSubs').querySelector('b').textContent = c.subs;
    $('statTags').querySelector('b').textContent = state.tags.length;
    $('statChars').className = 'stat ' + (c.excl >= 2000 && c.excl <= 2500 ? 'ok' : (c.excl >= 1500 ? 'warn' : (c.excl > 0 ? 'bad' : '')));
    $('statSubs').className = 'stat ' + (c.subs >= 3 ? 'ok' : (c.subs > 0 ? 'warn' : ''));
    $('statTags').className = 'stat ' + (state.tags.length >= 8 ? 'ok' : (state.tags.length > 0 ? 'warn' : ''));
    var pct = Math.max(0, Math.min(100, Math.round(c.excl / 2500 * 100)));
    $('charsBar').style.width = pct + '%';
    updateStepper();
  }

  function generatePost() {
    if (!state.topic.trim()) { toast('주제를 먼저 입력해 주세요.', true); goStep(1); return; }
    var btn = $('btnWrite');
    busy(btn, true, ' 쓰는 중');
    $('editorStatus').textContent = '원고를 쓰는 중… 20~40초 걸릴 수 있습니다.';
    apiPost('/api/ai', aiBody('post')).then(function (res) {
      busy(btn, false);
      rememberPrompt('post', res);
      updateModeBadge(res);
      if (!res.ok) { $('editorStatus').textContent = ''; toast(res.error || '원고 생성에 실패했습니다.', true); return; }
      var d = res.data || {};
      if (!d.body) { $('editorStatus').textContent = ''; toast('원고 형식이 예상과 다릅니다.', true); return; }
      state.body = d.body;
      state.tags = (d.tags || []).slice(0, 12);
      if (!state.title && d.title) {
        state.title = d.title;
        $('inpTitle').value = d.title;
        updateTitleCount();
      }
      $('bodyText').value = state.body;
      renderTags();
      updateEditorStats();
      if (res.mode === 'template') {
        $('editorStatus').innerHTML = '템플릿 뼈대입니다. 수치·기관명은 비어 있으니 <b>설정에서 AI 키를 넣거나 [프롬프트 복사]</b>로 AI에 넣어 채우세요.';
      } else {
        $('editorStatus').textContent = 'AI가 썼습니다. 필요하면 직접 고치고, 아래 [다듬기]로 요청할 수 있습니다.';
      }
      saveLater();
    }).catch(function (e) {
      busy(btn, false);
      $('editorStatus').textContent = '';
      toast(e.message || '원고 생성 실패', true);
    });
  }

  function revisePost() {
    if (countChars(state.body).excl < 100) { toast('먼저 원고를 써 주세요.', true); return; }
    var btn = $('btnRevise');
    busy(btn, true, ' 다듬는 중');
    var instruction = ($('inpInstruction').value || '').trim() || '더 자연스럽고 읽기 쉽게 다듬어 주세요.';
    apiPost('/api/ai', aiBody('revise', { instruction: instruction })).then(function (res) {
      busy(btn, false);
      rememberPrompt('revise', res);
      updateModeBadge(res);
      if (!res.ok) { toast(res.error || '다듬기에 실패했습니다.', true); return; }
      var d = res.data || {};
      if (!d.body) { toast('다듬은 원고가 비어 있습니다.', true); return; }
      state.body = d.body;
      $('bodyText').value = state.body;
      if (state.image.cards.length) buildCards(true);
      updateEditorStats();
      renderPreview();
      if (res.mode === 'template') toast('템플릿 모드에서는 원고가 그대로 유지됩니다. 키를 넣으면 다듬어 줍니다.', true);
      else toast('다듬었습니다. ' + (d.changes || ''));
      saveLater();
    }).catch(function (e) {
      busy(btn, false);
      toast(e.message || '다듬기 실패', true);
    });
  }

  function renderTags() {
    var box = $('tagEditor');
    box.innerHTML = '';
    if (!state.tags.length) {
      box.appendChild(el('span', 'muted small', '원고를 쓰면 태그 10개가 함께 나옵니다.'));
      return;
    }
    state.tags.forEach(function (t, i) {
      var chip = el('span', 'tag-chip');
      var label = el('span', '', '# ' + t);
      label.style.cursor = 'pointer';
      label.title = '클릭해서 복사';
      label.onclick = function () { copyText(t, '태그'); };
      chip.appendChild(label);
      var x = el('button', '', '×');
      x.type = 'button';
      x.title = '삭제';
      x.onclick = function (ev) {
        ev.stopPropagation();
        state.tags.splice(i, 1);
        renderTags();
        updateEditorStats();
        saveLater();
      };
      chip.appendChild(x);
      box.appendChild(chip);
    });
  }

  function addTag() {
    var v = ($('inpTag').value || '').trim().replace(/^#/, '').replace(/\s+/g, '');
    if (!v) return;
    if (state.tags.indexOf(v) >= 0) { toast('이미 있는 태그입니다.', true); return; }
    if (state.tags.length >= 15) { toast('태그는 15개까지입니다.', true); return; }
    state.tags.push(v);
    $('inpTag').value = '';
    renderTags();
    updateEditorStats();
    saveLater();
  }

  // ------------------------------------------------------------------ 본문 파싱
  function cleanInline(s) {
    return String(s || '')
      .replace(/\*\*(.+?)\*\*/g, '$1')
      .replace(/__(.+?)__/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/^\s*[-*]\s+/, '· ')
      .trim();
  }
  function parseBlocks(body) {
    var lines = String(body || '').replace(/\r/g, '').split('\n');
    var blocks = [];
    for (var i = 0; i < lines.length; i++) {
      var raw = lines[i];
      var line = raw.trim();
      if (!line) { blocks.push({ t: 'blank' }); continue; }
      var m = line.match(/^(#{1,4})\s+(.*)$/);
      if (m) { blocks.push({ t: 'h2', text: cleanInline(m[2]) }); continue; }
      if (line.charAt(0) === '>') { blocks.push({ t: 'quote', text: cleanInline(line.replace(/^>\s*/, '')) }); continue; }
      blocks.push({ t: 'p', text: cleanInline(line) });
    }
    return blocks;
  }
  function plainBody(body) {
    return parseBlocks(body).map(function (b) {
      if (b.t === 'blank') return '';
      return b.text;
    }).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }
  function bodyHtml(body) {
    var out = [];
    parseBlocks(body).forEach(function (b) {
      if (b.t === 'h2') out.push('<h2 style="font-size:24px;font-weight:800;line-height:1.35;margin:30px 0 14px">' + esc(b.text) + '</h2>');
      else if (b.t === 'quote') out.push('<blockquote style="margin:18px 0;padding:16px 18px;background:#f5f8f6;border-left:4px solid #03c75a;border-radius:0 10px 10px 0;font-weight:600">' + esc(b.text) + '</blockquote>');
      else if (b.t === 'p') out.push('<p style="margin:0 0 16px">' + esc(b.text) + '</p>');
    });
    return out.join('\n');
  }

  // ------------------------------------------------------------------ step 5: 이미지
  var THEMES = {
    green: { bg1: '#0b7a45', bg2: '#03c75a', ink: '#ffffff', sub: 'rgba(255,255,255,.88)', badgeBg: '#ffffff', badgeInk: '#068a3f', bar: '#ffffff' },
    navy: { bg1: '#0b1626', bg2: '#1d3557', ink: '#ffffff', sub: 'rgba(255,255,255,.85)', badgeBg: '#8ecae6', badgeInk: '#0b1626', bar: '#8ecae6' },
    red: { bg1: '#6d0f18', bg2: '#c1121f', ink: '#ffffff', sub: 'rgba(255,255,255,.88)', badgeBg: '#ffd6a5', badgeInk: '#6d0f18', bar: '#ffd6a5' },
    cream: { bg1: '#fffaf0', bg2: '#ffe6c2', ink: '#2a1f14', sub: 'rgba(42,31,20,.72)', badgeBg: '#2a1f14', badgeInk: '#ffe6c2', bar: '#2a1f14' },
    mint: { bg1: '#e9fff6', bg2: '#b9f0d9', ink: '#0a3b2a', sub: 'rgba(10,59,42,.7)', badgeBg: '#0f8a4a', badgeInk: '#ffffff', bar: '#0f8a4a' },
    yellow: { bg1: '#ffe873', bg2: '#ffcf33', ink: '#2a1f00', sub: 'rgba(42,31,0,.72)', badgeBg: '#2a1f00', badgeInk: '#ffe873', bar: '#2a1f00' }
  };
  var THEME_ORDER = ['green', 'mint', 'navy', 'red', 'cream', 'yellow'];

  function fontStr(weight, px) {
    return weight + ' ' + Math.round(px) + 'px "Pretendard", "Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans KR", sans-serif';
  }
  function roundRect(ctx, x, y, w, h, r) {
    if (w < 2 * r) r = w / 2;
    if (h < 2 * r) r = h / 2;
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
  function wrapText(ctx, text, maxWidth) {
    var out = [];
    var paras = String(text || '').split('\n');
    for (var p = 0; p < paras.length; p++) {
      var t = paras[p].trim();
      if (!t) continue;
      var line = '';
      for (var i = 0; i < t.length; i++) {
        var ch = t.charAt(i);
        var test = line + ch;
        if (line && ctx.measureText(test).width > maxWidth) {
          if (/[A-Za-z0-9]/.test(ch)) {
            var sp = line.lastIndexOf(' ');
            if (sp > 0 && line.length - sp <= 14) {
              out.push(line.slice(0, sp).trim());
              line = line.slice(sp + 1) + ch;
              continue;
            }
          }
          out.push(line.trim());
          line = ch;
        } else {
          line = test;
        }
      }
      if (line.trim()) out.push(line.trim());
    }
    return out;
  }

  function drawCard(cv, opt, kind) {
    if (!cv) return;
    kind = kind || 'thumb';
    var W = kind === 'thumb' ? 1080 : 1200;
    var H = kind === 'thumb' ? 1080 : 675;
    if (cv.width !== W) cv.width = W;
    if (cv.height !== H) cv.height = H;
    var ctx = cv.getContext('2d');
    if (!ctx) return;
    var th = THEMES[opt.theme] || THEMES.green;
    var light = (opt.theme === 'cream' || opt.theme === 'mint' || opt.theme === 'yellow');

    ctx.clearRect(0, 0, W, H);

    // 배경: 사진이 있으면 사진(cover), 없으면 색 테마
    var photoImg = (bgPhoto && bgPhoto.img) || null;
    var usedPhoto = false;
    if (photoImg) {
      var iw = photoImg.naturalWidth || photoImg.width || 0;
      var ih = photoImg.naturalHeight || photoImg.height || 0;
      if (iw && ih) {
        var cover = Math.max(W / iw, H / ih);
        var dw = iw * cover;
        var dh = ih * cover;
        try {
          ctx.drawImage(photoImg, (W - dw) / 2, (H - dh) / 2, dw, dh);
          usedPhoto = true;
        } catch (e) { usedPhoto = false; }
      }
    }

    if (!usedPhoto) {
      var grad = ctx.createLinearGradient(0, 0, W, H);
      grad.addColorStop(0, th.bg1);
      grad.addColorStop(1, th.bg2);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, W, H);

      ctx.save();
      if (opt.pattern === 'dots') {
        ctx.fillStyle = light ? 'rgba(0,0,0,.055)' : 'rgba(255,255,255,.10)';
        for (var y0 = 46; y0 < H; y0 += 46) {
          for (var x0 = 46; x0 < W; x0 += 46) {
            ctx.beginPath();
            ctx.arc(x0, y0, 3.2, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      } else if (opt.pattern === 'lines') {
        ctx.strokeStyle = light ? 'rgba(0,0,0,.05)' : 'rgba(255,255,255,.09)';
        ctx.lineWidth = 2;
        for (var i = -H; i < W; i += 38) {
          ctx.beginPath();
          ctx.moveTo(i, H);
          ctx.lineTo(i + H, 0);
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    var scrimPct = 0;
    if (usedPhoto) {
      var raw = opt.scrim;
      if (raw === undefined || raw === null) raw = (state && state.image ? state.image.scrim : 65);
      scrimPct = Math.max(0, Math.min(85, Number(raw) || 0));
      if (scrimPct > 0) {
        var a0 = Math.min(0.93, (scrimPct / 100) * 1.38);
        var a1 = Math.min(0.93, (scrimPct / 100) * 0.95);
        var sg = ctx.createLinearGradient(0, 0, W * 0.72, H);
        sg.addColorStop(0, 'rgba(8,18,14,' + a0.toFixed(3) + ')');
        sg.addColorStop(1, 'rgba(8,18,14,' + a1.toFixed(3) + ')');
        ctx.fillStyle = sg;
        ctx.fillRect(0, 0, W, H);
      }
      // 사진 위에서는 글자는 힘상 황색으로 고정 (테마 대신)
      th = { bg1: '#000000', bg2: '#000000', ink: '#ffffff', sub: 'rgba(255,255,255,.93)',
             badgeBg: '#ffffff', badgeInk: '#0b3d29', bar: '#ffffff' };
      light = false;
    }

    function setTextShadow(on) {
      if (!on) {
        ctx.shadowColor = 'transparent';
        ctx.shadowBlur = 0;
        ctx.shadowOffsetY = 0;
        return;
      }
      ctx.shadowColor = 'rgba(0,0,0,' + (0.22 + scrimPct / 220).toFixed(3) + ')';
      ctx.shadowBlur = Math.round((kind === 'thumb' ? 26 : 18) * (1 - scrimPct / 150));
      ctx.shadowOffsetY = 2;
    }

    var pad = kind === 'thumb' ? 92 : 76;
    var scale = (opt.size || 100) / 100;
    var contentW = W - pad * 2;
    var center = opt.align === 'center';
    var y = pad;

    var badge = (opt.badge || '').trim();
    setTextShadow(false);
    if (badge) {
      var bSize = Math.round((kind === 'thumb' ? 32 : 28) * scale);
      ctx.font = fontStr(800, bSize);
      var bw = Math.min(contentW, ctx.measureText(badge).width + bSize * 1.6);
      var bh = bSize * 1.85;
      var bx = center ? (W - bw) / 2 : pad;
      roundRect(ctx, bx, y, bw, bh, bh / 2);
      ctx.fillStyle = th.badgeBg;
      ctx.fill();
      ctx.fillStyle = th.badgeInk;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(badge, bx + bw / 2, y + bh / 2 + 1);
      y += bh + Math.round(bSize * 0.9);
    }

    var titleText = (opt.title || '').trim() || '제목을 입력하세요';
    var tSize = Math.round((kind === 'thumb' ? 80 : 62) * scale);
    var maxLines = kind === 'thumb' ? 4 : 3;
    var lines = [];
    var lineH = 0;
    for (var guard = 0; guard < 30; guard++) {
      ctx.font = fontStr(900, tSize);
      lines = wrapText(ctx, titleText, contentW);
      lineH = Math.round(tSize * 1.24);
      if (lines.length <= maxLines || tSize <= Math.round(40 * scale)) break;
      tSize -= 4;
    }

    var sub = (opt.sub || '').trim();
    var sSize = Math.round((kind === 'thumb' ? 34 : 30) * scale);
    var subLines = [];
    if (sub) {
      ctx.font = fontStr(600, sSize);
      subLines = wrapText(ctx, sub, contentW).slice(0, 3);
    }
    var barH = Math.round(tSize * 0.10) + 6;
    var gapAfterTitle = Math.round(tSize * 0.38);
    var blockH = (lines.length - 1) * lineH + Math.round(tSize * 0.86) + gapAfterTitle + barH
      + (subLines.length ? Math.round(sSize * 1.65) + (subLines.length - 1) * Math.round(sSize * 1.5) : 0);

    var startY = Math.max(y, Math.round((H - blockH) / 2));
    var tx = center ? W / 2 : pad;
    ctx.textAlign = center ? 'center' : 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = th.ink;
    ctx.font = fontStr(900, tSize);
    setTextShadow(usedPhoto);
    var ty = startY + tSize * 0.86;
    for (var li = 0; li < lines.length; li++) {
      ctx.fillText(lines[li], tx, ty);
      ty += lineH;
    }

    setTextShadow(false);
    var barW = Math.round(W * 0.13);
    var barY = ty - lineH + gapAfterTitle;
    var barX = center ? (W - barW) / 2 : pad;
    ctx.fillStyle = th.bar;
    roundRect(ctx, barX, barY, barW, barH, barH / 2);
    ctx.fill();
    ty = barY + barH + Math.round(sSize * 1.65);

    if (subLines.length) {
      ctx.font = fontStr(600, sSize);
      ctx.fillStyle = th.sub;
      setTextShadow(usedPhoto);
      for (var sj = 0; sj < subLines.length; sj++) {
        ctx.fillText(subLines[sj], tx, ty);
        ty += Math.round(sSize * 1.5);
      }
    }

    var wm = (opt.watermark || '').trim();
    if (wm) {
      var wSize = kind === 'thumb' ? 26 : 22;
      ctx.font = fontStr(700, wSize);
      ctx.fillStyle = th.sub;
      ctx.globalAlpha = 0.85;
      ctx.textAlign = 'right';
      setTextShadow(usedPhoto);
      ctx.fillText(wm, W - pad, H - pad + 6);
      setTextShadow(false);
      ctx.globalAlpha = 1;
    }
  }

  function imageOpt(extra) {
    var o = {
      title: state.image.title, badge: state.image.badge, sub: state.image.sub,
      theme: state.image.theme, size: state.image.size, align: state.image.align,
      pattern: state.image.pattern, watermark: state.image.watermark,
      scrim: state.image.scrim
    };
    if (extra) { for (var k in extra) { if (Object.prototype.hasOwnProperty.call(extra, k)) o[k] = extra[k]; } }
    return o;
  }

  function ensureImageDefaults() {
    var img = state.image;
    if (!img.title || img.title.trim().length < 2) img.title = state.title || state.topic || '';
    if (!img.badge) img.badge = (new Date().getFullYear()) + ' ' + String(state.category || '').split('·')[0];
    if (!img.watermark) img.watermark = '오늘의 지원금 연구소';
    if ($('inpImgTitle')) $('inpImgTitle').value = img.title;
    if ($('inpImgBadge')) $('inpImgBadge').value = img.badge;
    if ($('inpImgSub')) $('inpImgSub').value = img.sub;
    if ($('inpAuthor2')) $('inpAuthor2').value = img.watermark;
    if ($('inpImgPrompt') && !String($('inpImgPrompt').value || '').trim()) {
      var p = img.prompt || defaultImagePrompt();
      img.prompt = p;
      $('inpImgPrompt').value = p;
    }
    renderSwatches();
    syncImageControls();
    updatePhotoState();
  }

  function syncImageControls() {
    var img = state.image;
    var t1 = $('btnKindThumb'), t2 = $('btnKindCard');
    if (t1) t1.classList.toggle('active', img.kind === 'thumb');
    if (t2) t2.classList.toggle('active', img.kind === 'card');
    if ($('rngSize')) $('rngSize').value = String(img.size);
    if ($('outSize')) $('outSize').textContent = img.size + '%';
    if ($('selAlign')) $('selAlign').value = img.align;
    if ($('selPattern')) $('selPattern').value = img.pattern;
  }

  function renderSwatches() {
    var box = $('imgSwatches');
    if (!box) return;
    box.innerHTML = '';
    THEME_ORDER.forEach(function (key) {
      var th = THEMES[key];
      var b = el('button', 'swatch' + (state.image.theme === key ? ' active' : ''));
      b.type = 'button';
      b.title = key;
      b.style.background = 'linear-gradient(140deg,' + th.bg1 + ',' + th.bg2 + ')';
      b.onclick = function () {
        state.image.theme = key;
        renderSwatches();
        drawMain();
        saveLater();
      };
      box.appendChild(b);
    });
  }

  function drawMain() {
    var cv = $('canvasMain');
    if (!cv) return;
    drawCard(cv, imageOpt(), state.image.kind);
  }

  function downloadCanvas(cv, filename) {
    if (!cv) return;
    try {
      var a = document.createElement('a');
      a.href = cv.toDataURL('image/png');
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } catch (e) {
      toast('이미지 저장에 실패했습니다. 다른 브라우저로 열어 보세요.', true);
    }
  }

  function todayKey() {
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function mainImageName() {
    return (state.image.kind === 'thumb' ? '썸네일_' : '카드_') + slug(state.image.title || state.topic) + '.png';
  }

  function canvasDataUrl(cv) {
    if (!cv) return '';
    try { return cv.toDataURL('image/png'); } catch (e) { return ''; }
  }

  function showSavePath(dir) {
    if (!dir) return;
    lastSavedDir = dir;
    var box = $('savePathBox');
    if (!box) return;
    box.classList.remove('hidden');
    if ($('savePathText')) $('savePathText').textContent = dir + '/';
  }

  // 서버가 saved_images/{날짜}/ 폴더에 직접 쑾니다 → 브라우저가 다운로드를 막아도 파일은 남습니다
  function saveToFolder(images, label) {
    var items = (images || []).filter(function (x) { return x && x.dataUrl; });
    if (!items.length) return Promise.resolve(null);
    return apiPost('/api/save_images', { folder: todayKey(), images: items }).then(function (res) {
      if (res && res.ok) {
        showSavePath(res.dir);
        var msg = (label || '저장') + ' 완료 · ' + res.dir + '/ 에 ' + res.count + '장 저장';
        if ($('imgStatus')) $('imgStatus').textContent = msg;
        toast(msg);
        return res;
      }
      toast((res && res.error) || '폴더 저장에 실패했습니다.', true);
      return null;
    }).catch(function (e) {
      toast('폴더 저장 실패: ' + (e.message || '서버 연결 오류') + ' — [이미지 크게 열기]로 저장할 수 있습니다.', true);
      return null;
    });
  }

  function saveOneCard(cv, name) {
    downloadCanvas(cv, name);
    var url = canvasDataUrl(cv);
    if (url) saveToFolder([{ name: name, dataUrl: url }], '카드 저장');
  }

  function revealFolder() {
    var dir = String(lastSavedDir || '').replace(/^saved_images\//, '') || todayKey();
    apiPost('/api/reveal_images', { dir: dir }).then(function (res) {
      if (res && res.ok) { toast('저장 폴더를 열었습니다: ' + res.dir); return; }
      toast((res && res.error) || ('폴더 경로: ' + ((res && res.absDir) || '')), true);
    }).catch(function (e) { toast(e.message || '폴더를 열지 못했습니다.', true); });
  }

  // 브라우저가 저장을 막을 때를 위한 마지막 수단: 이미지를 화면에 크게 띄워 우클릭 저장
  function openImageBig() {
    var cv = document.createElement('canvas');
    drawCard(cv, imageOpt(), state.image.kind);
    var url = canvasDataUrl(cv);
    if (!url) { toast('이미지를 만들지 못했습니다.', true); return; }
    var box = $('saveFallback');
    if ($('fallbackImg')) $('fallbackImg').src = url;
    if (box) box.classList.remove('hidden');
    var a = $('btnFallbackOpen');
    if (a) { a.href = url; a.setAttribute('download', mainImageName()); }
    if (cv.toBlob) {
      cv.toBlob(function (blob) {
        if (!blob) return;
        var bUrl = null;
        try { bUrl = URL.createObjectURL(blob); } catch (e) { bUrl = null; }
        if (!bUrl) return;
        var w = null;
        try { w = window.open(bUrl, '_blank'); } catch (e) { w = null; }
        if (!w) toast('새 창이 막혔습니다. 아래 미리보기 이미지를 우클릭해 저장하세요.');
      }, 'image/png');
    }
  }

  function downloadMain() {
    var cv = $('canvasMain');
    var name = mainImageName();
    downloadCanvas(cv, name);
    var url = canvasDataUrl(cv);
    if (url) saveToFolder([{ name: name, dataUrl: url }], 'PNG 저장');
  }

  function makeCards(force) {
    if (state.title && (!state.image.title || state.image.title.trim().length < 4)) {
      state.image.kind = 'thumb';
      state.image.title = state.title;
      ensureImageDefaults();
      drawMain();
    }
    var subs = [];
    parseBlocks(state.body).forEach(function (b) { if (b.t === 'h2') subs.push(b.text); });
    if (!subs.length) {
      toast('원고에 소제목(## )이 없습니다. 4단계에서 원고를 먼저 써 주세요.', true);
      return;
    }
    subs = subs.slice(0, 6);
    state.image.cards = subs.map(function (s) {
      return {
        title: s, badge: state.image.badge, sub: '', theme: state.image.theme,
        size: state.image.size, align: state.image.align, pattern: state.image.pattern,
        watermark: state.image.watermark
      };
    });
    renderCardGrid();
    saveLater();
    if (force !== 'quiet') toast('대표 썸네일 + 소제목 카드 ' + subs.length + '장을 준비했습니다.');
  }

  function renderCardGrid() {
    var grid = $('cardGrid');
    if (!grid) return;
    grid.innerHTML = '';
    var cards = state.image.cards || [];
    if (!cards.length) {
      $('cardsStatus').textContent = '원고를 먼저 쓰면 소제목이 자동으로 들어갑니다. [소제목 카드 만들기]를 눌러도 됩니다.';
      return;
    }
    $('cardsStatus').textContent = cards.length + '장 · 클릭해서 저장하거나 [전체 PNG 저장]을 누르세요.';
    cards.forEach(function (c, i) {
      var wrap = el('div', 'card-thumb');
      var cv = document.createElement('canvas');
      wrap.appendChild(cv);
      drawCard(cv, c, 'card');
      var cap = el('div', 'cap');
      var b = el('b', '', (i + 1) + '. ' + c.title);
      cap.appendChild(b);
      var save = el('button', 'btn soft small', '저장');
      save.type = 'button';
      save.onclick = function () {
        saveOneCard(cv, '카드' + (i + 1) + '_' + slug(c.title) + '.png');
      };
      cap.appendChild(save);
      wrap.appendChild(cap);
      grid.appendChild(wrap);
    });
  }

  function downloadAllCards() {
    var grid = $('cardGrid');
    var cvs = grid ? grid.querySelectorAll('canvas') : [];
    if (!cvs.length) { toast('먼저 소제목 카드를 만들어 주세요.', true); return; }
    var mainCv = $('canvasMain');
    var items = [];
    var mainUrl = canvasDataUrl(mainCv);
    if (mainUrl) items.push({ name: mainImageName(), dataUrl: mainUrl });
    for (var i = 0; i < cvs.length; i++) {
      var url = canvasDataUrl(cvs[i]);
      if (!url) continue;
      var cardTitle = state.image.cards[i] ? state.image.cards[i].title : '';
      items.push({ name: '카드' + (i + 1) + '_' + slug(cardTitle) + '.png', dataUrl: url });
    }
    if (!items.length) { toast('저장할 이미지를 만들지 못했습니다.', true); return; }
    if ($('cardsStatus')) $('cardsStatus').textContent = '저장 중… (' + items.length + '장)';
    // 1) 서버 폴더에 먼저 전부 저장 (브라우저가 막아도 확실)
    saveToFolder(items, '전체 PNG 저장').then(function (res) {
      if (res) {
        if ($('cardsStatus')) $('cardsStatus').textContent = (items.length - 1) + '장 + 대표 썸네일을 ' + res.dir + '/ 에 저장했습니다.';
        // 대표 썸네일 1장은 평소처럼 다운로드 폴더에도 넣어 봅니다
        if (mainCv) downloadCanvas(mainCv, mainImageName());
        return;
      }
      // 2) 폴더 저장이 안 되면 예전처럼 한 장씩 브라우저 다운로드를 시도
      if (mainCv) downloadCanvas(mainCv, mainImageName());
      var k = 0;
      (function step() {
        if (k >= cvs.length) return;
        var t = state.image.cards[k] ? state.image.cards[k].title : '';
        downloadCanvas(cvs[k], '카드' + (k + 1) + '_' + slug(t) + '.png');
        k += 1;
        setTimeout(step, 600);
      })();
    });
  }

  function applyToAllCards() {
    if (!state.image.cards.length) { toast('먼저 소제목 카드를 만들어 주세요.', true); return; }
    for (var i = 0; i < state.image.cards.length; i++) {
      var c = state.image.cards[i];
      c.theme = state.image.theme;
      c.size = state.image.size;
      c.align = state.image.align;
      c.pattern = state.image.pattern;
      c.watermark = state.image.watermark;
      c.badge = state.image.badge;
    }
    renderCardGrid();
    saveLater();
    toast('소제목 카드에 적용했습니다.');
  }

  // ------------------------------------------------------------------ step 5-1: 사진·AI 이미지
  function defaultImagePrompt() {
    var base = (state.image.title || state.title || state.topic || '').trim();
    if (base.length > 60) base = base.slice(0, 60);
    if (!base) {
      return '정부지원금 안내 블로그 썸네일 배경 사진, 밝고 따뜻한 자연광, 여백이 넓은 단순한 구도, 글자를 올려도 읽기 쉬운 배경';
    }
    return base + ' — 밝고 따뜻한 자연광, 여백이 넓은 단순한 사진 배경, 글자를 올려도 읽기 쉬운 구도';
  }

  function updatePhotoState() {
    var s = $('photoState');
    if (s) {
      s.textContent = bgPhoto
        ? ('배경: 사진' + (bgPhoto.name ? ' (' + bgPhoto.name + ')' : ''))
        : '배경: 색 테마';
    }
    var row = $('scrimRow');
    if (row) row.classList.toggle('hidden', !bgPhoto);
    var v = state.image.scrim == null ? 65 : state.image.scrim;
    if ($('rngScrim')) $('rngScrim').value = String(v);
    if ($('outScrim')) $('outScrim').textContent = v + '%';
  }

  function redrawAll() {
    drawMain();
    renderCardGrid();
  }

  function setPhotoFromDataUrl(dataUrl, name, note) {
    if (!dataUrl) return;
    var img = new Image();
    img.onload = function () {
      bgPhoto = { img: img, name: name || '사진', dataUrl: dataUrl };
      redrawAll();
      updatePhotoState();
      if ($('aiImageStatus')) {
        $('aiImageStatus').textContent = note || '배경 사진을 넣었습니다. [사진 어둡게]로 글자 가독성을 맞춰 보세요.';
      }
      toast(note || '배경 사진을 넣었습니다. [⬇ PNG 저장]을 누르면 saved_images 폴더에도 저장됩니다.');
    };
    img.onerror = function () {
      toast('사진을 열지 못했습니다. JPG·PNG 파일로 다시 시도해 주세요.', true);
    };
    img.src = dataUrl;
  }

  function setPhotoFromFile(file, note) {
    if (!file) return;
    if (!/^image\//.test(file.type || '')) { toast('이미지 파일만 넣을 수 있습니다.', true); return; }
    if (file.size > 25 * 1024 * 1024) { toast('사진이 너무 큽니다(25MB까지). 줄여서 다시 넣어 주세요.', true); return; }
    var reader = new FileReader();
    reader.onload = function () { setPhotoFromDataUrl(String(reader.result || ''), file.name, note); };
    reader.onerror = function () { toast('사진을 읽지 못했습니다.', true); };
    reader.readAsDataURL(file);
  }

  // Ctrl+V(⌘V): 5단계에서 클립보드의 이미지를 바로 배경으로
  function handlePaste(e) {
    if (!state || Number(state.step) !== 5) return;
    var dt = (e && (e.clipboardData || (typeof window !== 'undefined' && window.clipboardData))) || null;
    if (!dt) return;
    var file = null;
    var items = dt.items || [];
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (it && it.kind === 'file' && /^image\//.test(it.type || '') && it.getAsFile) {
        file = it.getAsFile();
        if (file) break;
      }
    }
    if (!file && dt.files && dt.files.length) {
      for (var j = 0; j < dt.files.length; j++) {
        if (/^image\//.test(dt.files[j].type || '')) { file = dt.files[j]; break; }
      }
    }
    if (!file) return;
    if (e.preventDefault) e.preventDefault();
    setPhotoFromFile(file, '📋 붙여넣은 이미지를 배경으로 넣었습니다!');
  }

  function copyImagePrompt() {
    var v = ($('inpImgPrompt') ? $('inpImgPrompt').value : '').trim() || state.image.prompt || defaultImagePrompt();
    if (v && v !== state.image.prompt) state.image.prompt = v;
    copyText(v, '이미지 프롬프트');
  }

  function clearPhoto() {
    bgPhoto = null;
    redrawAll();
    updatePhotoState();
    if ($('aiImageStatus')) $('aiImageStatus').textContent = '단색·그라데이션 배경으로 돌아갔습니다.';
    toast('배경 사진을 지웠습니다.');
  }

  function aiImage() {
    var prompt = ($('inpImgPrompt') ? $('inpImgPrompt').value : '').trim();
    if (!prompt) { toast('AI 이미지 설명을 먼저 적어 주세요.', true); return; }
    var provider = settings.provider;
    if (provider === 'none' && !fileKey) {
      var help = '지금은 템플릿 모드입니다. ⚙ 설정에서 Gemini·OpenAI 키를 넣거나 [🖼️ 내 사진 불러오기]로 사진을 넣어 주세요.';
      if ($('aiImageStatus')) $('aiImageStatus').textContent = help;
      toast(help, true);
      return;
    }
    state.image.prompt = prompt;
    saveLater();
    var btn = $('btnAiImage');
    busy(btn, true, ' 만드는 중');
    if ($('aiImageStatus')) $('aiImageStatus').textContent = 'AI가 사진을 만드는 중입니다. 보통 10~60초 걸립니다…';
    apiPost('/api/image', {
      prompt: prompt,
      kind: state.image.kind,
      provider: provider === 'none' ? '' : provider,
      apiKey: settings.keys[provider] || '',
      model: settings.models[provider] || ''
    }).then(function (res) {
      busy(btn, false);
      if (res && res.ok && res.dataUrl) {
        var label = 'AI_' + (res.model || provider);
        setPhotoFromDataUrl(res.dataUrl, label,
          'AI 이미지 완료 (' + (res.model || provider) + ') · [⬇ PNG 저장]으로 저장하세요.');
        return;
      }
      var msg = (res && res.error) || '이미지를 만들지 못했습니다.';
      if ($('aiImageStatus')) $('aiImageStatus').textContent = msg;
      toast(msg, true);
    }).catch(function (e) {
      busy(btn, false);
      var m = e.message || 'AI 이미지 생성에 실패했습니다.';
      if ($('aiImageStatus')) $('aiImageStatus').textContent = m;
      toast(m, true);
    });
  }

  // ------------------------------------------------------------------ step 6: 미리보기
  function renderPreview() {
    ensureImageDefaults();
    var title = state.title || state.topic || '제목이 여기에 표시됩니다';
    $('pvTitle').textContent = title;
    $('pvCat').textContent = state.category || '카테고리';
    $('pvAuthor').textContent = state.author || '작성자';
    $('pvAvatar').textContent = (state.author || '작').charAt(0);
    $('pvDate').textContent = todayLabel();

    // 대표 썸네일
    var wrap = $('pvThumbWrap');
    var img = $('pvThumb');
    if (state.image.title || state.topic) {
      try {
        wrap.classList.remove('hidden');
        img.src = makeDataUrl('thumb', imageOpt());
      } catch (e) {
        wrap.classList.add('hidden');
      }
    } else {
      wrap.classList.add('hidden');
    }

    // 본문 + 소제목 이미지
    var bodyBox = $('pvBody');
    bodyBox.innerHTML = '';
    var blocks = parseBlocks(state.body);
    if (!blocks.length || !state.body.trim()) {
      bodyBox.appendChild(el('p', 'muted', '원고를 쓰면 네이버 블로그 모양으로 여기에 표시됩니다.'));
    } else {
      var subIndex = 0;
      var imageBudget = 3;
      blocks.forEach(function (b) {
        if (b.t === 'h2') {
          var h = el('h2', '', b.text);
          bodyBox.appendChild(h);
          if (imageBudget > 0) {
            var card = state.image.cards[subIndex];
            var opt = card ? card : imageOpt({ title: b.text, sub: '' });
            try {
              var fig = el('div', 'nv-img');
              var im = document.createElement('img');
              im.src = makeDataUrl('card', opt);
              im.alt = b.text;
              fig.appendChild(im);
              bodyBox.appendChild(fig);
              imageBudget -= 1;
            } catch (e) { /* 이미지 실패는 무시 */ }
          }
          subIndex += 1;
        } else if (b.t === 'quote') {
          var q = el('blockquote', '', b.text);
          bodyBox.appendChild(q);
        } else if (b.t === 'p') {
          bodyBox.appendChild(el('p', '', b.text));
        }
      });
    }

    // 태그
    var tagsBox = $('pvTags');
    tagsBox.innerHTML = '';
    if (!state.tags.length) {
      tagsBox.appendChild(el('span', 'muted small', '태그가 없습니다. 4단계에서 추가할 수 있습니다.'));
    } else {
      state.tags.forEach(function (t) {
        var chip = el('span', 'nv-tag');
        chip.appendChild(el('span', '', '#' + t));
        chip.appendChild(el('span', 'copy-i', '복사'));
        chip.title = '클릭해서 이 태그만 복사';
        chip.onclick = function () { copyText(t, '태그'); };
        tagsBox.appendChild(chip);
      });
    }
    renderChecklist();
  }

  function makeDataUrl(kind, opt) {
    var cv = document.createElement('canvas');
    drawCard(cv, opt, kind);
    return cv.toDataURL('image/png');
  }

  function renderChecklist() {
    var box = $('checklist');
    if (!box) return;
    var c = countChars(state.body);
    var items = [];
    items.push({
      ok: state.title.length >= 25 && state.title.length <= 35,
      label: '제목 길이 25~35자',
      why: state.title.length ? ('지금 ' + state.title.length + '자') : '제목이 없습니다'
    });
    items.push({
      ok: c.excl >= 1800 && c.excl <= 2600,
      label: '본문 공백 제외 1,800~2,600자',
      why: '지금 ' + c.excl.toLocaleString('ko-KR') + '자'
    });
    items.push({ ok: c.subs >= 3, label: '소제목 3개 이상', why: '지금 ' + c.subs + '개' });
    items.push({ ok: state.tags.length >= 8 && state.tags.length <= 12, label: '태그 8~12개', why: '지금 ' + state.tags.length + '개' });
    items.push({ ok: parseBlocks(state.body).some(function (b) { return b.t === 'quote'; }), label: '핵심 조건 인용(> ) 1곳', why: '강조 박스는 체류시간을 늘립니다' });
    items.push({ ok: !/(직접\s*해\s*보니|제가\s*써\s*보니|써\s*보니까|가\s*봤더니)/.test(state.body), label: '가짜 경험담 없음', why: '정책 글은 공고 요약형이 안전합니다' });
    items.push({ ok: !!state.image.title, label: '대표 썸네일 문구 있음', why: '5단계에서 카드 이미지를 만드세요' });
    box.innerHTML = '';
    items.forEach(function (it) {
      var row = el('div', 'check-item ' + (it.ok ? 'pass' : 'fail'));
      row.appendChild(el('span', 'mark', it.ok ? '✓' : '!'));
      var d = el('div');
      d.appendChild(el('div', '', it.label));
      d.appendChild(el('div', 'why', it.why));
      row.appendChild(d);
      box.appendChild(row);
    });
  }

  function copyTitle() {
    copyText(state.title || state.topic, '제목');
  }
  function copyBodyPlain() {
    if (!state.body.trim()) { toast('본문이 없습니다.', true); return; }
    copyText(plainBody(state.body), '본문');
  }
  function copyBodyRich() {
    if (!state.body.trim()) { toast('본문이 없습니다.', true); return; }
    copyRich(bodyHtml(state.body), plainBody(state.body), '본문(서식)');
  }
  function copyAll() {
    if (!state.body.trim()) { toast('본문이 없습니다.', true); return; }
    var text = (state.title || state.topic) + '\n\n' + plainBody(state.body);
    if (state.tags.length) text += '\n\n' + state.tags.map(function (t) { return '#' + t; }).join(' ');
    copyText(text, '전체');
  }
  function copyTags() {
    if (!state.tags.length) { toast('태그가 없습니다.', true); return; }
    copyText(state.tags.join(', '), '태그 전체');
  }

  // ------------------------------------------------------------------ 프롬프트 모달
  function showPrompt(prompt) {
    if (!prompt) { toast('프롬프트를 만들지 못했습니다.', true); return; }
    var text = '[시스템]\n' + prompt.system + '\n\n[요청]\n' + prompt.user;
    $('promptText').value = text;
    $('promptModal').classList.add('open');
  }
  function openPrompt(action) {
    if (state.prompts[action]) { showPrompt(state.prompts[action]); return; }
    toast('프롬프트를 준비하는 중…');
    apiPost('/api/ai', aiBody(action, { provider: 'none', apiKey: '' })).then(function (res) {
      if (res && res.prompt) { state.prompts[action] = res.prompt; showPrompt(res.prompt); }
      else toast('프롬프트를 만들지 못했습니다.', true);
    }).catch(function (e) { toast(e.message || '프롬프트 준비 실패', true); });
  }

  // ------------------------------------------------------------------ 설정
  function openSettings() {
    $('drawerSettings').classList.add('open');
    $('drawerSettings').setAttribute('aria-hidden', 'false');
    $('scrim').classList.add('show');
    fillSettings();
  }
  function closeSettings() {
    $('drawerSettings').classList.remove('open');
    $('drawerSettings').setAttribute('aria-hidden', 'true');
    $('scrim').classList.remove('show');
  }
  function fillSettings() {
    var seg = $('segProvider').querySelectorAll('button');
    for (var i = 0; i < seg.length; i++) seg[i].classList.toggle('active', seg[i].getAttribute('data-provider') === settings.provider);
    $('inpApiKey').value = settings.keys[settings.provider] || '';
    $('inpModel').value = settings.models[settings.provider] || '';
    updateKeyState();
  }
  function updateKeyState() {
    var s = settings.provider;
    if (s === 'none') {
      $('keyState').textContent = '템플릿 모드입니다. 키 없이 6단계 흐름을 연습할 수 있습니다.';
      return;
    }
    var k = settings.keys[s] || '';
    var msg = k ? ('저장된 키: ····' + k.slice(-4)) : '키가 없습니다.';
    if (fileKey) msg += ' (config.json에도 키가 저장되어 있습니다)';
    $('keyState').textContent = msg + ' 브라우저의 이 컴퓨터에만 저장됩니다.';
  }
  function setProvider(p) {
    settings.provider = p;
    saveSettings();
    fillSettings();
    updateModeBadge(null);
  }
  function saveKey() {
    var s = settings.provider;
    if (s === 'none') { saveSettings(); closeSettings(); toast('템플릿 모드로 설정했습니다.'); return; }
    var v = ($('inpApiKey').value || '').trim();
    var m = ($('inpModel').value || '').trim();
    settings.keys[s] = v;
    settings.models[s] = m;
    saveSettings();
    updateKeyState();
    updateModeBadge(null);
    toast(v ? '키를 이 브라우저에 저장했습니다.' : '키를 지웠습니다.');
  }
  function saveKeyToFile() {
    var s = settings.provider;
    var v = ($('inpApiKey').value || '').trim();
    apiPost('/api/config', {
      provider: s, apiKey: v, model: ($('inpModel').value || '').trim(), saveToFile: true
    }).then(function (res) {
      if (res && res.ok) {
        fileKey = !!(res.config && res.config.hasKey);
        updateKeyState();
        toast('config.json에 저장했습니다. 다음 실행에도 키가 유지됩니다.');
      } else {
        toast('저장하지 못했습니다.', true);
      }
    }).catch(function (e) { toast(e.message || '저장 실패', true); });
  }
  function clearKey() {
    settings.keys[settings.provider] = '';
    $('inpApiKey').value = '';
    saveSettings();
    updateKeyState();
    apiPost('/api/config', { clear: true, saveToFile: true }).then(function (res) {
      fileKey = !!(res.config && res.config.hasKey);
      updateKeyState();
    }).catch(function () { /* 파일 접근 실패는 무시 */ });
    toast('키를 삭제했습니다.');
  }
  function pingKey() {
    var s = settings.provider;
    if (s === 'none') { toast('템플릿 모드입니다. 키가 필요 없습니다.'); return; }
    var key = ($('inpApiKey').value || '').trim() || settings.keys[s];
    if (!key && !fileKey) { toast('API 키를 먼저 입력해 주세요.', true); return; }
    var btn = $('btnPing');
    busy(btn, true, ' 확인 중');
    apiPost('/api/ai', { action: 'ping', provider: s, apiKey: key, model: ($('inpModel').value || '').trim() }).then(function (res) {
      busy(btn, false);
      if (res.ok && res.mode === 'ai') {
        updateModeBadge(res);
        toast('연결 확인 완료 · ' + (res.model || s));
      } else if (res.mode === 'template') {
        toast('키가 없어 템플릿 모드로 동작합니다. 키를 입력하고 저장해 주세요.', true);
      } else {
        toast(res.error || '연결하지 못했습니다.', true);
      }
    }).catch(function (e) {
      busy(btn, false);
      toast(e.message || '연결 확인 실패', true);
    });
  }

  // ------------------------------------------------------------------ bind
  function bind() {
    // header
    $('btnSettings').onclick = openSettings;
    $('btnReset').onclick = function () {
      if (!confirm('작성 중인 주제·기획안·원고·이미지를 모두 지우고 처음부터 시작할까요?\n(저장된 API 키는 유지됩니다)')) return;
      localStorage.removeItem(STORAGE_STATE);
      location.reload();
    };
    $('scrim').onclick = closeSettings;
    $('btnCloseSettings').onclick = closeSettings;
    $('btnDoneSettings').onclick = closeSettings;
    if ($('btnUpdate')) {
      $('btnUpdate').onclick = function () {
        var b = $('btnUpdate');
        busy(b, true, ' 확인 중');
        apiPost('/api/update', {}).then(function (res) {
          busy(b, false);
          if (res && res.updated) {
            toast('v' + res.version + ' 업데이트 완료! 새로고침합니다…');
            setTimeout(function () { location.reload(); }, res.serverRestart ? 1200 : 400);
          } else {
            toast('이미 최신 버전(v' + ((res && res.version) || '1.2') + ')입니다.');
          }
        }).catch(function (err) {
          busy(b, false);
          toast(err.message || '업데이트 확인에 실패했습니다.', true);
        });
      };
    }

    // stepper
    var steps = document.querySelectorAll('.step');
    for (var i = 0; i < steps.length; i++) {
      steps[i].onclick = function () { goStep(Number(this.getAttribute('data-step'))); };
    }
    $('btnPrev').onclick = function () { goStep(state.step - 1); };
    $('btnNext').onclick = next;

    // step 1
    $('inpTopic').addEventListener('input', function () {
      state.topic = this.value;
      if (!state.image.title) state.image.title = this.value;
      updateStepper();
      saveLater();
    });
    $('selCategory').onchange = function () { state.category = this.value; saveLater(); };
    $('selTarget').onchange = function () { state.target = this.value; saveLater(); };
    $('selTone').onchange = function () { state.tone = this.value; saveLater(); };
    $('btnKeywords').onclick = fetchKeywords;
    $('inpKeyword').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); fetchKeywords(); }
    });
    $('btnBench').onclick = runBenchmark;
    $('chkUseBench').onchange = function () { setUseBench(this.checked); };
    $('btnAnalyzeRef').onclick = analyzeRef;
    $('inpRefUrl').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); analyzeRef(); }
    });

    // step 2
    $('btnPlans').onclick = generatePlans;
    $('btnPlanPrompt').classList.remove('hidden');
    $('btnPlanPrompt').onclick = function () { openPrompt('outline'); };
    $('inpDirection').addEventListener('input', function () { state.direction = this.value; saveLater(); });

    // step 3
    $('btnTitles').onclick = generateTitles;
    $('btnTitlePrompt').onclick = function () { openPrompt('titles'); };
    $('inpTitle').addEventListener('input', function () {
      state.title = this.value;
      updateTitleCount();
      if (!state.image.title || state.image.title === this.value) state.image.title = this.value;
      updateStepper();
      saveLater();
    });

    // step 4
    $('btnWrite').onclick = generatePost;
    $('btnWritePrompt').onclick = function () { openPrompt('post'); };
    $('bodyText').addEventListener('input', debounce(function () {
      state.body = $('bodyText').value;
      updateEditorStats();
      saveLater();
    }, 180));
    $('btnCopyBody').onclick = copyBodyPlain;
    $('btnCopyRich').onclick = copyBodyRich;
    $('btnRevise').onclick = revisePost;
    $('btnAddTag').onclick = addTag;
    $('inpTag').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); addTag(); }
    });
    $('btnCopyTags').onclick = copyTags;

    // step 5
    $('btnKindThumb').onclick = function () { state.image.kind = 'thumb'; syncImageControls(); drawMain(); saveLater(); };
    $('btnKindCard').onclick = function () { state.image.kind = 'card'; syncImageControls(); drawMain(); saveLater(); };
    $('inpImgTitle').addEventListener('input', function () { state.image.title = this.value; drawMain(); saveLater(); });
    $('inpImgBadge').addEventListener('input', function () { state.image.badge = this.value; drawMain(); saveLater(); });
    $('inpImgSub').addEventListener('input', function () { state.image.sub = this.value; drawMain(); saveLater(); });
    $('inpAuthor2').addEventListener('input', function () { state.image.watermark = this.value; drawMain(); saveLater(); });
    $('rngSize').addEventListener('input', function () {
      state.image.size = Number(this.value);
      $('outSize').textContent = this.value + '%';
      drawMain();
      saveLater();
    });
    $('selAlign').onchange = function () { state.image.align = this.value; drawMain(); saveLater(); };
    $('selPattern').onchange = function () { state.image.pattern = this.value; drawMain(); saveLater(); };
    $('btnDownload').onclick = downloadMain;
    $('btnMakeCards').onclick = function () { makeCards(); };
    $('btnDownloadAll').onclick = downloadAllCards;
    $('btnDownloadAll2').onclick = downloadAllCards;
    $('btnApplyAll').onclick = applyToAllCards;
    $('btnRevealFolder').onclick = revealFolder;
    $('btnRevealFolder2').onclick = revealFolder;
    $('btnOpenImage').onclick = openImageBig;
    $('btnClearPhoto').onclick = clearPhoto;
    $('btnAiImage').onclick = aiImage;
    $('btnCopyImgPrompt').onclick = copyImagePrompt;
    $('btnPromptFromTitle').onclick = function () {
      var v = defaultImagePrompt();
      $('inpImgPrompt').value = v;
      state.image.prompt = v;
      state.image.promptEdited = true;
      saveLater();
      toast('제목으로 설명을 채웠습니다. 마음대로 고쳐도 됩니다.');
    };
    $('inpImgPrompt').addEventListener('input', function () {
      state.image.prompt = this.value;
      state.image.promptEdited = true;
      saveLater();
    });
    $('rngScrim').addEventListener('input', function () {
      state.image.scrim = Number(this.value);
      if ($('outScrim')) $('outScrim').textContent = this.value + '%';
      redrawAll();
      saveLater();
    });
    $('btnPickPhoto').onclick = function (e) {
      if (e) e.stopPropagation();
      $('inpPhotoFile').click();
    };
    $('dropZone').onclick = function (e) {
      var t = e && e.target;
      if (t && (t.id === 'btnPickPhoto' || (t.closest && t.closest('#btnPickPhoto')))) return;
      $('inpPhotoFile').click();
    };
    $('inpPhotoFile').addEventListener('change', function () {
      if (this.files && this.files[0]) setPhotoFromFile(this.files[0]);
      this.value = '';
    });
    $('btnFallbackClose').onclick = function () { $('saveFallback').classList.add('hidden'); };

    // 사진 끌어다 놓기
    function bindDrop(zone) {
      if (!zone) return;
      ['dragenter', 'dragover'].forEach(function (ev) {
        zone.addEventListener(ev, function (e) {
          e.preventDefault();
          if (e.stopPropagation) e.stopPropagation();
          zone.classList.add('over');
        });
      });
      ['dragleave', 'dragend'].forEach(function (ev) {
        zone.addEventListener(ev, function () { zone.classList.remove('over'); });
      });
      zone.addEventListener('drop', function (e) {
        e.preventDefault();
        if (e.stopPropagation) e.stopPropagation();
        zone.classList.remove('over');
        var dt = e.dataTransfer;
        if (!dt) return;
        var f = (dt.files && dt.files[0]) || null;
        if (!f) {
          toast('파일이 아니라 링크가 들어왔습니다. 사진 파일을 저장한 뒤 [내 사진 불러오기]로 넣어 주세요.', true);
          return;
        }
        setPhotoFromFile(f);
      });
    }
    bindDrop($('dropZone'));
    bindDrop(document.querySelector('.preview-stage'));
    window.addEventListener('dragover', function (e) { e.preventDefault(); });
    window.addEventListener('drop', function (e) { e.preventDefault(); });

    // 5단계에서 Ctrl+V(⌘V)로 복사한 이미지를 바로 배경으로
    document.addEventListener('paste', handlePaste);

    // step 6
    $('btnCopyTitle').onclick = copyTitle;
    $('btnCopyBodyText').onclick = copyBodyPlain;
    $('btnCopyBodyHtml').onclick = copyBodyRich;
    $('btnCopyAll').onclick = copyAll;
    $('btnRefreshPreview').onclick = function () { renderPreview(); toast('미리보기를 새로 그렸습니다.'); };

    // prompt modal
    $('btnClosePrompt').onclick = function () { $('promptModal').classList.remove('open'); };
    $('btnClosePrompt2').onclick = function () { $('promptModal').classList.remove('open'); };
    $('btnCopyPrompt').onclick = function () { copyText($('promptText').value, '프롬프트'); };
    $('promptModal').addEventListener('click', function (e) {
      if (e.target === this) this.classList.remove('open');
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        $('promptModal').classList.remove('open');
        closeSettings();
      }
    });

    // settings
    var seg = $('segProvider').querySelectorAll('button');
    for (var j = 0; j < seg.length; j++) {
      seg[j].onclick = function () { setProvider(this.getAttribute('data-provider')); };
    }
    $('btnShowKey').onclick = function () {
      var inp = $('inpApiKey');
      if (inp.type === 'password') { inp.type = 'text'; this.textContent = '숨기기'; }
      else { inp.type = 'password'; this.textContent = '보기'; }
    };
    $('btnSaveKey').onclick = saveKey;
    $('btnSaveFile').onclick = saveKeyToFile;
    $('btnClearKey').onclick = clearKey;
    $('btnPing').onclick = pingKey;
  }

  // ------------------------------------------------------------------ init
  function restoreUI() {
    $('inpTopic').value = state.topic || '';
    $('selCategory').value = state.category || '정부지원금·복지';
    $('selTarget').value = state.target || '40~60대';
    $('selTone').value = state.tone || '담백한 정보형';
    $('inpKeyword').value = state.kwQuery || '';
    $('inpRefUrl').value = state.refUrl || '';
    $('inpDirection').value = state.direction || '';
    $('inpTitle').value = state.title || '';
    $('bodyText').value = state.body || '';
    $('chkUseBench').checked = !!state.useBench;
    $('inpImgTitle').value = state.image.title || '';
    $('inpImgBadge').value = state.image.badge || '';
    $('inpImgSub').value = state.image.sub || '';
    $('inpAuthor2').value = state.image.watermark || '';
    if ($('inpImgPrompt')) $('inpImgPrompt').value = state.image.prompt || defaultImagePrompt();
    updatePhotoState();
    renderSuggestions();
    renderPicked();
    if (state.competition) renderCompetition();
    renderBench();
    renderRef();
    renderPlans();
    renderTitles();
    updateTitleCount();
    updateEditorStats();
    renderTags();
    renderCardGrid();
    renderSwatches();
    syncImageControls();
    drawMain();
    renderChecklist();
    updateStepper();
  }

  function init() {
    state = loadState();
    loadSettings();
    bind();
    restoreUI();
    maxVisited = state.step || 1;
    goStep(state.step || 1);
    updateModeBadge(null);

    apiGet('/api/config').then(function (res) {
      if (res && res.ok && res.config) {
        fileKey = !!res.config.hasKey;
        if (fileKey && !settings.keys[settings.provider]) {
          updateModeBadge({ mode: 'ai', provider: res.config.provider });
        }
      }
    }).catch(function () { /* 서버 확인 실패는 무시 */ });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
