'use strict';

/* 性能模式：决定液态玻璃、实时渲染这些吃显卡的效果开到什么程度。
   设置里可以选「自动 / 高画质 / 均衡 / 省电」：
     高画质  效果全开（液态玻璃带色散，实时渲染按设置的帧数）
     均衡    液态玻璃只算一次（不做色散，开销约为高画质的三分之一，看起来几乎一样），实时渲染最多 60 帧
     省电    关掉液态玻璃只留模糊，实时渲染退回静态截图
   自动：用电池时用「省电」；否则按电脑配置选——
     CPU 不超过 4 核或内存不到 8GB、显卡加速不可用 → 省电
     NVIDIA / AMD 显卡并且内存 16GB 以上        → 高画质
     其他（Intel 核显、认不出的显卡）            → 均衡 */
const { app, powerMonitor } = require('electron');
const os = require('os');
const ctx = require('./context');
const { log } = require('./log');

const MODES = ['auto', 'high', 'balanced', 'saver'];
const NAMES = { high: '高画质', balanced: '均衡', saver: '省电' };

let hwTier = 'balanced';
let hwReason = '正在检测';
let onBattery = false;

function classify(info, feature) {
  const cores = os.cpus().length;
  const memGB = os.totalmem() / 1024 ** 3;
  if (feature && /^disabled/.test(String(feature.gpu_compositing || ''))) return ['saver', '显卡加速不可用'];
  if (cores <= 4 || memGB < 7.5) return ['saver', '配置较低'];
  const devs = (info && info.gpuDevice) || [];
  const gpu = devs.find((d) => d.active) || devs[0];
  const vendor = gpu ? gpu.vendorId : 0;
  if ((vendor === 0x10de || vendor === 0x1002) && memGB >= 15) return ['high', '独立显卡'];
  if (vendor === 0x8086) return ['balanced', '核显'];
  return ['balanced', '普通配置'];
}

// 启动后检测一次硬件，并跟踪是否在用电池；档位变了就调用 onChange
async function init(onChange) {
  const changed = () => { try { onChange(); } catch (_) {} };
  try {
    onBattery = !!(powerMonitor.isOnBatteryPower && powerMonitor.isOnBatteryPower());
    powerMonitor.on('on-battery', () => { onBattery = true; changed(); });
    powerMonitor.on('on-ac', () => { onBattery = false; changed(); });
  } catch (_) {}
  let info = null;
  let feature = null;
  try { info = await app.getGPUInfo('basic'); } catch (_) {}
  try { feature = app.getGPUFeatureStatus(); } catch (_) {}
  [hwTier, hwReason] = classify(info, feature);
  log('perf: ' + hwTier + ' (' + hwReason + ', ' + os.cpus().length + ' cores, ' + Math.round(os.totalmem() / 1024 ** 3) + 'GB)');
  changed();
}

function mode() {
  const m = ctx.state && ctx.state.settings.perfMode;
  return MODES.includes(m) ? m : 'auto';
}

// 现在实际用的档位：high | balanced | saver
function tier() {
  const m = mode();
  if (m !== 'auto') return m;
  return onBattery ? 'saver' : hwTier;
}

// 设置里「自动」后面显示的说明
function autoNote() {
  return '自动：' + NAMES[onBattery ? 'saver' : hwTier] + '（' + (onBattery ? '正在用电池' : hwReason) + '）';
}

module.exports = { MODES, init, mode, tier, autoNote, _classify: classify };
