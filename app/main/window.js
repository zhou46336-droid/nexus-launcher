'use strict';

// 启动台窗口：透明无边框、始终置顶，显示在停靠栏上方居中
const { BrowserWindow, screen, desktopCapturer, ipcMain } = require('electron');
const ctx = require('./context');
const config = require('./config');
const store = require('./store');
const scanner = require('./scanner');
const autohide = require('./autohide');
const perf = require('./perf');
const { diag } = require('./log');

let currentDisplay = null;
let openSeq = 0;           // 每次打开面板的编号：晚到的截图只认最近一次打开
let hideToken = 0;
let pendingHide = null;    // 正在收起：等界面把自己变透明
let shot = null;           // 这次打开截到的整屏画面，只在面板开着时留着（改宽度 / 高度时从里面重新裁）

const CAN_EXCLUDE_FROM_CAPTURE = config.CAN_EXCLUDE_FROM_CAPTURE;
// 截图最多等这么久；偶尔系统截图接口卡住时，不能让面板跟着打不开
const CAPTURE_TIMEOUT_MS = 1500;

function createWindow() {
  const win = new BrowserWindow({
    width: store.panelWidth() + config.PAD * 2,
    height: config.WIN_H,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    title: '更多应用',
    webPreferences: {
      preload: config.PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false
    }
  });
  ctx.win = win;
  win.setAlwaysOnTop(true, 'pop-up-menu');
  win.loadFile(config.RENDERER_HTML);
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  // 界面报错 / 渲染进程崩溃都记到日志里
  win.webContents.on('console-message', (e, level, message, line) => {
    const lv = e && e.level !== undefined ? e.level : level;
    const msg = e && e.message !== undefined ? e.message : message;
    if (lv === 'error' || lv === 3) diag('console: ' + msg + ' @' + String((e && e.lineNumber) || line || ''));
  });
  win.webContents.on('render-process-gone', (_e, d) => diag('render gone: ' + (d && d.reason)));
  win.webContents.on('unresponsive', () => diag('unresponsive'));
  win.webContents.on('did-fail-load', (_e, code, desc) => diag('load failed: ' + code + ' ' + desc));
  // 点到面板外面就收起（从桌面往面板里拖东西时除外，见 autohide.js）
  autohide.init(hidePanel);
  win.on('blur', () => {
    if (ctx.suppressBlur || !win.isVisible()) return;
    autohide.onBlur();
  });
  win.on('focus', () => autohide.stop());
  // 实时渲染的备用方式（getDisplayMedia）：直接给面板所在的屏幕，不弹选择框
  win.webContents.session.setDisplayMediaRequestHandler((_req, callback) => {
    screenSource().then((src) => callback(src ? { video: src } : {})).catch(() => callback({}));
  });
  ipcMain.on('panel:cleared', (_e, token) => finishHide(token));
  win.on('close', (e) => {
    if (!ctx.quitting) { e.preventDefault(); hidePanel(); }
  });
  return win;
}

// 放到鼠标所在屏幕的底部居中，离底部 bottomOffset 像素
function positionWindow(keepDisplay) {
  const display = (keepDisplay && currentDisplay) || screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  currentDisplay = display;
  const wa = display.workArea;
  const pw = store.panelWidth();
  const winW = pw + config.PAD * 2;
  const x = Math.round(wa.x + (wa.width - winW) / 2);
  const y = Math.max(wa.y, Math.round(wa.y + wa.height - ctx.state.settings.bottomOffset - config.PANEL_H - config.TOP_SPACE));
  ctx.win.setBounds({ x, y, width: winW, height: config.WIN_H });
  const panelRect = { x: x + config.PAD, y: y + config.TOP_SPACE, width: pw, height: config.PANEL_H };
  return { display, panelRect };
}

// 截图只把面板四周这么大的一块（CSS 像素）交给界面：够模糊调到最强时用（见 glass.js 的 bgMargin）
const SHOT_MARGIN = 140;

