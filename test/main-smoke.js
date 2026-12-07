'use strict';

/* 主进程冒烟测试：不需要 Windows，也不需要 Electron。
   用一个假的 electron 模块把 app/main 整个跑起来，然后逐个调用界面会用到的接口，
   确认模块之间的连接、数据读写和设置校验都正常。
   运行：node test/main-smoke.js */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nl-smoke-'));
// 按 Windows 的分支跑（创建快捷方式之类只在 Windows 上做）
Object.defineProperty(process, 'platform', { value: 'win32' });
const handlers = new Map();
const sent = [];
let readyResolve;
const ready = new Promise((r) => { readyResolve = r; });

class FakeImage {
  isEmpty() { return true; }
  getSize() { return { width: 0, height: 0 }; }
  toBitmap() { return Buffer.alloc(0); }
  toPNG() { return Buffer.alloc(0); }
  toDataURL() { return ''; }
}
class FakeWebContents {
  constructor() {
    this.listeners = {};
    this.session = { setDisplayMediaRequestHandler: (fn) => { this.displayMediaHandler = fn; } };
  }
  on(ev, fn) { this.listeners[ev] = fn; }
  once(ev, fn) { this.listeners[ev] = fn; }
  send(...args) {
    sent.push(args);
    // 模拟界面：收到「收起」后马上回报已经变透明
    if (args[0] === 'panel:clear' && handlers.has('panel:cleared')) handlers.get('panel:cleared')({}, args[1]);
  }
  setWindowOpenHandler() {}
}
class FakeWindow {
  constructor(opts) { this.opts = opts; this.visible = false; this.webContents = new FakeWebContents(); this.events = {}; }
  setAlwaysOnTop() {}
  loadFile(f) { this.loaded = f; }
  on(ev, fn) { this.events[ev] = fn; }
  isVisible() { return this.visible; }
  isDestroyed() { return false; }
  setBounds(b) { this.bounds = b; }
  getBounds() { return this.bounds || { x: 0, y: 0, width: 840, height: 596 }; }
  show() { this.visible = true; }
  hide() { this.visible = false; }
  moveTop() {}
  focus() {}
  setContentProtection(v) { this.protected = v; }
}
class FakeTray { setToolTip() {} on() {} setContextMenu(m) { this.menu = m; } }

const fakeElectron = {
  app: {
    setName() {}, setAppUserModelId() {},
    getVersion: () => '0.0.0-test',
    getPath: (n) => { const p = path.join(tmp, n); fs.mkdirSync(p, { recursive: true }); return p; },
    whenReady: () => { readyResolve(); return ready; },
    requestSingleInstanceLock: () => true,
    handlers: {},
    on(ev, fn) { this.handlers[ev] = fn; },
    quit() {}, exit() {}, relaunch() {},
    setLoginItemSettings(o) { this.login = o; },
    commandLine: { switches: {}, appendSwitch(k, v) { this.switches[k] = v; } },
    getGPUInfo: async () => ({ gpuDevice: [{ active: true, vendorId: 0x8086, deviceId: 1 }] }),
    getGPUFeatureStatus: () => ({ gpu_compositing: 'enabled' }),
    getFileIcon: async () => new FakeImage()
  },
  BrowserWindow: FakeWindow,
  Tray: FakeTray,
  Menu: { setApplicationMenu() {}, buildFromTemplate: (t) => ({ template: t }) },
  globalShortcut: { register: () => true, unregisterAll() {} },
  ipcMain: {
    handle: (ch, fn) => handlers.set(ch, fn),
    on: (ch, fn) => handlers.set(ch, fn)
  },
  screen: {
    cursor: { x: 10, y: 10 },
    getCursorScreenPoint() { return this.cursor; },
    getDisplayNearestPoint: () => ({ id: 1, scaleFactor: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } })
  },
  nativeImage: { createFromPath: () => new FakeImage(), createFromBitmap: () => new FakeImage() },
  shell: {
    openPath: async () => '', openExternal: async () => {}, showItemInFolder() {},
    readShortcutLink: () => ({}), writeShortcutLink: () => true
  },
  powerMonitor: { battery: false, handlers: {}, isOnBatteryPower() { return this.battery; }, on(ev, fn) { this.handlers[ev] = fn; } },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
  desktopCapturer: { getSources: async () => [] }
};

const origResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (request === 'electron') return 'electron';
  return origResolve.call(this, request, ...rest);
};
require.cache.electron = { id: 'electron', filename: 'electron', loaded: true, exports: fakeElectron };

