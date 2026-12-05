'use strict';

// 主界面：最近 / 常用、全部应用（分页）、编辑模式，以及右键菜单
(function (NL) {
  const { api, S, h, svg, tileIcon, showToast, cols, perPage, pageCount, panel, content } = NL;

  function setData(d) {
    if (d) S.data = d;
    if (S.page >= pageCount()) S.page = pageCount() - 1;
    render();
  }

  function render() {
    const st = S.data.settings || {};
    panel.style.setProperty('--w', (Number(st.panelWidth) || 800) + 'px');
    panel.style.setProperty('--cols', String(cols()));
    NL.applyLook();
    const searchFocused = document.activeElement && document.activeElement.id === 'add-search';
    content.replaceChildren(S.view === 'add' ? NL.renderAdd() : S.view === 'settings' ? NL.renderSettings() : renderMain());
    if (searchFocused) {
      const s = document.getElementById('add-search');
      if (s) { s.focus(); s.setSelectionRange(s.value.length, s.value.length); }
    }
  }

  function segBtn(id, label) {
    return h('button', {
      class: 'seg-btn' + (S.tab === id ? ' on' : ''),
      'aria-pressed': S.tab === id ? 'true' : 'false',
      onclick: () => { S.tab = id; render(); }
    }, label);
  }

  function renderMain() {
    const d = S.data;
    const frag = document.createDocumentFragment();

    const left = S.edit
      ? h('div', { class: 'hl' },
        h('span', { class: 'chip', text: '编辑模式' }),
        h('span', { class: 'hint', text: '点 − 移除（不会卸载）· 拖动排序' }))
      : h('div', { class: 'seg', role: 'group', 'aria-label': '最近与常用' },
        segBtn('recent', '最近使用'), segBtn('frequent', '最常用'));
    const right = h('div', { class: 'hr' },
      S.edit ? null : h('span', { class: 'esc' }, h('kbd', { text: 'Esc' }), '关闭'),
      S.edit ? null : h('button', {
        class: 'icon-btn' + (S.refreshing ? ' spinning' : ''),
        'aria-label': '刷新应用列表', title: '刷新应用列表（F5）',
        disabled: S.refreshing ? true : null,
        onclick: refresh
      }, svg('refresh', 16)),
      S.edit ? h('button', { class: 'btn', onclick: NL.openSettings }, svg('sliders', 16), '外观') : null,
      // 主界面最主要的操作用主色实心按钮；编辑模式里让给「完成」
      h('button', { class: S.edit ? 'btn' : 'btn primary', onclick: NL.openAdd }, svg('plus', 16), '添加应用'),
      S.edit
        ? h('button', { class: 'btn primary', onclick: () => setEdit(false) }, '完成')
        : h('button', { class: 'btn', onclick: () => setEdit(true) }, svg('edit', 16), '编辑'));
    frag.append(h('header', { class: 'head' }, left, right));

    // 最近使用 / 最常用
    const byKey = new Map(d.items.map((i) => [i.key, i]));
    const keys = (S.tab === 'recent' ? d.recent : d.frequent).slice(0, cols());
    const stripItems = keys.map((k) => byKey.get(k)).filter(Boolean);
    const strip = h('div', { class: 'strip' + (S.edit ? ' dim' : '') });
    if (stripItems.length === 0) {
      strip.append(h('div', {
        class: 'strip-empty',
        text: S.tab === 'recent'
          ? '从启动台打开过的应用会显示在这里'
          : '打开次数多的应用会自动排在这里，也可以右键图标「固定到最常用」'
      }));
    } else {
      for (const it of stripItems) strip.append(tile(it, 44, 'strip'));
    }
    frag.append(strip);

    // 全部应用
    const pages = pageCount();
    if (S.page >= pages) S.page = pages - 1;
    frag.append(h('div', { class: 'row-title' },
      h('h2', { text: '全部应用' }),
      h('span', { class: 'count', text: d.loading ? '正在读取开始菜单里的应用…' : d.items.length + ' 个' })));

    frag.append(buildGrid());

    // 分页圆点（编辑时可以把图标拖到圆点上翻页）
    const dots = h('div', { class: 'dots' });
    if (pages > 1) {
      for (let i = 0; i < pages; i++) {
        const dot = h('button', {
          class: 'dot' + (i === S.page ? ' on' : ''),
          'aria-label': '第 ' + (i + 1) + ' 页',
          'aria-current': i === S.page ? 'page' : null,
          onclick: () => goPage(i)
        }, h('span'));
        dot.addEventListener('dragover', (e) => {
          if (!S.dragKey) return;
          e.preventDefault();
          if (S.page !== i) goPage(i);
        });
        dot.addEventListener('drop', (e) => {
          if (!S.dragKey) return;
          e.preventDefault();
          const first = d.items[i * perPage()];
          moveItem(S.dragKey, first ? first.key : '__end__');
        });
        dots.append(dot);
      }
    }
    frag.append(dots);
    return frag;
  }

  // 当前页的图标网格（翻页时只换这一块，不重画整个界面）
  function buildGrid() {
    const d = S.data;
    const pages = pageCount();
    const grid = h('div', { class: 'grid' });
    const slice = d.items.slice(S.page * perPage(), (S.page + 1) * perPage());
    for (const it of slice) grid.append(tile(it, 52, 'grid'));
    if (S.edit && S.page === pages - 1 && slice.length < perPage()) {
      grid.append(h('button', { class: 'tile add-slot', onclick: NL.openAdd },
        h('span', { class: 'tile-ic', style: 'width:52px;height:52px' }, svg('plus', 22)),
        h('span', { class: 'name', text: '添加' })));
    }
    if (!d.loading && d.items.length === 0) {
      grid.append(h('div', { class: 'grid-empty', text: '启动台是空的，点右上角「添加应用」把常用软件放进来' }));
    }
    return grid;
  }

  // 提前解码相邻两页的图标，翻过去时不用现场解码图片（现场解码会让动画头几帧卡住）
  const warmed = new Set();
  function warmNeighbors() {
    const items = S.data.items || [];
    for (const p of [S.page - 1, S.page + 1]) {
      for (const it of items.slice(p * perPage(), (p + 1) * perPage())) {
        if (p < 0 || !it.icon || warmed.has(it.icon)) continue;
        warmed.add(it.icon);
        const img = new Image();
        img.src = it.icon;
        if (img.decode) img.decode().catch(() => {});
      }
    }
  }

  function tile(it, size, where) {
    const editing = S.edit && where === 'grid';
    const el = h(editing ? 'div' : 'button', {
      class: 'tile' + (editing ? ' editing' : ''),
      'data-key': it.key,
      title: it.name,
      tabindex: editing ? '0' : null
    });
    const ic = tileIcon(it, size);
    el.append(ic, h('span', { class: 'name' + (it.isNew ? ' new' : ''), text: it.name, title: it.isNew ? '新安装' : null }));

    if (editing) {
      ic.append(h('button', {
        class: 'minus',
        'aria-label': '从启动台移除 ' + it.name,
        onclick: (e) => { e.stopPropagation(); removeItem(it.key); }
      }, svg('minus', 10)));
      el.draggable = true;
      el.addEventListener('dragstart', (e) => {
        S.dragKey = it.key;
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', it.key);
        el.classList.add('dragging');
      });
      el.addEventListener('dragend', () => { S.dragKey = null; el.classList.remove('dragging'); });
      el.addEventListener('dragover', (e) => {
        if (S.dragKey && S.dragKey !== it.key) { e.preventDefault(); el.classList.add('drop-target'); }
      });
      el.addEventListener('dragleave', () => el.classList.remove('drop-target'));
      el.addEventListener('drop', (e) => {
        el.classList.remove('drop-target');
        if (!S.dragKey) return;
        e.preventDefault();
        if (S.dragKey !== it.key) moveItem(S.dragKey, it.key);
      });
    } else {
      el.addEventListener('click', () => api.launch(it.key));
    }
    el.addEventListener('contextmenu', (e) => { e.preventDefault(); openMenu(it, e.clientX, e.clientY); });
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Delete') { e.preventDefault(); removeItem(it.key); }
      else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
        e.preventDefault();
        const r = el.getBoundingClientRect();
        openMenu(it, r.left + r.width / 2, r.top + r.height / 2);
      }
    });
    return el;
  }

  /* ---------- 操作 ---------- */

  async function refresh() {
    if (S.refreshing) return;
    S.refreshing = true;
    render();
    let res = null;
    try { res = await api.rescan(); } catch (_) { res = null; }
    S.refreshing = false;
    if (res && res.data) S.data = res.data;
    if (S.page >= pageCount()) S.page = pageCount() - 1;
    render();
    if (!res) { showToast({ text: '刷新失败，请稍后再试', ms: 3000 }); return; }
    if (res.added && res.added.length) {
      const names = res.added.slice(0, 3).join('、') + (res.added.length > 3 ? ' 等 ' + res.added.length + ' 个' : '');
      showToast({ text: '已刷新，新增：' + names, ms: 4000 });
    } else {
      showToast({ text: '已刷新，没有发现新安装的应用', ms: 2500 });
    }
  }

  function goPage(p) {
    if (p < 0 || p >= pageCount() || p === S.page) return false;
    const dir = p > S.page ? 1 : -1;
    const oldGrid = S.view === 'main' ? content.querySelector('.grid') : null;
    S.page = p;
    if (!oldGrid) { render(); return true; }
    // 上一段动画没放完时，旧页此刻的位置（要在移出页面前读）
    const startX = currentX(oldGrid);
    // 只换图标网格和圆点高亮，其它部分不动，翻页时主线程几乎不卡
    const newGrid = buildGrid();
    oldGrid.replaceWith(newGrid);
    content.querySelectorAll('.dots .dot').forEach((dot, i) => {
      dot.classList.toggle('on', i === p);
      if (i === p) dot.setAttribute('aria-current', 'page'); else dot.removeAttribute('aria-current');
    });
    slidePage(oldGrid, newGrid, dir, startX);
    warmNeighbors();
    return true;
  }

  /* ---------- 翻页动画 ----------
     旧页往一边滑出、新页同时从另一边滑入（往后翻向左滑，往前翻向右滑）。
     做法：重画后把旧网格作为“残影”叠回原位置，两者一起平移，结束后删掉残影。
     动画没放完又翻页：直接结束上一段，从当前页开始新动画，不排队。
     系统开了“减少动画”时只做淡入淡出，不平移。
     帧数和「背景渲染 → 实时渲染」的帧数设置同步（30 / 60 / 120），最高不超过显示器刷新率；
     用静态截图背景时没有帧数设置，按显示器满帧播放。所以动画由程序按帧数自己推进，不用 el.animate。 */

  let pageAnim = null; // 正在进行的翻页动画：{ ghost, grid, raf }

  function stopPageAnim() {
    if (!pageAnim) return;
    cancelAnimationFrame(pageAnim.raf);
    pageAnim.ghost.remove();
    pageAnim.grid.classList.remove('paging');
    pageAnim.grid.style.transform = '';
    pageAnim.grid.style.opacity = '';
    pageAnim = null;
  }

  // 动画帧数：实时背景开着时用设置里的帧数，否则 0（不限，跟显示器走）
  function pageFps() {
    const st = S.data.settings || {};
    return st.bgMode === 'live' ? (Number(st.liveFps) || 60) : 0;
  }

  // 显示器每次刷新的间隔（毫秒），从动画时的实际帧间隔里估出来；还没测到时当 60Hz
  let vsyncMs = 1000 / 60;
  let vsyncSeen = false;
  function noteVsync(d) {
    if (!(d > 2 && d < 40)) return;
    if (!vsyncSeen) { vsyncMs = d; vsyncSeen = true; return; }
    if (d > vsyncMs * 1.5) return; // 偶尔掉帧的间隔不算
    vsyncMs = vsyncMs * 0.8 + d * 0.2;
  }
  // 每隔几次刷新画一帧：比如 60Hz 屏设 30 帧就是每 2 次画 1 次；设的帧数比屏幕还高就每次都画
  function strideFor(fps) {
    if (!fps) return 1;
    return Math.max(1, Math.round(1000 / fps / vsyncMs));
  }

  // 缓动曲线 cubic-bezier(0.2, 0.8, 0.2, 1)：先快后慢。输入时间进度 0~1，输出位置进度 0~1
  function easeOut(t) {
    const x1 = 0.2, y1 = 0.8, x2 = 0.2, y2 = 1;
    const bx = (u) => 3 * x1 * u * (1 - u) * (1 - u) + 3 * x2 * u * u * (1 - u) + u * u * u;
    const by = (u) => 3 * y1 * u * (1 - u) * (1 - u) + 3 * y2 * u * u * (1 - u) + u * u * u;
    let lo = 0, hi = 1, u = t;
    for (let i = 0; i < 20; i++) { // 二分求出时间进度 t 对应的曲线参数 u
      u = (lo + hi) / 2;
      if (bx(u) < t) lo = u; else hi = u;
    }
    return by(u);
  }

  // 元素此刻在横向上的实际偏移（动画进行到一半时用）
  function currentX(el) {
    const t = getComputedStyle(el).transform;
    if (!t || t === 'none') return 0;
    return new DOMMatrixReadOnly(t).m41;
  }

  // startX：上一段动画没放完时旧页此刻的位置，旧页从这里接着滑走，不会先跳回原位
  function slidePage(oldGrid, newGrid, dir, startX) {
    // 上一段动画的残影可能还挂着，先清掉
    stopPageAnim();

    // 残影：放在新网格的位置上，不可点击、读屏跳过
    const box = content.getBoundingClientRect();
    const r = newGrid.getBoundingClientRect(); // 新网格没有动画，这就是它的正常位置
    Object.assign(oldGrid.style, {
      position: 'absolute',
      left: (r.left - box.left) + 'px',
      top: (r.top - box.top) + 'px',
      width: r.width + 'px',
      height: r.height + 'px',
      margin: '0',
      pointerEvents: 'none'
    });
    // 换成 grid-ghost 类：样式不变，但不再被当成“当前网格”（键盘选图标、移除动画都只找 .grid）
    oldGrid.className = 'grid-ghost';
    oldGrid.inert = true;
    oldGrid.setAttribute('aria-hidden', 'true');
    content.append(oldGrid);

    const reduce = reduceMotion();
    const duration = reduce ? 150 : 250;
    // 平移距离 = 网格宽度 + 两侧留白，保证旧页完全滑出面板
    const dist = r.width + 48;
    const fps = pageFps();

    // 把动画画到进度 k（0~1）
    function draw(k) {
      const e = easeOut(k);
      if (reduce) {
        oldGrid.style.opacity = String(1 - e);
        newGrid.style.opacity = String(e);
      } else {
        oldGrid.style.transform = 'translateX(' + (startX + (-dir * dist - startX) * e) + 'px)';
        newGrid.style.transform = 'translateX(' + (dir * dist * (1 - e)) + 'px)';
      }
    }

    // paging 类让新旧两页各自单独成层（will-change），平移时只挪图层、不重画图标
    newGrid.classList.add('paging');
    draw(0);
    const t0 = performance.now();
    let prev = t0, n = 0;
    const cur = pageAnim = { ghost: oldGrid, grid: newGrid, raf: 0 };
    const step = (now) => {
      if (pageAnim !== cur) return;
      const k = Math.min(1, (now - t0) / duration);
      if (k >= 1) { stopPageAnim(); return; }
      noteVsync(now - prev);
      prev = now;
      // 限帧：每隔固定几次屏幕刷新画一帧，保证帧与帧的间隔一样长。
      // 不按毫秒卡间隔，因为设定帧数和显示器刷新率不成整数倍时（比如 144Hz 屏设 120 帧），
      // 那样会一会儿隔一次刷新、一会儿隔两次，看起来反而一顿一顿的。
      if (++n % strideFor(fps) === 0) draw(k);
      cur.raf = requestAnimationFrame(step);
    };
    cur.raf = requestAnimationFrame(step);
  }

  function setEdit(v) {
    S.edit = v;
    closeMenu();
    render();
  }

  async function moveItem(src, dst) {
    S.dragKey = null;
    setData(await api.move(src, dst));
  }

  /* ---------- 移除动画 ----------
     被删的图标先缩小淡出，删完重画后，其余图标从旧位置滑到新位置（FLIP 做法：
     先记下旧位置，重画后用 transform 把它们“放回”旧位置，再动画归零）。 */

  const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  function gridRects() {
    const m = new Map();
    for (const el of content.querySelectorAll('.grid .tile[data-key]')) m.set(el.dataset.key, el.getBoundingClientRect());
    return m;
  }

  function animateOut(els) {
    if (!els.length) return Promise.resolve();
    const reduce = reduceMotion();
    const jobs = els.map((el) => {
      el.style.pointerEvents = 'none';
      const a = el.animate(reduce
        ? [{ opacity: 1 }, { opacity: 0 }]
        : [{ opacity: 1, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(0.4)' }],
      { duration: reduce ? 120 : 220, easing: 'cubic-bezier(0.4, 0, 1, 1)', fill: 'forwards' });
      return a.finished.catch(() => {});
    });
    // 万一动画没触发结束（比如元素已被移出页面），最多等 300ms
    return Promise.race([Promise.all(jobs), wait(300)]);
  }

  function slideIn(before) {
    if (reduceMotion()) return;
    for (const el of content.querySelectorAll('.grid .tile[data-key]')) {
      const old = before.get(el.dataset.key);
      if (!old) {
        // 从下一页补上来的图标：淡入
        el.animate([{ opacity: 0, transform: 'scale(0.8)' }, { opacity: 1, transform: 'scale(1)' }],
          { duration: 240, easing: 'ease-out' });
        continue;
      }
      const now = el.getBoundingClientRect();
      const dx = old.left - now.left, dy = old.top - now.top;
      if (!dx && !dy) continue;
      el.animate([{ transform: 'translate(' + dx + 'px,' + dy + 'px)' }, { transform: 'none' }],
        { duration: 280, easing: 'cubic-bezier(0.2, 0.9, 0.25, 1)' });
    }
  }

  async function removeItem(key) {
    const it = S.data.items.find((i) => i.key === key);
    if (!it || S.removing) return;   // 上一个还在动画中，先不接新的
    closeMenu();
    S.removing = true;
    let index;
    try {
      const els = [...content.querySelectorAll('.tile[data-key="' + CSS.escape(key) + '"]')];
      const before = gridRects();
      [index] = await Promise.all([api.remove(key), animateOut(els)]);
      S.data.items = S.data.items.filter((i) => i.key !== key);
      S.data.recent = S.data.recent.filter((k) => k !== key);
      S.data.frequent = S.data.frequent.filter((k) => k !== key);
      for (const c of S.data.catalog) if (c.key === key) c.added = false;
      setData();
      slideIn(before);
    } finally {
      S.removing = false;
    }
    showToast({ item: it, text: '已从启动台移除「' + it.name + '」', undo: { key, index }, ms: 5000 });
  }

  /* ---------- 右键菜单 ---------- */

  function openMenu(it, x, y) {
    closeMenu();
    const m = h('div', { class: 'menu', role: 'menu', 'aria-label': it.name });
    const add = (icon, label, fn, opt) => {
      opt = opt || {};
      m.append(h('button', {
        class: 'mi' + (opt.danger ? ' danger' : ''),
        role: 'menuitem',
        disabled: opt.disabled ? true : null,
        onclick: () => { closeMenu(); fn(); }
      }, svg(icon, 16), h('span', { class: 'ml', text: label }), opt.key ? h('span', { class: 'mk', text: opt.key }) : null));
    };
    add('open', '打开', () => api.launch(it.key), { key: 'Enter' });
    add('shield', '以管理员身份运行', () => api.runAsAdmin(it.key), { disabled: !it.hasPath });
    add('folder', '打开文件所在位置', () => api.openLocation(it.key), { disabled: !it.hasPath });
    add('pin', it.pinned ? '从「最常用」取消固定' : '固定到「最常用」', async () => setData(await api.togglePin(it.key)));
    add('image', '导出高清图标（给 Nexus 用）', async () => {
      showToast({ text: '正在导出「' + it.name + '」的高清图标…', ms: 3000 });
      const r = await api.exportIcon(it.key);
      if (!r || !r.ok) showToast({ text: (r && r.error) || '导出失败', ms: 4000 });
    }, { disabled: it.kind === 'url' });
    m.append(h('div', { class: 'sep' }));
    add('remove', '从启动台移除', () => removeItem(it.key), { danger: true, key: 'Delete' });
    if (it.kind === 'app') add('trash', '卸载应用…', () => api.uninstall(it.key));
    document.body.append(m);
    const r = m.getBoundingClientRect();
    m.style.left = Math.max(8, Math.min(x, window.innerWidth - r.width - 8)) + 'px';
    m.style.top = Math.max(8, Math.min(y, window.innerHeight - r.height - 8)) + 'px';
    S.menu = m;
    const first = m.querySelector('button:not([disabled])');
    if (first) first.focus();
  }

  function closeMenu() {
    if (S.menu) { S.menu.remove(); S.menu = null; }
  }

  Object.assign(NL, { setData, render, refresh, goPage, setEdit, closeMenu });
})(window.NL);
