'use strict';

// 「外观」设置页（编辑模式里进入）：改动实时生效，并保存到主进程
(function (NL) {
  const { api, S, h, svg } = NL;


  function openSettings() { NL.closeMenu(); S.view = 'settings'; NL.render(); }
  function closeSettings() { S.view = 'main'; NL.render(); }

  // 拖滑杆时频繁变化：稍微合并一下再发给主进程，而且不重绘（避免打断拖动）
  const pending = {};
  function sendSetting(key, value, rerender) {
    clearTimeout(pending[key]);
    pending[key] = setTimeout(async () => {
      const d = await api.setSetting(key, value);
      if (!d) return;
      if (rerender) NL.setData(d);
      else S.data.settings = d.settings;
    }, rerender ? 0 : 60);
  }

  function row(label, note, ...rest) {
    return h('div', { class: 'set-row' },
      h('div', { class: 'set-label' }, h('span', { text: label }), note ? h('span', { class: 'set-note', text: note }) : null),
      ...rest);
  }

  function rangeRow(label, key, min, max, step, fmt, note) {
    const st = S.data.settings;
    const val = h('span', { class: 'set-val', text: fmt(st[key]) });
    const input = h('input', { type: 'range', min: String(min), max: String(max), step: String(step), 'aria-label': label });
    input.value = String(st[key]);
    input.addEventListener('input', () => {
      const v = Number(input.value);
      S.data.settings[key] = v;
      val.textContent = fmt(v);
      NL.applyLook();
      sendSetting(key, v, false);
    });
    return row(label, note, input, val);
  }

  function glassRow() {
    const st = S.data.settings;
    const glassOn = st.glass !== false;
    const gVal = h('span', { class: 'set-val', text: glassOn ? String(st.glassStrength) : '关闭' });
    const gRange = h('input', { type: 'range', min: '0', max: '60', step: '1', 'aria-label': '折射强度' });
    gRange.value = String(st.glassStrength);
    gRange.disabled = !glassOn;
    gRange.addEventListener('input', () => {
      const v = Number(gRange.value);
      S.data.settings.glassStrength = v;
      gVal.textContent = String(v);
      NL.applyLook();
      sendSetting('glassStrength', v, false);
    });
    const gSwitch = h('button', {
      class: 'switch', role: 'switch', 'aria-checked': glassOn ? 'true' : 'false', 'aria-label': '液态玻璃',
      onclick: () => {
        const on = S.data.settings.glass === false;
        S.data.settings.glass = on;
        gSwitch.setAttribute('aria-checked', on ? 'true' : 'false');
        gRange.disabled = !on;
        gVal.textContent = on ? String(S.data.settings.glassStrength) : '关闭';
        NL.applyLook();
        sendSetting('glass', on, false);
      }
    });
    return row('液态玻璃', '边缘真实折射，无描边', h('div', { class: 'set-ctl with-switch' }, gSwitch, gRange), gVal);
  }

  // 文字光晕：字边缘一圈向外渐淡的黑色（样式见 style.css 的 .text-halo）
  function textHaloRow() {
    const on = S.data.settings.textHalo !== false;
    const val = h('span', { class: 'set-val', text: on ? '开启' : '关闭' });
    const sw = h('button', {
      class: 'switch', role: 'switch', 'aria-checked': on ? 'true' : 'false', 'aria-label': '文字光晕',
      onclick: () => {
        const next = S.data.settings.textHalo === false;
        S.data.settings.textHalo = next;
        sw.setAttribute('aria-checked', next ? 'true' : 'false');
        val.textContent = next ? '开启' : '关闭';
        NL.applyLook();
        sendSetting('textHalo', next, false);
      }
    });
    return row('文字光晕', '字边缘加一圈渐淡的黑色', h('div', { class: 'set-ctl' }, sw), val);
  }


  function widthRow() {
    const st = S.data.settings;
    const widths = h('div', { class: 'seg', role: 'group', 'aria-label': '面板宽度' });
    for (const [label, v] of [['窄', 720], ['适中', 800], ['宽', 960]]) {
      widths.append(h('button', {
        class: 'seg-btn' + (st.panelWidth === v ? ' on' : ''),
        'aria-pressed': st.panelWidth === v ? 'true' : 'false',
        onclick: () => sendSetting('panelWidth', v, true)
      }, label));
    }
    return row('面板宽度', '窄的每行 7 个', h('div', { class: 'set-ctl' }, widths), h('span', { class: 'set-val', text: st.panelWidth + ' px' }));
  }

  // 背景渲染：静态截图（打开时截一张）/ 实时渲染（动态壁纸、视频也能实时透过玻璃）
  function bgModeRow() {
    const st = S.data.settings;
    const live = st.bgMode === 'live' && st.liveSupported;
    const seg = h('div', { class: 'seg', role: 'group', 'aria-label': '背景渲染' });
    for (const [label, v] of [['静态截图', 'static'], ['实时渲染', 'live']]) {
      const on = (v === 'live') === live;
      const off = v === 'live' && !st.liveSupported;
      seg.append(h('button', {
        class: 'seg-btn' + (on ? ' on' : ''),
        'aria-pressed': on ? 'true' : 'false',
        disabled: off,
        title: off ? '需要 Windows 10 2004 或更高版本' : null,
        onclick: () => { if (!on) sendSetting('bgMode', v, true); }
      }, label));
    }
    // 实时模式下可以选刷新率：帧数越高，背景跟得越紧，也越费显卡
    let fpsSeg = null;
    if (live) {
      fpsSeg = h('div', { class: 'seg', role: 'group', 'aria-label': '实时渲染刷新率' });
      for (const f of st.liveFpsChoices || [30, 60, 120, 240, 300]) {
        const on = f === (st.liveFps || 60);
        fpsSeg.append(h('button', {
          class: 'seg-btn' + (on ? ' on' : ''),
          'aria-pressed': on ? 'true' : 'false',
          title: f > 60 ? '显示器要 ' + f + 'Hz 或更高才有效果' + (f > 120 ? '，也更费电脑性能' : '') : null,
          onclick: () => { if (!on) sendSetting('liveFps', f, true); }
        }, String(f)));
      }
    }
    const r = row('背景渲染', live ? '动态壁纸也能实时透过玻璃' : '适合静态壁纸，最省电',
      h('div', { class: 'set-ctl with-switch' }, seg, fpsSeg), h('span', { class: 'set-val', text: live ? (st.liveFps || 60) + ' 帧' : '' }));
    if (live) {
      r.classList.add('has-hint');
      r.append(h('p', {
        class: 'set-hint',
        text: '数字是刷新率（帧/秒），越高越流畅也越费电。实时模式下，面板开着时截图和录屏软件拍不到面板（为了避免画面套娃），需要截图时切回静态即可。'
      }));
    }
    return r;
  }

  // 性能模式：自动按电脑配置和是否用电池选档位，也可以手动指定
  function perfRow() {
    const st = S.data.settings;
    const mode = st.perfMode || 'auto';
    const seg = h('div', { class: 'seg', role: 'group', 'aria-label': '性能模式' });
    for (const [label, v, tip] of [
      ['自动', 'auto', '按电脑配置自动选；用电池时自动省电'],
      ['高画质', 'high', '效果全开'],
      ['均衡', 'balanced', '液态玻璃只算一次、不做色散，看起来几乎一样，显卡开销小很多；实时渲染最多 60 帧'],
      ['省电', 'saver', '关掉液态玻璃只留模糊，实时渲染改用静态截图']
    ]) {
      const on = v === mode;
      seg.append(h('button', {
        class: 'seg-btn' + (on ? ' on' : ''),
        'aria-pressed': on ? 'true' : 'false',
        title: tip,
        onclick: () => { if (!on) sendSetting('perfMode', v, true); }
      }, label));
    }
    const note = mode === 'auto' ? (st.perfNote || '自动') : '显卡和电量占用的取舍';
    return row('性能模式', note, h('div', { class: 'set-ctl' }, seg), h('span', { class: 'set-val', text: '' }));
  }

  // 配色方案：仿 Android「壁纸与风格」的拼色圆，上半主色、左下次要色、右下第三色
  function schemeRow() {
    const st = S.data.settings;
    const sw = h('div', { class: 'swatches', role: 'group', 'aria-label': '配色' });
    let current = '';
    for (const sc of st.schemes || []) {
      const on = sc.id === st.scheme;
      if (on) current = sc.name;
      const [top, left, right] = sc.swatch;
      sw.append(h('button', {
        class: 'swatch' + (on ? ' on' : ''),
        style: 'background: linear-gradient(' + top + ' 50%, transparent 50%), linear-gradient(to right, ' + left + ' 50%, ' + right + ' 50%)',
        'aria-label': sc.name, 'aria-pressed': on ? 'true' : 'false', title: sc.name,
        onclick: () => { if (!on) { S.data.settings.scheme = sc.id; NL.applyLook(); sendSetting('scheme', sc.id, true); } }
      }));
    }
    return row('配色', '仿 Android 的拼色主题', h('div', { class: 'set-ctl' }, sw), h('span', { class: 'set-val', text: current }));
  }

  function renderSettings() {
    const frag = document.createDocumentFragment();
    frag.append(h('div', { class: 'add-head' },
      h('button', { class: 'icon-btn', 'aria-label': '返回', onclick: closeSettings }, svg('back', 16)),
      h('h2', { class: 'add-title', text: '外观' }),
      h('button', { class: 'btn', onclick: () => sendSetting('reset', true, true) }, '恢复默认')));

    const body = h('div', { class: 'settings' });
    body.append(rangeRow('模糊程度', 'blur', 0, 30, 1, (v) => (Number(v) ? v + ' px' : '关闭'), '调到 0 直接透出桌面'));
    body.append(rangeRow('面板深浅', 'panelAlpha', 0.2, 0.9, 0.01, (v) => Math.round(Number(v) * 100) + '%', '越深字越清楚'));
    body.append(rangeRow('离屏幕底部', 'bottomOffset', 60, 400, 10, (v) => v + ' px', '面板的高度位置'));
    body.append(glassRow());
    body.append(textHaloRow());
    body.append(bgModeRow());
    body.append(perfRow());
    body.append(widthRow());
    body.append(schemeRow());
    frag.append(body);
    return frag;
  }

  Object.assign(NL, { openSettings, closeSettings, renderSettings });
})(window.NL);