// 打开前截取面板后方的画面（壁纸或窗口），留着整屏的图，交给界面的只是面板附近那一块
async function captureBehind(display) {
  try {
    const db = display.bounds;
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: Math.round(db.width * 0.5), height: Math.round(db.height * 0.5) },
      fetchWindowIcons: false
    });
    const src = sources.find((s) => s.display_id && String(s.display_id) === String(display.id)) || sources[0];
    if (!src) return null;
    const img = src.thumbnail;
    const size = img.getSize();
    if (!size.width || !size.height) return null;
    return { img, db };
  } catch (e) {
    diag('capture failed: ' + (e && e.message));
    return null;
  }
}

/* 从整屏截图里裁出面板附近的一块，编码成 JPEG 交给界面。
   比传整屏省掉大部分编码、传输和界面里解码后的内存。
   x/y/width/height 是这一块在屏幕上的位置（CSS 像素），screen 是整个屏幕（实时渲染摆放视频用） */
function cropShot(s, panelRect) {
  if (!s || !panelRect) return null;
  const { img, db } = s;
  const size = img.getSize();
  const k = size.width / db.width;
  const left = Math.max(db.x, panelRect.x - SHOT_MARGIN);
  const top = Math.max(db.y, panelRect.y - SHOT_MARGIN);
  const right = Math.min(db.x + db.width, panelRect.x + panelRect.width + SHOT_MARGIN);
  const bottom = Math.min(db.y + db.height, panelRect.y + panelRect.height + SHOT_MARGIN);
  const x = Math.max(0, Math.floor((left - db.x) * k));
  const y = Math.max(0, Math.floor((top - db.y) * k));
  const width = Math.min(size.width - x, Math.ceil((right - db.x) * k) - x);
  const height = Math.min(size.height - y, Math.ceil((bottom - db.y) * k) - y);
  if (width <= 0 || height <= 0) return null;
  const part = img.crop({ x, y, width, height });
  return {
    url: 'data:image/jpeg;base64,' + part.toJPEG(80).toString('base64'),
    x: db.x + x / k, y: db.y + y / k, width: width / k, height: height / k,
    screen: { x: db.x, y: db.y, width: db.width, height: db.height }
  };
}

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((resolve) => { timer = setTimeout(() => resolve(null), ms); })
  ]);
}

/* 打开面板：
   1. 立刻显示窗口，界面先保持透明，等背景截图；
   2. 同时截取面板后方的画面，到了就交给界面做模糊和液态玻璃，面板这时才弹出来；
   3. 截图卡住（超过 1.5 秒）或失败时，界面改用不透明一点的底色显示，不会卡在“打不开”。 */
async function showPanel(extra) {
  const win = ctx.win;
  if (!win) return;
  if (pendingHide) { clearTimeout(pendingHide.timer); pendingHide = null; }
  const seq = ++openSeq;
  shot = null;
  const t0 = Date.now();
  const { display, panelRect } = positionWindow();
  const data = store.buildData();
  const st = ctx.state;
  if (st.notice.length) { data.notice = st.notice.slice(); st.notice = []; store.saveState(); }
  win.webContents.send('panel:open', data, panelRect, Object.assign({
    // 等背景截图到了再显示，避免先闪一下深色底（截图一般 0.3~0.5 秒）；截图卡住时最多等 1.5 秒
    maxWait: CAPTURE_TIMEOUT_MS,
    lateBgOk: CAN_EXCLUDE_FROM_CAPTURE
  }, extra && typeof extra === 'object' && !extra.sender ? { toast: extra.toast, jumpToEnd: !!extra.jumpToEnd } : {}));
  if (CAN_EXCLUDE_FROM_CAPTURE) { try { win.setContentProtection(true); } catch (_) {} }
  win.show();
  win.moveTop();
  win.focus();

  const full = await withTimeout(captureBehind(display), CAPTURE_TIMEOUT_MS);
  if (full && seq === openSeq) shot = full;
  const bg = full && seq === openSeq ? cropShot(full, panelRect) : null;
  // 实时渲染时面板开着就一直排除在录屏之外，否则截完图就恢复
  if (CAN_EXCLUDE_FROM_CAPTURE && seq === openSeq && !liveMode()) { try { win.setContentProtection(false); } catch (_) {} }
  if (ctx.dev) diag('open capture=' + (Date.now() - t0) + 'ms bg=' + (bg ? bg.width + 'x' + bg.height : 'none') + ' scale=' + display.scaleFactor);
  if (seq === openSeq && win.isVisible()) win.webContents.send('panel:bg', bg, panelRect);
  if (Date.now() - ctx.lastScan > config.RESCAN_ON_OPEN_MS) scanner.runScan();
}