// 测试里不真的调用 PowerShell：在 Windows 上开机扫描会真的跑起来，又慢结果又不固定
require('../app/main/powershell').run = async () => ({ stdout: '', stderr: '', error: '测试中不调用 PowerShell' });

// 先放一份扫描结果，模拟已经扫描过的电脑
const userData = fakeElectron.app.getPath('userData');
const catalog = ['Alpha', 'Beta', 'Gamma', 'Delta'].map((n, i) => ({ key: 'app:id' + i, name: n, appId: 'id' + i, path: 'C:\\Apps\\' + n + '.lnk', icon: null }));
fs.writeFileSync(path.join(userData, 'catalog.json'), JSON.stringify(catalog));
fs.writeFileSync(path.join(userData, 'state.json'), JSON.stringify({ initialized: true, order: ['app:id0', 'app:id1', 'app:id2'], settings: { blur: 9 } }));

process.on('unhandledRejection', (e) => { console.error('unhandled', e); process.exitCode = 1; });

const call = (ch, ...args) => handlers.get(ch)({}, ...args);

(async () => {
  require('../app/main/index.js');
  await ready;
  await new Promise((r) => setTimeout(r, 50));
  const ctx = require('../app/main/context');

  // 启动后的状态
  assert.ok(ctx.win, 'window created');
  assert.ok(ctx.win.loaded.endsWith(path.join('renderer', 'index.html')), 'loads renderer/index.html');
  assert.ok(fs.existsSync(ctx.win.opts.webPreferences.preload), 'preload exists');
  assert.strictEqual(ctx.win.opts.webPreferences.contextIsolation, true);
  assert.strictEqual(ctx.win.opts.webPreferences.sandbox, true);
  assert.strictEqual(ctx.dev, false, 'dev mode off by default');
  assert.strictEqual(ctx.state.settings.blur, 9, 'saved settings kept');
  assert.strictEqual(ctx.state.settings.hotkey, 'Alt+Q', 'defaults filled in');

  // 数据
  let d = await call('data:get');
  assert.deepStrictEqual(d.items.map((i) => i.name), ['Alpha', 'Beta', 'Gamma']);
  assert.strictEqual(d.catalog.length, 4);
  assert.strictEqual(d.settings.cols, 8);

  // 添加 / 移除 / 撤销 / 排序 / 固定
  d = await call('app:add', ['app:id3', 'app:nope']);
  assert.deepStrictEqual(d.items.map((i) => i.key), ['app:id0', 'app:id1', 'app:id2', 'app:id3']);
  const idx = await call('app:remove', 'app:id1');
  assert.strictEqual(idx, 1);
  d = await call('app:restore', 'app:id1', idx);
  assert.deepStrictEqual(d.items.map((i) => i.key), ['app:id0', 'app:id1', 'app:id2', 'app:id3']);
  d = await call('app:restore', 'app:bogus', 0);
  assert.strictEqual(d.items.length, 4, 'unknown keys cannot be restored');
  d = await call('app:move', 'app:id0', '__end__');
  assert.deepStrictEqual(d.items.map((i) => i.key), ['app:id1', 'app:id2', 'app:id3', 'app:id0']);
  d = await call('app:move', 'app:id0', 'app:id1');
  assert.deepStrictEqual(d.items.map((i) => i.key), ['app:id0', 'app:id1', 'app:id2', 'app:id3']);
  d = await call('app:togglePin', 'app:id2');
  assert.deepStrictEqual(d.frequent, ['app:id2'], 'pinned apps lead the frequent list');
  assert.ok(d.items.find((i) => i.key === 'app:id2').pinned);

  // 网址：只收 http / https
  assert.strictEqual((await call('app:addUrl', 'bilibili.com', '')).added, 1);
  assert.strictEqual((await call('app:addUrl', 'bilibili.com', '')).added, 0, 'no duplicates');
  assert.strictEqual((await call('app:addUrl', 'javascript:alert(1)', '')).added, 0);
  assert.strictEqual((await call('app:addUrl', 'file:///C:/Windows', '')).added, 0);
  d = await call('data:get');
  const url = d.items.find((i) => i.kind === 'url');
  assert.strictEqual(url.name, 'bilibili.com');

  // 打开应用会记录使用次数
  await call('app:launch', 'app:id2');
  d = await call('data:get');
  assert.deepStrictEqual(d.recent, ['app:id2']);
  assert.deepStrictEqual(d.frequent, ['app:id2']);

  // 设置校验
  d = await call('settings:set', 'blur', 999);
  assert.strictEqual(d.settings.blur, 40);
  d = await call('settings:set', 'panelWidth', 123);
  assert.strictEqual(d.settings.panelWidth, 800);
  d = await call('settings:set', 'panelWidth', 720);
  assert.strictEqual(d.settings.cols, 7);
  // 配色方案：默认谷歌蓝；只认已有的方案名，乱写的值不生效
  assert.strictEqual(d.settings.scheme, 'blue', 'Google blue by default');
  assert.strictEqual(d.settings.schemes.length, 8);
  assert.ok(d.settings.schemes.every((x) => /^#[0-9A-F]{6}$/.test(x.primary) && /^#[0-9A-F]{6}$/.test(x.onPrimary) && x.swatch.length === 3), 'every scheme has its colors');
  d = await call('settings:set', 'scheme', 'green');
  assert.strictEqual(d.settings.scheme, 'green');
  d = await call('settings:set', 'scheme', 'red; background:url(x)');
  assert.strictEqual(d.settings.scheme, 'green', 'unknown schemes ignored');
  assert.strictEqual(d.settings.accent, undefined, 'old accent setting is gone');
  // 文字光晕：默认开，布尔值
  assert.strictEqual(d.settings.textHalo, true, 'text halo on by default');
  d = await call('settings:set', 'textHalo', 'yes');
  assert.strictEqual(d.settings.textHalo, true, 'anything truthy turns it on');
  d = await call('settings:set', 'textHalo', false);
  assert.strictEqual(d.settings.textHalo, false);
  d = await call('settings:set', 'glassStrength', 'abc');
  assert.strictEqual(d.settings.glassStrength, 0);
  // 背景渲染方式：只认 static / live；这台机器（测试环境）不支持实时渲染时不给捕获源
  assert.strictEqual(d.settings.bgMode, 'static', 'static background by default');
  assert.strictEqual(typeof d.settings.liveSupported, 'boolean');
  assert.strictEqual(d.settings.liveFps, 60);
  // 实时渲染刷新率：只认 30 / 60 / 120 / 240 / 300，其它值退回 60
  d = await call('settings:set', 'liveFps', 120);
  assert.strictEqual(d.settings.liveFps, 120);
  d = await call('settings:set', 'liveFps', 300);
  assert.strictEqual(d.settings.liveFps, 300);
  d = await call('settings:set', 'liveFps', 999);
  assert.strictEqual(d.settings.liveFps, 60, 'unknown fps falls back to 60');
  d = await call('settings:set', 'liveFps', 30);
  d = await call('settings:set', 'bgMode', 'live');
  assert.strictEqual(d.settings.bgMode, 'live');
  assert.strictEqual(await call('capture:source'), null, 'no live capture where windows cannot be excluded from capture');
  d = await call('settings:set', 'bgMode', 'weird');
  assert.strictEqual(d.settings.bgMode, 'static', 'unknown modes fall back to static');
  await call('settings:set', 'bgMode', 'live');
  assert.ok(typeof ctx.win.webContents.displayMediaHandler === 'function', 'screen capture requests are answered by the main process');
  d = await call('settings:set', 'reset', true);
  assert.strictEqual(d.settings.bgMode, 'static', 'reset goes back to static');
  assert.strictEqual(d.settings.liveFps, 60, 'reset goes back to 60 fps');
  assert.strictEqual(d.settings.scheme, 'blue', 'reset goes back to Google blue');
  assert.strictEqual(d.settings.textHalo, true, 'reset turns text halo back on');
  assert.strictEqual(d.settings.blur, 14);
  assert.strictEqual(d.settings.panelWidth, 800);

  // 性能模式：只认四个值；自动档按硬件判断，用电池时省电
  const perf = require('../app/main/perf');
  assert.ok(fakeElectron.app.commandLine.switches['disable-features'].includes('SpareRendererForSitePerProcess'), 'unused Chromium features are turned off');
  d = await call('settings:set', 'perfMode', 'turbo');
  assert.strictEqual(d.settings.perfMode, 'auto', 'unknown perf modes fall back to auto');
  d = await call('settings:set', 'perfMode', 'saver');
  assert.strictEqual(d.settings.perfTier, 'saver');
  d = await call('settings:set', 'perfMode', 'auto');
  assert.ok(['high', 'balanced', 'saver'].includes(d.settings.perfTier));
  assert.ok(/^自动：/.test(d.settings.perfNote));
  fakeElectron.powerMonitor.battery = true;
  fakeElectron.powerMonitor.handlers['on-battery']();
  assert.strictEqual(perf.tier(), 'saver', 'auto saves power on battery');
  fakeElectron.powerMonitor.handlers['on-ac']();
  assert.strictEqual(perf._classify({ gpuDevice: [] }, { gpu_compositing: 'disabled_software' })[0], 'saver', 'no GPU acceleration → saver');
  const oldBg = d.settings.bgMode;
  await call('settings:set', 'perfMode', 'saver');
  await call('settings:set', 'bgMode', 'live');
  assert.strictEqual(await call('capture:source'), null, 'no live capture in saver mode');
  await call('settings:set', 'bgMode', oldBg);
  await call('settings:set', 'perfMode', 'auto');

  // 打开面板：窗口位置、发给界面的数据；截图只把面板附近的一块交给界面
  const crops = [];
  const thumb = {
    getSize: () => ({ width: 960, height: 540 }),
    crop: (r) => { crops.push(r); return { toJPEG: () => Buffer.from('jpg') }; }
  };
  const realGetSources = fakeElectron.desktopCapturer.getSources;
  fakeElectron.desktopCapturer.getSources = async () => [{ id: 's1', display_id: '1', thumbnail: thumb }];
  const panel = require('../app/main/window');
  await panel.showPanel();
  fakeElectron.desktopCapturer.getSources = realGetSources;
  assert.deepStrictEqual(crops[0], { x: 210, y: 110, width: 540, height: 390 }, 'only the area around the panel is sent');
  const bg0 = sent.find((m) => m[0] === 'panel:bg')[1];
  assert.deepStrictEqual([bg0.x, bg0.y, bg0.width, bg0.height], [420, 220, 1080, 780]);
  assert.deepStrictEqual(bg0.screen, { x: 0, y: 0, width: 1920, height: 1080 });
  await call('settings:set', 'panelWidth', 960);
  const moved = sent.filter((m) => m[0] === 'panel:moved').pop();
  assert.ok(moved && moved[2] && moved[2].width === 1240, 'resizing re-crops the background');
  await call('settings:set', 'panelWidth', 800);
  const open = sent.find((m) => m[0] === 'panel:open');
  assert.ok(open, 'panel:open sent');
  assert.deepStrictEqual(open[2], { x: 560, y: 360, width: 800, height: 500 });
  assert.ok(open[1].catalog.every((c) => c.icon === null), 'catalog icons are not sent on open');
  assert.ok(sent.find((m) => m[0] === 'panel:bg'), 'panel:bg sent after capture');
  assert.strictEqual((await call('catalog:get')).length, 4);
  assert.ok(ctx.win.isVisible());
  panel.toggle();
  assert.ok(!ctx.win.isVisible());

  // 系统截图接口卡住时：面板照样立刻显示，1.5 秒后放弃截图，之后还能正常开关
  fakeElectron.desktopCapturer.getSources = () => new Promise(() => {});
  sent.length = 0;
  const pending = panel.showPanel();
  assert.ok(ctx.win.isVisible(), 'panel shows without waiting for the capture');
  panel.toggle();
  assert.ok(!ctx.win.isVisible(), 'can close while capture is pending');
  panel.toggle();
  assert.ok(ctx.win.isVisible(), 'can reopen while an earlier capture is still pending');
  await pending;
  await new Promise((r) => setTimeout(r, 1600));
  const bgs = sent.filter((m) => m[0] === 'panel:bg');
  assert.strictEqual(bgs.length, 1, 'only the latest open gets a background');
  assert.strictEqual(bgs[0][1], null, 'gives up on a stuck capture');
  panel.toggle();

  // 状态写盘
  require('../app/main/store').writeState();
  const saved = JSON.parse(fs.readFileSync(path.join(userData, 'state.json'), 'utf8'));
  assert.ok(saved.order.includes('url:https://bilibili.com'));
  assert.strictEqual(saved.iconVersion, require('../app/main/config').ICON_VERSION);

  // 把桌面图标拖到「更多应用」图标上：Windows 带着文件路径再启动一次本程序
  const dropDir = fs.mkdtempSync(path.join(tmp, 'desktop-'));
  const mk = (n) => { const p = path.join(dropDir, n); fs.writeFileSync(p, 'x'); return p; };
  const deltaLnk = mk('Delta.lnk');   // 和已安装的应用同名 → 用扫描到的那个应用
  const toolExe = mk('tool.exe');     // 不认识的程序 → 作为文件添加
  const betaLnk = mk('Beta.lnk');     // 已经在启动台里
  await call('app:remove', 'app:id3');
  sent.length = 0;
  const appDir = require('../app/main/config').APP_ROOT;
  fakeElectron.app.handlers['second-instance']({}, [process.execPath, '--some-switch', deltaLnk, toolExe, betaLnk, path.join(dropDir, 'missing.lnk'), path.join(appDir, 'package.json')]);
  await new Promise((r) => setTimeout(r, 50));
  d = await call('data:get');
  assert.ok(d.items.some((i) => i.key === 'app:id3'), 'dropped shortcut matched to the installed app');
  const tool = d.items.find((i) => i.name === 'tool');
  assert.ok(tool && tool.kind === 'file', 'unknown program added as a file');
  assert.ok(!d.items.some((i) => i.name === 'missing' || i.name === 'package.json'), 'missing files and own files ignored');
  const opened = sent.find((m) => m[0] === 'panel:open');
  assert.ok(opened && /已添加 「Delta」、「tool」/.test(opened[3].toast), 'panel opens with a toast: ' + (opened && opened[3].toast));
  assert.strictEqual(opened[3].jumpToEnd, true);
  sent.length = 0;
  fakeElectron.app.handlers['second-instance']({}, [process.execPath, betaLnk]);
  await new Promise((r) => setTimeout(r, 50));
  const toast = sent.find((m) => m[0] === 'panel:toast');
  assert.ok(toast && /「Beta」 已经在启动台里了/.test(toast[1]), 'already-added message while panel is open');
  const dropRes = await call('app:addPaths', [toolExe]);
  assert.deepStrictEqual([dropRes.added, dropRes.exists], [0, ['tool']], 'dropping into the panel reports duplicates');
  assert.deepStrictEqual(dropRes.removed, [], 'files outside the desktop are never removed');

  // 拖进来的是桌面上的快捷方式：加进启动台后移到回收站，启动台自己留一份副本
  const trashed = [];
  fakeElectron.shell.trashItem = async (p) => { trashed.push(p); fs.rmSync(p); };
  const desk = fakeElectron.app.getPath('desktop');
  const onDesk = (n) => { const p = path.join(desk, n); fs.writeFileSync(p, 'shortcut ' + n); return p; };
  const gammaLnk = onDesk('Gamma Tool.lnk');
  const rawExe = onDesk('raw.exe');
  const deltaOnDesk = onDesk('Delta.lnk');   // 对应已安装的应用（已经在启动台里）
  let cd = await call('app:addPaths', [gammaLnk, rawExe, deltaOnDesk]);
  assert.deepStrictEqual(trashed, [gammaLnk, deltaOnDesk], 'only desktop shortcuts go to the recycle bin, programs stay');
  const ownLnk = onDesk(require('../app/main/config').SHORTCUT_NAME);
  await call('app:addPaths', [ownLnk]);
  assert.ok(fs.existsSync(ownLnk), 'our own 更多应用 shortcut is never removed');
  assert.deepStrictEqual(cd.removed, ['Gamma Tool', 'Delta']);
  assert.ok(fs.existsSync(rawExe), 'a program on the desktop is never removed');
  const gamma = ctx.state.custom['file:' + gammaLnk.toLowerCase()];
  assert.ok(gamma && gamma.target.startsWith(path.join(userData, 'shortcuts')), 'launcher keeps its own copy: ' + (gamma && gamma.target));
  assert.strictEqual(fs.readFileSync(gamma.target, 'utf8'), 'shortcut Gamma Tool.lnk', 'the copy has the same content');
  // 托盘菜单里的开关，关掉后不再删
  const trayItem = ctx.tray.menu.template.find((m) => m.label === '拖进来后删掉桌面快捷方式');
  assert.ok(trayItem && trayItem.type === 'checkbox' && trayItem.checked, 'tray menu has the switch, on by default');
  trayItem.click({ checked: false });
  assert.strictEqual(ctx.state.settings.cleanDesktop, false);
  const keepLnk = onDesk('Keep Me.lnk');
  cd = await call('app:addPaths', [keepLnk]);
  assert.strictEqual(cd.added, 1);
  assert.ok(fs.existsSync(keepLnk) && cd.removed.length === 0, 'switched off: the desktop shortcut stays');
  trayItem.click({ checked: true });
  // 删不掉（比如公共桌面没有权限）：照样添加，并说明没删掉
  fakeElectron.shell.trashItem = async () => { throw new Error('access denied'); };
  const lockedLnk = onDesk('Locked.lnk');
  cd = await call('app:addPaths', [lockedLnk]);
  assert.deepStrictEqual([cd.added, cd.removed, cd.keptOnDesktop], [1, [], ['Locked']], 'failure is reported, the app is still added');
  // 拖到「更多应用」图标上也一样
  fakeElectron.shell.trashItem = async (p) => { trashed.push(p); fs.rmSync(p); };
  const iconLnk = onDesk('Icon Drop.lnk');
  sent.length = 0;
  fakeElectron.app.handlers['second-instance']({}, [process.execPath, iconLnk]);
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(!fs.existsSync(iconLnk), 'dropping on the dock icon also cleans the desktop');
  const iconMsg = sent.find((m) => m[0] === 'panel:toast' || m[0] === 'panel:open');
  const iconText = iconMsg && (iconMsg[0] === 'panel:toast' ? iconMsg[1] : iconMsg[3].toast);
  assert.ok(/已移到回收站/.test(iconText || ''), 'message mentions the recycle bin: ' + iconText);
  panel.hidePanel();

  // 点击面板外面收起 / 从桌面拖东西进来时不收起（用假的小助手模拟鼠标事件）
  const { EventEmitter } = require('events');
  const autohide = require('../app/main/autohide');
  let helper = null;
  autohide._setHelper(() => {
    helper = new EventEmitter();
    helper.stdout = new EventEmitter();
    helper.stdout.setEncoding = () => {};
    helper.stdin = { end() {} };
    helper.kill = () => {};
    helper.say = (...lines) => helper.stdout.emit('data', lines.join('\n') + '\n');
    return helper;
  }, true);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const blurOpen = async () => { await panel.showPanel(); ctx.win.events.blur(); };

  await blurOpen();                       // 普通点击别处：按下很快松开 → 收起
  helper.say('init down 5 5');
  helper.say('up 5 5');
  assert.ok(!ctx.win.isVisible(), 'click outside hides the panel');

  await blurOpen();                       // 键盘切走（Alt+Tab）→ 立刻收起
  helper.say('init up 5 5');
  assert.ok(!ctx.win.isVisible(), 'keyboard switch hides the panel');

  await blurOpen();                       // 从桌面拖到面板里放下 → 保持打开
  helper.say('init down 5 5', 'move');
  await wait(50);
  assert.ok(ctx.win.isVisible(), 'panel stays open while dragging');
  await call('app:addPaths', [toolExe]);  // 界面报告「放进来了」
  helper.say('up 400 300');
  await wait(450);
  assert.ok(ctx.win.isVisible(), 'panel stays open after a drop');
  assert.strictEqual(autohide._mode(), 'stay');
  fakeElectron.screen.cursor = { x: 700, y: 500 };   // 在面板里面点：不收起
  helper.say('down 700 500');
  assert.ok(ctx.win.isVisible(), 'click inside keeps it open');
  fakeElectron.screen.cursor = { x: 5, y: 5 };       // 点到外面：收起
  helper.say('down 5 5');
  assert.ok(!ctx.win.isVisible(), 'next outside click hides it');

  await blurOpen();                       // 拖到别处松手（没放进面板）→ 收起
  helper.say('init down 5 5');
  await wait(250);                        // 按住超过 0.2 秒 = 拖动
  assert.ok(ctx.win.isVisible(), 'long press does not hide immediately');
  helper.say('up 9 9');
  await wait(450);
  assert.ok(!ctx.win.isVisible(), 'dropping elsewhere hides it');

  autohide._setHelper(() => { throw new Error('no helper'); }, false);
  await blurOpen();                       // 没有小助手：退回原来的做法
  assert.ok(!ctx.win.isVisible(), 'falls back to hide on blur without the helper');

  // 卸载清理
  require('../app/main/system').uninstallCleanup();
  assert.strictEqual(fakeElectron.app.login.openAtLogin, false);

  // 扫描（测试里 PowerShell 被替换成直接失败，应该安静地结束，不影响现有数据）
  await require('../app/main/scanner').runScan();
  assert.strictEqual(ctx.scanning, false);
  assert.strictEqual(ctx.catalog.length, 4);

  console.log('main smoke test: all checks passed');
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(process.exitCode || 0);
})().catch((e) => { console.error(e); process.exit(1); });
