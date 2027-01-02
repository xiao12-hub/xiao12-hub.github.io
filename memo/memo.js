(() => {
  const MAX_FAILS = 5;
  const COOLDOWN_MS = 30000;
  const AUTO_LOCK_MS = 5 * 60 * 1000;

  // Clean up previous listeners if PJAX re-mounts this page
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

  function b64ToBytes(b64) {
    const bin = atob(b64);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return arr;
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
    const tagSet = new Set(['全部']);
    (unlockedNotes || []).forEach(n => {
      if (n.mood) tagSet.add(n.mood);
      (n.tags || []).forEach(t => tagSet.add(t));
    });
    tagsEl.innerHTML = '';
    if (tagSet.size <= 1) return;
    tagSet.forEach(tag => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'memo-tag-pill' + (tag === activeTag ? ' is-active' : '');
      btn.textContent = tag;
      btn.addEventListener('click', () => {
        activeTag = tag;
        renderTags();
        renderList();
      });
      tagsEl.appendChild(btn);
    });
  }

  function renderList() {
    const kw = (searchEl.value || '').trim().toLowerCase();
    const filtered = (unlockedNotes || []).filter(n => {
      const matchTag = activeTag === '全部' || n.mood === activeTag || (n.tags || []).includes(activeTag);
      if (!matchTag) return false;
      if (!kw) return true;
      return (n.title + ' ' + n.excerpt + ' ' + (n.tags || []).join(' ')).toLowerCase().includes(kw);
    });

    listEl.innerHTML = '';
    if (!filtered.length) {
      const empty = document.createElement('div');
      empty.className = 'memo-empty';
      empty.textContent = '暂无匹配的记录';
      listEl.appendChild(empty);
      return;
    }

    filtered.forEach((n, idx) => {
      const card = document.createElement('article');
      card.className = 'memo-card' + (idx === 0 ? ' is-open' : '');

      const head = document.createElement('button');
      head.type = 'button';
      head.className = 'memo-card-head';
      head.setAttribute('aria-expanded', idx === 0 ? 'true' : 'false');

      const titleWrap = document.createElement('div');
      titleWrap.className = 'memo-card-title-wrap';
      const h3 = document.createElement('h3');
      h3.className = 'memo-card-title';
      h3.textContent = n.title;
      const meta = document.createElement('div');
      meta.className = 'memo-card-meta';
      const parts = [n.date];
      if (n.mood) parts.push('心情 · ' + n.mood);
      (n.tags || []).forEach(t => parts.push('#' + t));
      parts.filter(Boolean).forEach(text => {
        const sp = document.createElement('span');
        sp.className = 'memo-meta-item';
        sp.textContent = text;
        meta.appendChild(sp);
      });
      titleWrap.appendChild(h3);
      titleWrap.appendChild(meta);

      const caret = document.createElement('span');
      caret.className = 'memo-card-caret';
      caret.textContent = idx === 0 ? '收起' : '展开';

      head.appendChild(titleWrap);
      head.appendChild(caret);

      const body = document.createElement('div');
      body.className = 'memo-card-body';
      body.innerHTML = n.html;
      body.querySelectorAll('.memo-figure img').forEach(img => {
        img.addEventListener('click', () => {
          const lb = document.createElement('div');
          lb.className = 'memo-lightbox';
          const big = document.createElement('img');
          big.src = img.src;
          big.alt = img.alt || '';
          lb.appendChild(big);
          lb.addEventListener('click', () => lb.remove());
          document.body.appendChild(lb);
        });
      });

      head.addEventListener('click', () => {
        const open = card.classList.toggle('is-open');
        head.setAttribute('aria-expanded', open ? 'true' : 'false');
        caret.textContent = open ? '收起' : '展开';
      });

      card.appendChild(head);
      card.appendChild(body);
      listEl.appendChild(card);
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
      metaEl.textContent = `共 ${unlockedNotes.length} 篇`;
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

  padEl.addEventListener('click', onPadClick);
  document.addEventListener('keydown', onKeyDown);
  searchEl.addEventListener('input', renderList);
  relockBtn.addEventListener('click', () => lockNow('已重新锁定'));
  document.addEventListener('visibilitychange', onVisibility);
  document.addEventListener('pjax:send', onPjaxSend);

  window.__memoCleanup = () => {
    clearInterval(cooldownTimer);
    padEl.removeEventListener('click', onPadClick);
    document.removeEventListener('keydown', onKeyDown);
    searchEl.removeEventListener('input', renderList);
    document.removeEventListener('visibilitychange', onVisibility);
    document.removeEventListener('pjax:send', onPjaxSend);
    unlockedNotes = null;
  };

  renderDots();
})();
