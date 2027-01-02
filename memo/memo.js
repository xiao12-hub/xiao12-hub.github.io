(() => {
  const MAX_FAILS = 5;
  const COOLDOWN_MS = 30000;
  const AUTO_LOCK_MS = 5 * 60 * 1000;

  if (typeof window.__memoCleanup === 'function') {
    window.__memoCleanup();
  }

  const root = document.getElementById('memo-app');
  if (!root) return;

  const lockEl = document.getElementById('memo-lock');
  const readerEl = document.getElementById('memo-reader');
  const dotsWrap = document.getElementById('memo-dots');
  const dots = Array.from(dotsWrap.querySelectorAll('.memo-dot'));
  const statusEl = document.getElementById('memo-status');
  const padEl = document.getElementById('memo-pad');
  const metaEl = document.getElementById('memo-meta');
  const searchEl = document.getElementById('memo-search');
  const tagsEl = document.getElementById('memo-tags');
  const listEl = document.getElementById('memo-list');
  const relockBtn = document.getElementById('memo-relock');

  let digits = '';
  let busy = false;
  let unlockedNotes = null;
  let activeTag = '全部';
  let failCount = 0;
  let cooldownUntil = 0;
  let cooldownTimer = null;
  let hiddenSince = 0;
  let cachedBundle = null;
  let lastCols = 0;

  function getColumnCount() {
    const w = window.innerWidth || 1200;
    if (w >= 1024) return 3;
    if (w >= 640) return 2;
    return 1;
  }

  function createClockIcon() {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '12');
    svg.setAttribute('height', '12');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    c.setAttribute('cx', '12');
    c.setAttribute('cy', '12');
    c.setAttribute('r', '9');
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p.setAttribute('d', 'M12 7v5l3 2');
    svg.appendChild(c);
    svg.appendChild(p);
    return svg;
  }

  function b64ToBytes(b64) {
    const bin = atob(b64);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return arr;
  }

  function formatDate(d) {
    return (d || '').replace(/-/g, ' · ');
  }

  function setStatus(msg, kind = '') {
    statusEl.textContent = msg || '\u00a0';
    statusEl.className = 'memo-status' + (kind ? ' is-' + kind : '');
  }

  function renderDots() {
    dots.forEach((d, i) => {
      d.classList.toggle('filled', i < digits.length);
      d.classList.toggle('active', i === digits.length && !busy);
    });
  }

  function shake() {
    dotsWrap.classList.remove('shake');
    void dotsWrap.offsetWidth;
    dotsWrap.classList.add('shake');
  }

  async function loadBundle() {
    if (cachedBundle) return cachedBundle;
    const res = await fetch(root.dataset.src + '?t=' + Date.now(), { cache: 'no-store' });
    if (!res.ok) throw new Error('load_failed');
    cachedBundle = await res.json();
    return cachedBundle;
  }

  async function decryptWithPin(pin) {
    const bundle = await loadBundle();
    const enc = new TextEncoder();
    const baseKey = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveKey']);
    const aesKey = await crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt: b64ToBytes(bundle.salt), iterations: bundle.iter, hash: 'SHA-256' },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['decrypt']
    );
    const plainBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: b64ToBytes(bundle.iv) },
      aesKey,
      b64ToBytes(bundle.data)
    );
    return JSON.parse(new TextDecoder().decode(plainBuf));
  }

  function startCooldown() {
    cooldownUntil = Date.now() + COOLDOWN_MS;
    clearInterval(cooldownTimer);
    const tick = () => {
      const left = Math.ceil((cooldownUntil - Date.now()) / 1000);
      if (left <= 0) {
        clearInterval(cooldownTimer);
        failCount = 0;
        setStatus('');
      } else {
        setStatus(`尝试次数过多，请 ${left} 秒后再试`, 'error');
      }
    };
    tick();
    cooldownTimer = setInterval(tick, 500);
  }

  function lockNow(message = '') {
    unlockedNotes = null;
    digits = '';
    activeTag = '全部';
    searchEl.value = '';
    listEl.innerHTML = '';
    tagsEl.innerHTML = '';
    readerEl.hidden = true;
    lockEl.hidden = false;
    renderDots();
    setStatus(message);
  }

  function renderTags() {
    const notes = unlockedNotes || [];
    const filterSet = new Set(['全部']);
    // Prefer distinct moods; include extra tags only when they don't cover every note redundantly
    notes.forEach(n => { if (n.mood) filterSet.add(n.mood); });
    const tagCounts = {};
    notes.forEach(n => (n.tags || []).forEach(t => { tagCounts[t] = (tagCounts[t] || 0) + 1; }));
    Object.entries(tagCounts).forEach(([t, cnt]) => {
      if (cnt < notes.length || filterSet.size <= 1) filterSet.add(t);
    });

    tagsEl.innerHTML = '';
    if (filterSet.size <= 1) return;
    filterSet.forEach(tag => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'memo-filter-tab' + (tag === activeTag ? ' is-active' : '');
      btn.textContent = tag;
      btn.addEventListener('click', () => {
        activeTag = tag;
        renderTags();
        renderList();
      });
      tagsEl.appendChild(btn);
    });
  }

  function openLightbox(src, alt) {
    const lb = document.createElement('div');
    lb.className = 'memo-lightbox';
    const big = document.createElement('img');
    big.src = src;
    big.alt = alt || '';
    lb.appendChild(big);
    lb.addEventListener('click', () => lb.remove());
    document.body.appendChild(lb);
  }

  function renderList() {
    const kw = (searchEl.value || '').trim().toLowerCase();
    const filtered = (unlockedNotes || []).filter(n => {
      const matchTag = activeTag === '全部' || n.mood === activeTag || (n.tags || []).includes(activeTag);
      if (!matchTag) return false;
      if (!kw) return true;
      return (n.title + ' ' + n.excerpt + ' ' + (n.mood || '') + ' ' + (n.tags || []).join(' ')).toLowerCase().includes(kw);
    });

    listEl.innerHTML = '';
    if (!filtered.length) {
      const empty = document.createElement('div');
      empty.className = 'memo-empty';
      empty.textContent = '没有找到符合的片段';
      listEl.appendChild(empty);
      return;
    }

    const cols = getColumnCount();
    lastCols = cols;
    const colEls = [];
    const colWeights = [];
    for (let i = 0; i < cols; i++) {
      const col = document.createElement('div');
      col.className = 'memo-col';
      listEl.appendChild(col);
      colEls.push(col);
      colWeights.push(0);
    }

    filtered.forEach((n, idx) => {
      const card = document.createElement('article');
      card.className = 'memo-card';

      const h2 = document.createElement('h2');
      h2.className = 'memo-card-title';
      h2.textContent = n.title;

      const body = document.createElement('div');
      body.className = 'memo-card-body';
      body.innerHTML = n.html;
      const hasImg = body.querySelectorAll('.memo-figure img').length > 0;
      body.querySelectorAll('.memo-figure img').forEach(img => {
        img.addEventListener('click', () => openLightbox(img.src, img.alt));
      });

      const footer = document.createElement('footer');
      footer.className = 'memo-card-footer';

      const timeEl = document.createElement('time');
      timeEl.className = 'memo-card-date';
      timeEl.appendChild(createClockIcon());
      const timeText = document.createElement('span');
      timeText.textContent = formatDate(n.date);
      timeEl.appendChild(timeText);
      footer.appendChild(timeEl);

      if (n.mood) {
        const moodEl = document.createElement('span');
        moodEl.className = 'memo-card-mood';
        moodEl.textContent = n.mood;
        footer.appendChild(moodEl);
      }

      card.appendChild(h2);
      card.appendChild(body);
      card.appendChild(footer);

      let targetCol = idx;
      if (idx >= cols) {
        targetCol = 0;
        for (let c = 1; c < cols; c++) {
          if (colWeights[c] < colWeights[targetCol]) targetCol = c;
        }
      }
      colEls[targetCol].appendChild(card);
      const est = 120 + Math.ceil(((n.excerpt || '').length || 30) / 22) * 26 + (hasImg ? 250 : 0);
      colWeights[targetCol] += est;
    });
  }

  async function tryUnlock() {
    if (Date.now() < cooldownUntil) {
      digits = '';
      renderDots();
      return;
    }
    busy = true;
    renderDots();
    setStatus('正在验证口令…', 'info');
    try {
      const payload = await decryptWithPin(digits);
      unlockedNotes = Array.isArray(payload.notes) ? payload.notes : [];
      failCount = 0;
      digits = '';
      metaEl.textContent = `${unlockedNotes.length} 篇`;
      lockEl.hidden = true;
      readerEl.hidden = false;
      setStatus('');
      renderTags();
      renderList();
    } catch (err) {
      digits = '';
      renderDots();
      shake();
      if (err && err.message === 'load_failed') {
        setStatus('数据加载失败，请稍后刷新重试', 'error');
      } else {
        failCount += 1;
        if (failCount >= MAX_FAILS) {
          startCooldown();
        } else {
          setStatus(`口令不正确（还可再试 ${MAX_FAILS - failCount} 次）`, 'error');
        }
      }
    } finally {
      busy = false;
      renderDots();
    }
  }

  function pushKey(k) {
    if (busy || !lockEl || lockEl.hidden) return;
    if (Date.now() < cooldownUntil) return;
    if (k === 'clear') {
      digits = '';
      setStatus('');
      renderDots();
      return;
    }
    if (k === 'back') {
      digits = digits.slice(0, -1);
      renderDots();
      return;
    }
    if (/^\d$/.test(k) && digits.length < 4) {
      digits += k;
      renderDots();
      if (digits.length === 4) {
        tryUnlock();
      }
    }
  }

  const onPadClick = e => {
    const btn = e.target.closest('.memo-key');
    if (!btn) return;
    pushKey(btn.dataset.k);
  };

  const onKeyDown = e => {
    if (!lockEl || lockEl.hidden) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (/^\d$/.test(e.key)) {
      e.preventDefault();
      pushKey(e.key);
    } else if (e.key === 'Backspace') {
      e.preventDefault();
      pushKey('back');
    } else if (e.key === 'Escape') {
      pushKey('clear');
    }
  };

  const onVisibility = () => {
    if (document.hidden) {
      hiddenSince = Date.now();
    } else if (unlockedNotes && hiddenSince && Date.now() - hiddenSince > AUTO_LOCK_MS) {
      lockNow('页面静置超时，已自动锁定');
    }
  };

  const onPjaxSend = () => {
    if (unlockedNotes) lockNow();
  };

  const onResize = () => {
    if (!unlockedNotes) return;
    const cols = getColumnCount();
    if (cols !== lastCols) renderList();
  };

  padEl.addEventListener('click', onPadClick);
  document.addEventListener('keydown', onKeyDown);
  searchEl.addEventListener('input', renderList);
  relockBtn.addEventListener('click', () => lockNow('已重新锁定'));
  document.addEventListener('visibilitychange', onVisibility);
  document.addEventListener('pjax:send', onPjaxSend);
  window.addEventListener('resize', onResize);

  window.__memoCleanup = () => {
    clearInterval(cooldownTimer);
    padEl.removeEventListener('click', onPadClick);
    document.removeEventListener('keydown', onKeyDown);
    searchEl.removeEventListener('input', renderList);
    document.removeEventListener('visibilitychange', onVisibility);
    document.removeEventListener('pjax:send', onPjaxSend);
    window.removeEventListener('resize', onResize);
    unlockedNotes = null;
  };

  renderDots();
})();
