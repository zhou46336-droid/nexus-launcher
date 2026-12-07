'use strict';

/* 界面测试：用 Playwright 打开真正的 app/renderer/index.html，
   把主进程接口换成 test/mock.js 里的假数据，走一遍主要操作并检查结果。
   运行：node test/ui-test.js            （截图存到 test/out/）
         node test/ui-test.js --docs     （另外生成 README 用的高清截图到 docs/images/） */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');

/* 用电脑上已有的浏览器跑测试，不用另外下载：
   Windows 用系统自带的 Edge，其他系统用 Chrome；
   也可以用环境变量 NL_BROWSER 指定浏览器程序的路径 */
function launchOptions() {
  if (process.env.NL_BROWSER) return { executablePath: process.env.NL_BROWSER };
  return { channel: process.platform === 'win32' ? 'msedge' : 'chrome' };
}

const ROOT = path.join(__dirname, '..');
const OUT = path.join(__dirname, 'out');
const DOCS = process.argv.includes('--docs');
const PAGE = 'file://' + path.join(ROOT, 'app', 'renderer', 'index.html');
const MOCK = fs.readFileSync(path.join(__dirname, 'mock.js'), 'utf8');

// 模拟一张桌面壁纸：给液态玻璃和模糊效果当背景
const WALLPAPER = `
  const c = document.createElement('canvas'); c.width = 1600; c.height = 900; const g = c.getContext('2d');
  const gr = g.createLinearGradient(0, 0, 1600, 900);
  gr.addColorStop(0, '#1d2b64'); gr.addColorStop(0.5, '#6a3093'); gr.addColorStop(1, '#f8b26a');
  g.fillStyle = gr; g.fillRect(0, 0, 1600, 900);
  for (const [x, y, r, col] of [[520, 330, 260, '#4fc3f7'], [1150, 640, 320, '#ff6f91'], [860, 860, 240, '#ffc75f'], [1260, 250, 180, '#845ec2']]) {
    const rg = g.createRadialGradient(x, y, 0, x, y, r); rg.addColorStop(0, col); rg.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = rg; g.fillRect(0, 0, 1600, 900);
  }
  c.toDataURL('image/jpeg', 0.92);`;