// 面板开着时显示一条提示；关着就打开面板并显示
function notify(text, jumpToEnd) {
  if (isShown()) {
    store.pushData();
    ctx.win.webContents.send('panel:toast', text, !!jumpToEnd);
  } else {
    showPanel({ toast: text, jumpToEnd });
  }
}

/* 收起面板：界面先播放关闭动画，变成全透明并画出这一帧，再真正隐藏窗口。
   Windows 重新显示窗口时会先把「上一帧」拿出来显示，
   如果上一帧还是面板的样子，就会先闪一下旧画面再消失。 */
function hidePanel() {
  autohide.stop();
  const win = ctx.win;
  if (!win || !win.isVisible() || pendingHide) return;
  const token = ++hideToken;
  const seq = ++openSeq; // 正在进行的截图作废
  // 界面播完关闭动画（约 0.17 秒）后回报；万一没回报，最多等 0.45 秒也会隐藏
  pendingHide = { token, seq, timer: setTimeout(() => finishHide(token), 450) };
  win.webContents.send('panel:clear', token);
}

function finishHide(token) {
  const p = pendingHide;
  if (!p || p.token !== token) return;
  pendingHide = null;
  clearTimeout(p.timer);
  if (openSeq === p.seq && ctx.win && ctx.win.isVisible()) {
    shot = null; // 收起后不留截图
    ctx.win.hide();
    if (CAN_EXCLUDE_FROM_CAPTURE) { try { ctx.win.setContentProtection(false); } catch (_) {} }
  }
}

/* ---------- 实时渲染 ---------- */

function liveMode() {
  return CAN_EXCLUDE_FROM_CAPTURE && ctx.state && ctx.state.settings.bgMode === 'live' && perf.tier() !== 'saver';
}

// 设置里切换了背景渲染方式：面板开着时立刻调整「排除在录屏之外」
function applyBgMode() {
  if (!CAN_EXCLUDE_FROM_CAPTURE || !isShown()) return;
  try { ctx.win.setContentProtection(liveMode()); } catch (_) {}
}

// 面板所在屏幕的捕获源（只要编号，不生成缩略图，很快）
async function screenSource() {
  const display = currentDisplay || screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 }, fetchWindowIcons: false });
  return sources.find((s) => s.display_id && String(s.display_id) === String(display.id)) || sources[0] || null;
}

async function captureSourceId() {
  if (!liveMode()) return null;
  try { const src = await screenSource(); return src ? { id: src.id } : null; } catch (_) { return null; }
}

// 面板是否处于打开状态（正在收起的不算）
function isShown() {
  return !!(ctx.win && ctx.win.isVisible() && !pendingHide);
}

function toggle() {
  if (!ctx.win) return;
  if (isShown()) hidePanel();
  else showPanel();
}

// 外观设置改了宽度 / 高度时，就地挪动窗口
function reposition() {
  if (!ctx.win || !ctx.win.isVisible()) return;
  const { panelRect } = positionWindow(true);
  // 面板挪了位置：从这次的截图里按新位置重新裁一块背景
  ctx.win.webContents.send('panel:moved', panelRect, shot ? cropShot(shot, panelRect) : null);
}

module.exports = { createWindow, showPanel, hidePanel, toggle, reposition, notify, isShown, applyBgMode, captureSourceId };