async function openPanel(page, extra) {
  await page.evaluate(async ([wallpaper, extra]) => {
    const url = eval(wallpaper); // eslint-disable-line no-eval
    window.__set = Object.assign({}, extra || {});
    const d = await window.launcher.getData();
    const rect = { x: 380, y: 250, width: d.settings.panelWidth, height: 500 };
    window.__open(d, rect, { maxWait: 300, lateBgOk: true });
    setTimeout(() => window.__bg({ url, x: 0, y: 0, width: 1600, height: 900 }, rect), 50);
  }, [WALLPAPER, extra]);
  await page.waitForTimeout(400);
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch(launchOptions());
  const context = await browser.newContext({ viewport: { width: 840, height: 596 }, deviceScaleFactor: DOCS ? 2 : 1, bypassCSP: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.addInitScript(MOCK);
  // 测试页里没有真的屏幕可捕获：用一段不停变色的画布视频冒充「实时屏幕画面」
  await page.addInitScript(() => {
    if (!navigator.mediaDevices) Object.defineProperty(navigator, 'mediaDevices', { value: {} });
    window.__gum = [];
    navigator.mediaDevices.getUserMedia = async (c) => {
      window.__gum.push(c);
      const cv = document.createElement('canvas');
      cv.width = 800; cv.height = 450;
      const g = cv.getContext('2d');
      let t = 0;
      (function draw() { g.fillStyle = 'hsl(' + (t++ * 3 % 360) + ' 70% 50%)'; g.fillRect(0, 0, 800, 450); requestAnimationFrame(draw); })();
      const s = cv.captureStream(60);
      window.__liveStreams = (window.__liveStreams || []).concat(s);
      return s;
    };
  });
  await page.goto(PAGE);
  // 测试页没有真的桌面，给页面一个深色背景，截图好看一点
  await page.addStyleTag({ content: 'html, body { background: #101522 !important; }' });
  await page.waitForTimeout(200);
  await openPanel(page);
  const shot = (name) => page.screenshot({ path: path.join(OUT, name + '.png') });
  // README 用的截图：只截面板，圆角外面透明
  const docShot = async (name) => {
    if (!DOCS) return;
    await page.addStyleTag({ content: 'html, body { background: transparent !important; }' });
    await page.locator('#panel').screenshot({ path: path.join(ROOT, 'docs', 'images', name + '.png'), omitBackground: true });
    await page.addStyleTag({ content: 'html, body { background: #101522 !important; }' });
  };

  // 0. 打开流程：截图到之前面板透明；截图一直不来时 300ms 后用深一点的底色显示；晚到的截图淡入
  await page.evaluate(async () => {
    const d = await window.launcher.getData();
    window.__open(d, { x: 380, y: 250, width: 800, height: 500 }, { maxWait: 300, lateBgOk: true });
  });
  assert.ok(await page.locator('#panel.waiting').count(), 'panel waits for the background');
  await page.waitForTimeout(400);
  assert.strictEqual(await page.locator('#panel.waiting').count(), 0, 'panel shows after the wait');
  assert.ok(await page.locator('#panel.no-bg').count(), 'darker fallback tint without a background');
  await openPanel(page);
  assert.strictEqual(await page.locator('#panel.no-bg').count(), 0, 'glass background applied');

  // 1. 主界面：8 列 × 3 行，最近使用 8 个，两页
  assert.strictEqual(await page.locator('.grid .tile').count(), 24);
  assert.strictEqual(await page.locator('.strip .tile').count(), 8);
  assert.strictEqual(await page.locator('.dot').count(), 2);
  assert.match(await page.locator('#panel-bg').evaluate((el) => el.style.filter), /url\("?#lg"?\)/, 'liquid glass filter applied');
  // 静态背景：动画播完、空闲时预先画好，之后不再实时算滤镜；翻页不会让它重画
  const isBaked = () => page.locator('#panel-bg').evaluate((el) => el.classList.contains('baked') && !!el.querySelector('canvas.bg-baked'));
  await page.waitForTimeout(1200);
  assert.ok(await isBaked(), 'static background is pre-rendered once idle');
  await page.keyboard.press('PageDown');
  await page.waitForTimeout(400);
  await page.keyboard.press('PageUp');
  await page.waitForTimeout(400);
  assert.ok(await isBaked(), 'paging keeps the pre-rendered background');
  await shot('main');
  await docShot('main');

  // 2. 最常用
  await page.click('text=最常用');
  assert.strictEqual(await page.locator('.seg-btn.on').innerText(), '最常用');

  // 3. 右键菜单
  await page.locator('.grid .tile').first().click({ button: 'right' });
  assert.strictEqual(await page.locator('.menu .mi').count(), 7);
  await shot('menu');
  await page.keyboard.press('Escape');
  assert.strictEqual(await page.locator('.menu').count(), 0);

  // 4. 编辑模式：移除再撤销
  await page.click('.head >> text=编辑');
  assert.strictEqual(await page.locator('.tile.editing').count(), 24);
  const firstName = await page.locator('.grid .tile .name').first().innerText();
  await page.locator('.grid .tile .minus').first().click({ force: true });
  // 移除有约 0.3 秒的缩小动画，等提示弹出（说明已经删完）再检查
  await page.locator('.toast', { hasText: '已从启动台移除' }).waitFor();
  assert.notStrictEqual(await page.locator('.grid .tile .name').first().innerText(), firstName);
  assert.match(await page.locator('.toast').innerText(), /已从启动台移除/);
  await page.waitForTimeout(450);   // 等其余图标滑到位再截图
  await shot('edit');
  await docShot('edit');
  await page.click('.tbtn');
  await page.waitForTimeout(100);
  assert.strictEqual(await page.locator('.grid .tile .name').first().innerText(), firstName, 'undo restores the app');

  // 5. 外观设置
  await page.click('text=外观');
  assert.strictEqual(await page.locator('.set-row').count(), 9);
  // 性能模式：均衡时玻璃只算一次（#lg1），省电时关掉玻璃，回到自动恢复
  const bgFilter = () => page.locator('#panel-bg').evaluate((el) => el.style.filter);
  await page.click('.seg-btn:text-is("均衡")');
  await page.waitForTimeout(100);
  assert.match(await bgFilter(), /url\("?#lg1"?\)/, 'balanced uses the single-pass glass');
  await page.click('.seg-btn:text-is("省电")');
  await page.waitForTimeout(100);
  assert.doesNotMatch(await bgFilter(), /#lg/, 'saver turns liquid glass off');
  assert.ok(await page.evaluate(() => document.documentElement.classList.contains('perf-saver')));
  await page.click('.seg-btn:text-is("自动")');
  await page.waitForTimeout(100);
  assert.match(await bgFilter(), /url\("?#lg"?\)/, 'auto (high) brings full glass back');
  assert.match(await page.locator('.set-row', { hasText: '性能模式' }).innerText(), /自动：高画质/);
  // 配色：拼色圆，点了就换整套颜色
  const cssVar = (n) => page.evaluate((v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim(), n);
  assert.strictEqual(await page.locator('.swatch').count(), 2);
  assert.strictEqual(await page.locator('.swatch.on').getAttribute('aria-label'), '谷歌蓝');
  assert.strictEqual((await cssVar('--accent')).toUpperCase(), '#A8C7FA');
  await page.click('.swatch[aria-label="谷歌绿"]');
  await page.waitForTimeout(100);
  assert.strictEqual(await page.locator('.swatch.on').getAttribute('aria-label'), '谷歌绿');
  assert.deepStrictEqual(await Promise.all(['--accent', '--accent-2', '--accent-3', '--on-accent'].map(async (v) => (await cssVar(v)).toUpperCase())),
    ['#6DD58C', '#B4CDB9', '#81D3DD', '#073A1A'], 'the whole scheme is applied');
  assert.match(await page.locator('.set-row', { hasText: '配色' }).locator('.set-val').innerText(), /谷歌绿/);
  await page.click('.swatch[aria-label="谷歌蓝"]');
  await page.waitForTimeout(100);
  const glassSw = page.locator('.switch[aria-label="液态玻璃"]');
  await glassSw.click();
  assert.strictEqual(await glassSw.getAttribute('aria-checked'), 'false');
  assert.doesNotMatch(await page.locator('#panel-bg').evaluate((el) => el.style.filter), /url\("?#lg"?\)/, 'glass can be turned off');
  await glassSw.click();
  // 文字光晕：面板上的字有渐淡的黑色光晕；按钮、开关这类自带底色的字没有；可以关掉
  const halo = () => page.evaluate(() => ({
    panel: document.getElementById('panel').classList.contains('text-halo'),
    label: getComputedStyle(document.querySelector('.set-row .set-label, .set-row div')).textShadow,
    button: getComputedStyle(document.querySelector('#panel .btn')).textShadow
  }));
  let hs = await halo();
  assert.ok(hs.panel, 'text halo on by default');
  assert.match(hs.label, /rgba\(0, 0, 0, 0\.75\) 0px 0px 1px.*0px 0px 12px/, 'labels get a fading halo: ' + hs.label);
  assert.strictEqual(hs.button, 'none', 'text on buttons is left alone');
  const haloSw = page.locator('.switch[aria-label="文字光晕"]');
  await haloSw.click();
  await page.waitForTimeout(50);
  hs = await halo();
  assert.ok(!hs.panel, 'text halo can be turned off');
  assert.match(await page.locator('.set-row', { hasText: '文字光晕' }).locator('.set-val').innerText(), /关闭/);
  await haloSw.click();
  await shot('settings');
  await docShot('settings');

  // 5b. 背景渲染：切到实时渲染 → 屏幕画面视频淡入、出现提示；切回静态 → 停止捕获
  assert.strictEqual(await page.locator('.set-hint').count(), 0, 'no hint in static mode');
  await page.click('.seg-btn >> text=实时渲染');
  await page.waitForSelector('#panel-bg video.live-bg.on', { timeout: 3000 });
  const gum = await page.evaluate(() => window.__gum[0]);
  assert.strictEqual(gum.video.mandatory.chromeMediaSourceId, 'screen:0:0');
  assert.strictEqual(gum.video.mandatory.maxWidth, 800, 'half resolution');
  assert.strictEqual(gum.video.mandatory.maxFrameRate, 60);
  assert.ok(await page.locator('.set-hint').isVisible(), 'hint about screenshots in live mode');
  assert.match(await page.locator('.set-row', { hasText: '背景渲染' }).locator('.set-val').innerText(), /60 帧/);
  const vbox = await page.locator('.live-bg').evaluate((v) => [v.style.left, v.style.top, v.style.width, v.style.height]);
  assert.deepStrictEqual(vbox.slice(2), ['1600px', '900px'], 'video covers the whole screen like the screenshot');
  // 改刷新率：停掉旧捕获，按新帧数重新捕获
  await page.click('.seg-btn >> text=120');
  await page.waitForFunction(() => window.__gum.length >= 2 && window.__gum[window.__gum.length - 1].video.mandatory.maxFrameRate === 120, null, { timeout: 3000 });
  await page.waitForSelector('#panel-bg video.live-bg.on', { timeout: 3000 });
  assert.match(await page.locator('.set-row', { hasText: '背景渲染' }).locator('.set-val').innerText(), /120 帧/);
  assert.strictEqual(await page.locator('#panel-bg video.live-bg').count(), 1, 'only one live video after changing fps');
  assert.strictEqual(await page.evaluate(() => window.__liveStreams[0].getTracks()[0].readyState), 'ended', 'old capture stopped');
  await page.locator('.settings').evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await shot('settings-live');
  await page.click('.seg-btn >> text=静态截图');
  await page.waitForTimeout(100);
  assert.strictEqual(await page.locator('.live-bg').count(), 0, 'live video removed in static mode');
  assert.ok(await page.evaluate(() => window.__liveStreams.every((s) => s.getTracks().every((t) => t.readyState === 'ended'))), 'capture stopped');

  await page.keyboard.press('Escape');
  await page.click('text=完成');

  // 6. 翻页
  await page.locator('.dot').nth(1).click();
  assert.strictEqual(await page.locator('.dot.on').getAttribute('aria-label'), '第 2 页');
  // 翻页动画：旧页残影滑出，结束后自动删掉，且不算进当前网格
  assert.strictEqual(await page.locator('.grid-ghost').count(), 1, 'old page slides out');
  await page.waitForTimeout(400);
  assert.strictEqual(await page.locator('.grid-ghost').count(), 0, 'ghost removed after slide');
  await page.keyboard.press('PageUp');
  assert.strictEqual(await page.locator('.dot.on').getAttribute('aria-label'), '第 1 页');
  // 动画没放完又翻页：不会叠出多个残影
  await page.keyboard.press('PageDown');
  await page.keyboard.press('PageUp');
  assert.ok(await page.locator('.grid-ghost').count() <= 1, 'no stacked ghosts');
  assert.strictEqual(await page.locator('.grid .tile').count(), 24);
  await page.waitForTimeout(400);
  // 滚轮：每转一格立刻翻一页，连续转不用等
  await page.mouse.move(420, 380);
  await page.mouse.wheel(0, 100);
  await page.waitForTimeout(30);
  assert.strictEqual(await page.locator('.dot.on').getAttribute('aria-label'), '第 2 页', 'wheel notch flips at once');
  await page.mouse.wheel(0, -100);
  await page.waitForTimeout(30);
  assert.strictEqual(await page.locator('.dot.on').getAttribute('aria-label'), '第 1 页', 'next notch flips without waiting');
  // 触控板的小幅滚动：攒够一格才翻
  await page.mouse.wheel(0, 30);
  await page.waitForTimeout(30);
  assert.strictEqual(await page.locator('.dot.on').getAttribute('aria-label'), '第 1 页', 'small scroll does not flip');
  await page.waitForTimeout(400);

  // 7. 添加应用：图标进入时才加载；勾选两个
  await page.click('.head >> text=添加应用');
  await page.waitForTimeout(150);
  assert.ok(await page.locator('.list .row img').count() > 10, 'catalog icons loaded lazily');
  await page.locator('.row:not(.added)').nth(0).click();
  await page.locator('.row:not(.added)').nth(1).click();
  assert.strictEqual(await page.locator('#add-confirm').innerText(), '添加 2 个应用');
  await page.fill('#add-search', '注册');
  assert.strictEqual(await page.locator('.row').count(), 1);
  await page.fill('#add-search', '');
  await shot('add');
  await docShot('add');
  await page.click('#add-confirm');
  await page.waitForTimeout(100);
  assert.match(await page.locator('.toast').innerText(), /已添加 2 个应用/);

  // 8. 添加网址
  await page.click('.head >> text=添加应用');
  await page.click('text=网址或文件夹');
  await page.fill('#url-input', 'bilibili.com');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(100);
  assert.match(await page.locator('.toast').innerText(), /已添加 1 项/);
  await shot('after-url');

  // 9. 窄面板每行 7 个
  await openPanel(page, { panelWidth: 720 });
  await page.evaluate(() => { window.__w = 720; });
  await openPanel(page, { panelWidth: 720 });
  assert.strictEqual(await page.locator('.grid .tile').count(), 21);
  await shot('narrow');

  // 收起前先变透明并回报主进程；再次打开时等背景到了才显示
  await page.evaluate(() => window.__clear(7));
  await page.waitForTimeout(60);
  assert.ok(await page.locator('#panel.closing').count(), 'plays the closing animation');
  assert.strictEqual(await page.evaluate(() => window.__cleared), undefined, 'waits for the animation before reporting');
  await page.waitForTimeout(300);
  assert.strictEqual(await page.evaluate(() => document.documentElement.classList.contains('cleared')), true, 'cleared before hiding');
  assert.strictEqual(await page.evaluate(() => window.__cleared), 7, 'reports back after painting the cleared frame');
  assert.strictEqual(await page.locator('#panel-bg').evaluate((el) => el.style.backgroundImage), '', 'background screenshot is released after hiding');
  await openPanel(page, { panelWidth: 720 });
  assert.strictEqual(await page.evaluate(() => document.documentElement.classList.contains('cleared')), false, 'visible again after reopening');

  // 实时模式：打开后先用截图，实时画面到了再淡入；收起时停止捕获
  await openPanel(page, { bgMode: 'live' });
  await page.waitForSelector('#panel-bg video.live-bg.on', { timeout: 3000 });
  await page.evaluate(() => window.__clear(8));
  await page.waitForTimeout(350);
  assert.strictEqual(await page.evaluate(() => window.__cleared), 8);
  assert.strictEqual(await page.locator('.live-bg').count(), 0, 'live capture stops when the panel is hidden');
  assert.ok(await page.evaluate(() => window.__liveStreams.every((s) => s.getTracks().every((t) => t.readyState === 'ended'))), 'all capture tracks stopped');
  await openPanel(page, { panelWidth: 720 });

  // 10. Esc 收起面板
  await page.keyboard.press('Escape');
  assert.strictEqual(await page.evaluate(() => window.__hidden), true);

  await browser.close();
  assert.deepStrictEqual(errors, [], 'no errors in the page');
  console.log('ui test: all checks passed' + (DOCS ? ' (docs images updated)' : ''));
})().catch((e) => { console.error(e); process.exit(1); });
