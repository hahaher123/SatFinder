/* ===========================================================
 *  app.js —— 卫星对星助手主逻辑
 *  位置来源：GPS / 行政区 / 手动坐标，三者共用同一套计算与罗盘
 * =========================================================== */
(function () {
'use strict';

const LS_KEY = 'satfinder.v1';
const $ = function (id) { return document.getElementById(id); };

/* ---------------- 配置与状态 ---------------- */
const DEFAULT_CFG = {
  azMode: 'mag', declMode: 'wmm', manualDecl: 0, tol: 1,
  keep: true, sound: true, vib: true, smooth: 0.25, sensor: true,
  lastTab: 'aim', lastSat: null, fav: [], pol: 'v',
  /* 自定义卫星与内置星改名（用户数据，「恢复默认设置」不清除） */
  customSats: [], satOverrides: {},
  region: { p: '', c: '', d: '' }
};
/*
 * cfg 的初始化放在文件中部（store / load 定义之后），不能写在这里：
 *   const store 在本行下方才声明，此时仍处于「暂时性死区」，
 *   load() 里的 store.getItem 会抛 ReferenceError，被 load() 的 catch 吞掉，
 *   于是每次启动都读回默认配置 —— 卫星记忆 / 设置 / 上次页签 全都不会生效。
 *   实证：localStorage 里明明存着 lastSat="85.5|中星10号"，重启后 satIdx 仍是 -1。
 */
/* 位置状态 */
let loc = { lat: null, lon: null, alt: 0, acc: null, provider: '', ts: 0, src: null, label: '' };
/* 卫星状态 */
let satFilter = 'cn', satKw = '', satIdx = -1;
/* 罗盘状态 */
let cmp = { on: false, targetAz: 0, az: 0, elevDev: 0, acc: 3, locked: false, lockOnce: false, freeze: false, last: 0 };

/* 存储层：file:// 下 localStorage 可能不可用，退化为内存存储（会话内仍生效） */
const store = (function () {
  try {
    localStorage.setItem('__t', '1'); localStorage.removeItem('__t');
    return localStorage;
  } catch (e) {
    const m = {};
    return {
      getItem: function (k) { return (k in m) ? m[k] : null; },
      setItem: function (k, v) { m[k] = String(v); },
      removeItem: function (k) { delete m[k]; }
    };
  }
})();

function load() {
  try {
    const s = JSON.parse(store.getItem(LS_KEY) || '{}');
    const o = JSON.parse(JSON.stringify(DEFAULT_CFG));
    for (const k in s) o[k] = s[k];
    return o;
  } catch (e) { return JSON.parse(JSON.stringify(DEFAULT_CFG)); }
}
function save() {
  try { store.setItem(LS_KEY, JSON.stringify(cfg)); } catch (e) {}
}
function saveLoc() {
  try {
    store.setItem(LS_KEY + '.loc', JSON.stringify(loc));
  } catch (e) {}
}
function loadLoc() {
  try {
    const s = JSON.parse(store.getItem(LS_KEY + '.loc') || 'null');
    if (s && isFinite(s.lat) && isFinite(s.lon)) loc = s;
  } catch (e) {}
}

/* cfg 初始化：必须在这里 —— store / DEFAULT_CFG / load 此时都已定义 */
let cfg = load();
/* 更新检查状态：page 非空表示已发现新版本，按钮改为打开下载页 */
let upd = { page: '', busy: false };

/* ---------------- 原生 / Web 双通道 ---------------- */
const Native = (typeof window.SatBridge !== 'undefined') ? window.SatBridge : null;
window.SatNative = window.SatNative || {};

/* 桥调用失败必须留痕：原来的空 catch 会把「原生根本没响应」这类问题完全藏住
   （v1.1 的定位不触发 bug 就是这么被掩盖的，全靠 logcat 才挖出来） */
function bridgeLog(msg) {
  try { if (Native && Native.log) Native.log('[bridge] ' + msg); } catch (e) {}
}

const Src = {
  isNative: !!Native,
  startGps: function () {
    if (Native) { try { Native.startGps(); return; } catch (e) { bridgeLog('startGps 抛异常: ' + e); } }
    webGpsStart();
  },
  stopGps: function () {
    if (Native) { try { Native.stopGps(); return; } catch (e) { bridgeLog('stopGps 抛异常: ' + e); } }
    webGpsStop();
  },
  startCompass: function () {
    if (Native) { try { Native.startCompass(); return; } catch (e) { bridgeLog('startCompass 抛异常: ' + e); } }
    webCmpStart();
  },
  stopCompass: function () {
    if (Native) { try { Native.stopCompass(); return; } catch (e) { bridgeLog('stopCompass 抛异常: ' + e); } }
    webCmpStop();
  },
  startAr: function () {
    if (Native) { try { Native.startAr(); return; } catch (e) { bridgeLog('startAr 抛异常: ' + e); } }
  },
  stopAr: function () {
    if (Native) { try { Native.stopAr(); return; } catch (e) { bridgeLog('stopAr 抛异常: ' + e); } }
  },
  keepOn: function (v) {
    if (Native) { try { Native.keepScreenOn(v); return; } catch (e) {} }
    webKeepOn(v);
  },
  checkUpdate: function () {
    if (Native) { try { Native.checkUpdate(); return; } catch (e) { bridgeLog('checkUpdate 抛异常: ' + e); } }
    renderUpdate({ status: 'error', message: '网页版不支持检查更新' });
  },
  openUpdatePage: function (url) {
    if (Native) { try { Native.openUpdatePage(url); return; } catch (e) { bridgeLog('openUpdatePage 抛异常: ' + e); } }
    try { window.open(url, '_blank'); } catch (e) {}
  },
  beep: function (freq, ms) {
    if (Native) { try { Native.beep(freq, ms); return; } catch (e) {} }
    webBeep(freq, ms);
  },
  buzz: function (ms) {
    if (Native) { try { Native.vibrate(ms); return; } catch (e) {} }
    if (navigator.vibrate) { try { navigator.vibrate(ms); } catch (e) {} }
  },
  toast: function (t) {
    if (Native) { try { Native.toast(t); return; } catch (e) {} }
  },
  openLocationSettings: function () { if (Native) { try { Native.openLocationSettings(); } catch (e) { bridgeLog('openLocationSettings 抛异常: ' + e); } } },
  openAppSettings: function () { if (Native) { try { Native.openAppSettings(); } catch (e) { bridgeLog('openAppSettings 抛异常: ' + e); } } },
  diag: function () {
    if (Native) { try { return Native.locationDiagnostics() || ''; } catch (e) { bridgeLog('locationDiagnostics 抛异常: ' + e); } }
    return '';
  }
};

/* --- Web 兜底：GPS --- */
let _wid = null;
function webGpsStart() {
  if (!navigator.geolocation) { gpsChip('浏览器不支持定位', 'err'); return; }
  gpsChip('定位中…', 'idle');
  _wid = navigator.geolocation.watchPosition(function (p) {
    onFix(p.coords.latitude, p.coords.longitude, p.coords.altitude || 0, p.coords.accuracy, 'web');
  }, function (e) {
    let m = '定位失败';
    if (e.code === 1) m = '定位权限被拒绝';
    else if (e.code === 2) m = '位置不可用（检查 GPS/网络）';
    else if (e.code === 3) m = '定位超时';
    gpsChip(m, 'err');
    $('gMeta').textContent = m + '。可改用「行政区选择」或手动输入坐标。';
  }, { enableHighAccuracy: true, timeout: 20000, maximumAge: 2000 });
}
function webGpsStop() { if (_wid !== null) { navigator.geolocation.clearWatch(_wid); _wid = null; gpsChip('已停止', 'idle'); } }

/* --- Web 兜底：罗盘 --- */
let _absHandler = null;
function webCmpStart() {
  const D = window.DeviceOrientationEvent;
  if (!D) { $('cmpCalib').className = 'calib show'; $('cmpCalib').textContent = '本设备不支持方向传感器，仅可查看数值。'; return; }
  const start = function () {
    _absHandler = function (e) {
      let h = null;
      if (typeof e.webkitCompassHeading === 'number') h = e.webkitCompassHeading;
      else if (e.absolute === true && typeof e.alpha === 'number') h = 360 - e.alpha;
      if (h !== null) onCompass(h, e.beta || 0, 3);
    };
    window.addEventListener('deviceorientationabsolute', _absHandler);
    if (window.DeviceMotionEvent && typeof DeviceMotionEvent.requestPermission === 'function') {
      /* iOS: 已在按钮手势中请求过 */
    }
  };
  if (typeof D.requestPermission === 'function') {
    D.requestPermission().then(function (r) { if (r === 'granted') start(); }).catch(function () {});
  } else start();
}
function webCmpStop() {
  if (_absHandler) { window.removeEventListener('deviceorientationabsolute', _absHandler); _absHandler = null; }
}
let _wl = null;
function webKeepOn(v) {
  try {
    if (v && navigator.wakeLock) { navigator.wakeLock.request('screen').then(function (l) { _wl = l; }).catch(function () {}); }
    else if (_wl) { _wl.release(); _wl = null; }
  } catch (e) {}
}
let _ac = null;
function webBeep(freq, ms) {
  try {
    if (!_ac) _ac = new (window.AudioContext || window.webkitAudioContext)();
    const o = _ac.createOscillator(), g = _ac.createGain();
    o.type = 'sine'; o.frequency.value = freq || 880;
    g.gain.setValueAtTime(0.25, _ac.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, _ac.currentTime + (ms || 120) / 1000);
    o.connect(g); g.connect(_ac.destination); o.start(); o.stop(_ac.currentTime + (ms || 120) / 1000);
  } catch (e) {}
}

/* ---------------- 回调：原生调用 ---------------- */
function onFix(lat, lon, altM, accM, provider, cached) {
  const isCached = (cached === 1 || cached === '1');
  loc = { lat: lat, lon: lon, alt: altM || 0, acc: (typeof accM === 'number' ? accM : null), provider: provider || '', ts: Date.now(), src: 'gps', label: '手机 GPS', cached: isCached };
  /* 缓存位置只是占位，继续等真实定位；
     真实定位到手后：原生环境由原生侧静默撤销监听（避免把状态覆盖成「定位已停止」），
     web 兜底环境才需要在这里停掉 watchPosition */
  if (!isCached && !Src.isNative) Src.stopGps();
  gpsChip(isCached ? '缓存位置 · 等待刷新' : ('已定位 · ' + (loc.acc !== null ? '±' + loc.acc.toFixed(0) + 'm' : 'GPS')), isCached ? 'idle' : 'live');
  setLocUI(); saveLoc(); renderAll();
}
window.SatNative.onFix = onFix;
window.SatNative.onGpsStatus = function (st, code, diag) {
  gpsChip(st, code === 'ok' ? 'live' : (code === 'err' || code === 'denied' ? 'err' : 'idle'));
  if ($('gMeta')) $('gMeta').textContent = st;
  if ($('gDiag')) $('gDiag').textContent = diag ? ('自检：' + diag) : '';
  /*
   * 两个按钮都保持可点。曾经把「停止」在非定位阶段置灰，结果用户直接以为按钮坏了
   * （见 v1.3 反馈）。正确做法是让它一直可点、点了给明确反馈。
   */
};
/* az/elev = 顶边模型（罗盘页用）；camAz/camEl = 镜头模型（AR 页用，设备 -Z 轴）
 * 老版本原生只报 3 个参数，此时 camAz/camEl 为 null，AR 走降级换算。 */
function onCompass(azDeg, elevDeg, accuracy, camAzDeg, camElDeg) {
  cmp.az = azDeg; cmp.elevDev = elevDeg; cmp.acc = (typeof accuracy === 'number' ? accuracy : 3);
  cmp.last = Date.now();
  H.az = azDeg; H.elev = elevDeg; H.acc = cmp.acc; H.last = cmp.last;
  H.camAz = (typeof camAzDeg === 'number' && isFinite(camAzDeg)) ? camAzDeg : null;
  H.camEl = (typeof camElDeg === 'number' && isFinite(camElDeg)) ? camElDeg : null;
  scheduleLive();
}
window.SatNative.onCompass = onCompass;

function gpsChip(text, cls) {
  const c = $('gpsChip'); if (!c) return;
  c.textContent = text; c.className = 'chip ' + (cls || 'idle');
}

/* ---------------- 页签 ----------------
 * 三页：aim=对星（结果 + 当前目标摘要）、setup=位置与卫星（GPS / 卫星 / 行政区）、
 * ar=AR 实景对星（入口 + 使用说明）。
 * 旧版存的是 gps / region，这里做一次性归一化，避免老用户升级后停在不存在的页签上。 */
const TABS = ['aim', 'setup', 'ar'];
function normTab(t) {
  if (t === 'gps') return 'aim';
  if (t === 'region') return 'setup';
  return TABS.indexOf(t) >= 0 ? t : 'aim';
}
function showTab(t) {
  const cur = normTab(t);
  cfg.lastTab = cur; save();
  TABS.forEach(function (k) {
    $('pane-' + k).className = 'pane' + (k === cur ? '' : ' hidden');
  });
  document.querySelectorAll('.tab').forEach(function (b) { b.classList.toggle('on', b.dataset.tab === cur); });
  /* 两页高度差很多，切页后回到顶部，避免落在上一页卡片的中段 */
  try { window.scrollTo(0, 0); } catch (e) {}
}
document.querySelectorAll('.tab').forEach(function (b) {
  b.onclick = function () { showTab(b.dataset.tab); };
});

/* ---------------- 位置 UI ---------------- */
/* 对星页顶部摘要：一眼看清「当前用哪颗星、哪个位置算出来的」，点一下去改。
   合并前结果页不带这些信息，用户改完位置切回来常不确定结果是否已刷新。 */
function renderAimSummary() {
  if (!$('aimSummary')) return;
  const hasSat = satIdx >= 0;
  $('aimSat').textContent = hasSat ? ALL[satIdx][1] : '请选择卫星';
  $('aimSatMeta').textContent = hasSat
    ? ALL[satIdx][0].toFixed(1) + '°E · ' + ALL[satIdx][4] : '在「位置与卫星」页选择';
  if (loc.lat === null) $('aimLoc').textContent = '尚未确定观测位置';
  else {
    const src = loc.src === 'gps' ? '手机 GPS'
      : (loc.src === 'region' ? (loc.label || '行政区') : '手动坐标');
    $('aimLoc').textContent = src + ' · ' + fmtLat(loc.lat) + ' / ' + fmtLon(loc.lon);
  }
  $('aimSummary').classList.toggle('empty', !hasSat || loc.lat === null);
  /* AR 独立页摘要：与「对星」页共用同一目标与位置，避免两页信息不一致 */
  if ($('arPageTitle')) {
    if (!hasSat) {
      $('arPageTitle').innerHTML = '请选择卫星<small id="arPageSub">--</small>';
      $('arPageMeta').textContent = '请先在「位置与卫星」页确定位置与卫星。';
    } else {
      $('arPageTitle').innerHTML = ALL[satIdx][1] +
        '<small id="arPageSub">' + ALL[satIdx][0].toFixed(1) + '°E · ' + ALL[satIdx][4] + '</small>';
      if (loc.lat === null) {
        $('arPageMeta').textContent = '尚未确定观测位置，请先定位或选择行政区。';
      } else {
        const t = arTarget();
        $('arPageMeta').textContent = t
          ? '目标：方位 ' + t.az.toFixed(1) + '°　仰角 ' + t.elev.toFixed(1) + '°'
          : '当前无法计算目标角度。';
      }
    }
  }
}
function setLocUI() {
  renderAimSummary();
  if (loc.lat === null) return;
  $('gLat').textContent = fmtLat(loc.lat);
  $('gLon').textContent = fmtLon(loc.lon);
  const parts = [];
  if (loc.src === 'gps') parts.push('来源：手机 GPS');
  else if (loc.src === 'region') parts.push('来源：' + (loc.label || '行政区'));
  else if (loc.src === 'manual') parts.push('来源：手动坐标');
  if (loc.cached) parts.push('缓存位置，正在等待刷新');
  if (loc.acc !== null) parts.push('精度 ±' + loc.acc.toFixed(0) + ' m');
  if (loc.alt) parts.push('海拔 ' + loc.alt.toFixed(0) + ' m');
  if (loc.provider) parts.push(loc.provider);
  $('gMeta').textContent = parts.join(' · ');
}

/* ---------------- 行政区联动 ---------------- */
function fillProv() {
  const sel = $('rProv'), keep = cfg.region.p;
  sel.innerHTML = '<option value="">— 选择省 / 直辖市 —</option>';
  REGIONS.provinces().forEach(function (r) {
    const o = document.createElement('option'); o.value = r.code; o.textContent = r.name; sel.appendChild(o);
  });
  if (keep) { sel.value = keep; fillCity(); }
}
function fillCity() {
  const p = $('rProv').value, sel = $('rCity');
  sel.innerHTML = '<option value="">— 选择城市 —</option>';
  if (!p) { $('rDist').innerHTML = '<option value="">— 选择区县 —</option>'; $('rCoord').textContent = '尚未选择'; return; }
  REGIONS.cities(p).forEach(function (r) {
    const o = document.createElement('option'); o.value = r.code; o.textContent = r.name; sel.appendChild(o);
  });
  if (cfg.region.c && p === cfg.region.p) { sel.value = cfg.region.c; fillDist(); }
  else { fillDist(); pickRegionNode(REGIONS.get(p)); }
}
function fillDist() {
  const c = $('rCity').value, sel = $('rDist');
  sel.innerHTML = '<option value="">— 选择区县 —</option>';
  if (!c) return;
  REGIONS.districts(c).forEach(function (r) {
    const o = document.createElement('option'); o.value = r.code; o.textContent = r.name; sel.appendChild(o);
  });
  if (cfg.region.d && c === cfg.region.c) { sel.value = cfg.region.d; pickRegionNode(REGIONS.get(cfg.region.d)); }
  else { pickRegionNode(REGIONS.get(c)); }
}
function pickRegionNode(r) {
  if (!r) { $('rCoord').textContent = '尚未选择'; return; }
  cfg.region = { p: $('rProv').value, c: $('rCity').value, d: $('rDist').value }; save();
  $('rCoord').textContent = r.name + '：纬度 ' + fmtLat(r.lat) + ' / 经度 ' + fmtLon(r.lon);
  $('btnUseRegion').dataset.lat = r.lat; $('btnUseRegion').dataset.lon = r.lon; $('btnUseRegion').dataset.nm = r.name;
}
/* 按行政区代码回填省/市/县三级下拉（搜索命中后调用，避免下拉还是空的） */
function regionPath(r) {
  if (!r) return '';
  const names = [];
  let cur = r;
  while (cur) { names.unshift(cur.name); cur = cur.level > 0 ? REGIONS.get(cur.parent) : null; }
  return names.join(' / ');
}
function applyRegionByCode(code) {
  const r = REGIONS.get(code);
  if (!r) return false;
  if (r.level === 0) cfg.region = { p: r.code, c: '', d: '' };
  else if (r.level === 1) cfg.region = { p: r.parent, c: r.code, d: '' };
  else {
    const city = REGIONS.get(r.parent);
    cfg.region = { p: city ? city.parent : '', c: r.parent, d: r.code };
  }
  save();
  $('rProv').value = cfg.region.p || '';
  fillCity();
  if (cfg.region.c) { $('rCity').value = cfg.region.c; fillDist(); }
  if (cfg.region.d) $('rDist').value = cfg.region.d;
  pickRegionNode(REGIONS.get(cfg.region.d || cfg.region.c || cfg.region.p));
  return true;
}
function useRegion() {
  const b = $('btnUseRegion'), lat = parseFloat(b.dataset.lat), lon = parseFloat(b.dataset.lon);
  if (!isFinite(lat) || !isFinite(lon)) { return; }
  loc = { lat: lat, lon: lon, alt: 0, acc: null, provider: '', ts: Date.now(), src: 'region', label: b.dataset.nm || '' };
  setLocUI(); saveLoc(); renderAll();
}

/* ---------------- 卫星列表 ---------------- */
function satKey(s) { return s[0] + '|' + s[1]; }
/* ---- 有效卫星表 = 内置表（套用改名覆盖）+ 自定义卫星 ----
 * ALL 的下标即 satIdx；内置星的「编辑」不改 lib_sats.js 原表，
 * 而是把新值按原始键存进 cfg.satOverrides（应用升级后依然生效）。 */
function allSats() {
  return SATS.map(function (s) {
    const o = cfg.satOverrides[satKey(s)];
    return o ? o.slice() : s;
  }).concat(cfg.customSats || []);
}
let ALL = [];
function rebuildSats() { ALL = allSats(); if (satIdx >= ALL.length) satIdx = -1; }
function visibleList() {
  const kw = satKw.trim().toLowerCase();
  return ALL.map(function (s, i) { return { s: s, i: i }; }).filter(function (o) {
    const s = o.s;
    if (satFilter === 'cn' && !s[5]) return false;
    if (satFilter === 'fav' && cfg.fav.indexOf(satKey(s)) < 0) return false;
    if (satFilter === 'vis') {
      if (loc.lat === null) return true;
      if (look(loc.lat, loc.lon, s[0]).elev < 0) return false;
    }
    if (kw) {
      const t = (s[0] + ' ' + s[1] + ' ' + s[2] + ' ' + s[3]).toLowerCase();
      if (t.indexOf(kw) < 0) return false;
    }
    return true;
  });
}
/* 下拉菜单：轨位 + 名称 + 波段，已收藏的加 ★ */
function satLabel(s) {
  const fav = cfg.fav.indexOf(satKey(s)) >= 0;
  return (fav ? '★ ' : '') + s[0].toFixed(1) + '°E　' + s[1] + '　(' + s[4] + ')';
}
function fillSatSelect() {
  const sel = $('satSel'), list = visibleList();
  let idxs = list.map(function (o) { return o.i; });
  /* 当前选中的卫星必须留在下拉里，即使被筛选条件排除 */
  if (satIdx >= 0 && idxs.indexOf(satIdx) < 0) idxs = [satIdx].concat(idxs);
  sel.innerHTML = '';
  if (!idxs.length) {
    sel.innerHTML = '<option value="">（无匹配卫星）</option>';
    $('satCnt').textContent = '没有匹配的卫星';
    $('btnStar').className = 'starbtn'; $('btnStar').textContent = '☆';
    $('btnSatEdit').disabled = true;
    return;
  }
  const frag = document.createDocumentFragment();
  /*
   * 未选中时插一个占位项：否则下拉会默认显示第一颗卫星，
   * 用户以为已经选中，结果区却写着「请选择一颗卫星」，很容易误判成"记忆没实现"。
   */
  if (satIdx < 0) {
    const ph = document.createElement('option');
    ph.value = '';
    ph.textContent = '— 请选择卫星 —';
    frag.appendChild(ph);
  }
  idxs.forEach(function (i) {
    const o = document.createElement('option');
    o.value = String(i);
    o.textContent = satLabel(ALL[i]);
    frag.appendChild(o);
  });
  sel.appendChild(frag);
  if (satIdx >= 0) sel.value = String(satIdx); else sel.value = '';
  const fav = satIdx >= 0 && cfg.fav.indexOf(satKey(ALL[satIdx])) >= 0;
  $('btnSatEdit').disabled = satIdx < 0;
  $('btnStar').className = 'starbtn' + (fav ? ' on' : '');
  $('btnStar').textContent = fav ? '★' : '☆';
  $('satCnt').textContent = '下拉 ' + idxs.length + ' 颗 / 共 ' + ALL.length + ' 颗';
}
function esc(t) { return String(t).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

$('satSel').addEventListener('change', function () {
  if (this.value === '') return;
  selectSat(parseInt(this.value, 10));
});
$('btnStar').addEventListener('click', function () {
  if (satIdx < 0) return;
  const k = satKey(ALL[satIdx]), p = cfg.fav.indexOf(k);
  if (p >= 0) cfg.fav.splice(p, 1); else cfg.fav.push(k);
  save(); fillSatSelect(); Src.buzz(15);
});
function selectSat(i) {
  satIdx = i; cfg.lastSat = satKey(ALL[i]); save();
  $('satSel').value = String(i);
  fillSatSelect(); renderResult(); renderAimSummary();
}

/* ---------------- 卫星新增 / 编辑 ----------------
 * 自定义卫星存 cfg.customSats；内置星的修改按原始键存 cfg.satOverrides
 * （不动 lib_sats.js 原表，应用升级后依然生效）。
 * 删除确认用「两段式」：WebView 的 WebChromeClient 未接管 JS 对话框，
 * confirm() 会被静默拒绝（恒 false），不能依赖。 */
let satEdIdx = -2;   // -2=关闭；-1=新增；>=0=编辑（ALL 下标）
let satEdArmed = 0;  // 删除按钮的两段式确认时间戳

function openSatEdit(idx) {
  satEdIdx = idx;
  const isAdd = idx < 0;
  const s = isAdd ? null : ALL[idx];
  $('satEditTtl').textContent = isAdd ? '新增卫星' : '编辑卫星';
  $('satEditSub').textContent = isAdd ? '手动输入轨位与名称，保存在本机'
                                      : (s[1] + ' · ' + s[0].toFixed(1) + '\u00B0E');
  $('satEdLon').value = isAdd ? '' : s[0];
  $('satEdCn').value = isAdd ? '' : s[1];
  $('satEdEn').value = isAdd ? '' : s[2];
  $('satEdOp').value = isAdd ? '' : s[3];
  $('satEdBand').value = isAdd ? '' : s[4];
  $('satEdCnFlag').className = 'switch' + ((isAdd ? 1 : s[5]) ? ' on' : '');
  $('btnSatDel').classList.toggle('hidden', isAdd || idx < SATS.length);
  $('btnSatDel').textContent = '删除该卫星';
  satEdArmed = 0;
  $('satEdMsg').textContent = '';
  $('satEdit').classList.remove('hidden');
  $('satEdLon').focus();
}
function closeSatEdit() { $('satEdit').classList.add('hidden'); satEdIdx = -2; }
function satEdErr(t) { $('satEdMsg').textContent = t; }

$('btnSatAdd').onclick = function () { openSatEdit(-1); };
$('btnSatEdit').onclick = function () { if (satIdx >= 0) openSatEdit(satIdx); };
$('satEditBack').onclick = closeSatEdit;
$('satEdCnFlag').onclick = function () { this.classList.toggle('on'); };

$('btnSatSave').onclick = function () {
  if (satEdIdx === -2) return;
  const lonRaw = parseFloat($('satEdLon').value);
  if (!isFinite(lonRaw) || lonRaw < -180 || lonRaw > 360) { satEdErr('轨位无效：请输入 -180 ~ 360 之间的数值'); return; }
  const lon = Math.round((lonRaw < 0 ? lonRaw + 360 : lonRaw) * 10) / 10;
  const cn = $('satEdCn').value.trim();
  if (!cn) { satEdErr('请填写中文名'); return; }
  const en = $('satEdEn').value.trim() || cn;
  const op = $('satEdOp').value.trim() || '自定义';
  const band = $('satEdBand').value.trim() || 'Ku';
  const cnFlag = $('satEdCnFlag').classList.contains('on') ? 1 : 0;
  const entry = [lon, cn, en, op, band, cnFlag];
  const key = satKey(entry);
  const isAdd = satEdIdx < 0;
  const isCustom = !isAdd && satEdIdx >= SATS.length;
  const dup = ALL.some(function (s, i) { return satKey(s) === key && i !== satEdIdx; });
  if (dup) { satEdErr('已存在同轨位同名的卫星（' + key + '）'); return; }

  if (isAdd) {
    cfg.customSats.push(entry);
    rebuildSats();
    satIdx = ALL.length - 1;
  } else if (isCustom) {
    cfg.customSats[satEdIdx - SATS.length] = entry;
    rebuildSats();
    satIdx = ALL.map(function (x) { return satKey(x); }).indexOf(key);
  } else {
    const orig = SATS[satEdIdx];
    const same = orig[0] === lon && orig[1] === cn && orig[2] === en &&
                 orig[3] === op && orig[4] === band && orig[5] === cnFlag;
    if (same) delete cfg.satOverrides[satKey(orig)];
    else cfg.satOverrides[satKey(orig)] = entry;
    rebuildSats();
    satIdx = ALL.map(function (x) { return satKey(x); }).indexOf(key);
    if (satIdx < 0) satIdx = satEdIdx;
  }
  cfg.lastSat = key;
  save();
  fillSatSelect();
  renderResult();
  updateSettingInfo();
  closeSatEdit();
  if (Native && Native.toast) Native.toast('已保存：' + cn);
};

$('btnSatDel').onclick = function () {
  if (satEdIdx < SATS.length) return;
  const now = Date.now();
  if (!satEdArmed || now - satEdArmed > 3000) {
    satEdArmed = now;
    $('btnSatDel').textContent = '再点一次确认删除';
    setTimeout(function () {
      if (Date.now() - satEdArmed >= 2900) {
        satEdArmed = 0; $('btnSatDel').textContent = '删除该卫星';
      }
    }, 3000);
    return;
  }
  const s = ALL[satEdIdx];
  const k = satKey(s);
  cfg.customSats.splice(satEdIdx - SATS.length, 1);
  const fi = cfg.fav.indexOf(k);
  if (fi >= 0) cfg.fav.splice(fi, 1);
  if (cfg.lastSat === k) { cfg.lastSat = null; satIdx = -1; }
  save();
  rebuildSats();
  fillSatSelect();
  renderResult();
  updateSettingInfo();
  closeSatEdit();
  if (Native && Native.toast) Native.toast('已删除：' + s[1]);
};
document.querySelectorAll('.chips button[data-f]').forEach(function (b) {
  b.onclick = function () {
    satFilter = b.dataset.f;
    document.querySelectorAll('.chips button[data-f]').forEach(function (x) { x.classList.toggle('on', x.dataset.f === satFilter); });
    fillSatSelect();
  };
});
/* 接收极化：垂直/水平 —— 决定极化角的参考极化面（两者正交，相差 90°） */
function curPol() { return cfg.pol === 'h' ? 'h' : 'v'; }
function syncPolBtns() {
  document.querySelectorAll('.chips.pol button[data-p]').forEach(function (x) {
    x.classList.toggle('on', x.dataset.p === curPol());
  });
  if ($('skSub')) {
    $('skSub').textContent = (curPol() === 'h' ? '水平极化' : '垂直极化') + ' · 极化面相对本地铅垂线（±90°）';
  }
}
document.querySelectorAll('.chips.pol button[data-p]').forEach(function (b) {
  b.onclick = function () {
    cfg.pol = b.dataset.p; save();
    syncPolBtns(); renderResult();
  };
});
$('sSearch').addEventListener('input', function (e) { satKw = e.target.value; fillSatSelect(); });

/* ---------------- 结果三视图（俯视 / 立面 / 顶视，参考寻星精灵） ---------------- */
function svgEl(tag, attrs, parent) {
  const e = document.createElementNS(SVGNS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  if (parent) parent.appendChild(e);
  return e;
}
function clearSvg(svg) { while (svg.firstChild) svg.removeChild(svg.firstChild); }

/* 方位角·俯视图：上=北，蓝色指针指向目标方位；curAz 非空时叠加红色「手机当前朝向」指针 */
function drawAzView(svg, azDeg, curAz) {
  clearSvg(svg);
  const C = 110, R = 96;
  svgEl('circle', { cx: C, cy: C, r: R, fill: '#ffffff', stroke: '#d5dbe3', 'stroke-width': 1.5 }, svg);
  for (let a = 0; a < 360; a += 15) {
    const major = a % 45 === 0;
    svgEl('line', { x1: C, y1: C - R + 4, x2: C, y2: C - R + (major ? 14 : 9),
      stroke: major ? '#7c8aa0' : '#c3ccd6', 'stroke-width': major ? 2 : 1,
      transform: 'rotate(' + a + ' ' + C + ' ' + C + ')' }, svg);
  }
  [['北', 0, '#d3453f'], ['东', 90, '#5b6779'], ['南', 180, '#5b6779'], ['西', 270, '#5b6779']].forEach(function (m) {
    const a = m[1] * Math.PI / 180;
    const t = svgEl('text', { x: C + Math.sin(a) * (R - 27), y: C - Math.cos(a) * (R - 27) + 5,
      'text-anchor': 'middle', 'font-size': 15, 'font-weight': '600', fill: m[2] }, svg);
    t.textContent = m[0];
  });
  const g = svgEl('g', { transform: 'rotate(' + (azDeg || 0) + ' ' + C + ' ' + C + ')' }, svg);
  svgEl('polygon', { points: C + ',' + (C - R + 18) + ' ' + (C - 7) + ',' + (C - R + 40) + ' ' + (C + 7) + ',' + (C - R + 40), fill: '#1a6fd4' }, g);
  svgEl('line', { x1: C, y1: C - R + 40, x2: C, y2: C + 8, stroke: '#1a6fd4', 'stroke-width': 3, 'stroke-linecap': 'round' }, g);
  svgEl('circle', { cx: C, cy: C, r: 6, fill: '#1a6fd4' }, svg);
  if (typeof curAz === 'number') {
    const gc = svgEl('g', { transform: 'rotate(' + curAz + ' ' + C + ' ' + C + ')' }, svg);
    svgEl('line', { x1: C, y1: C + 6, x2: C, y2: C - R + 44, stroke: '#e34d4d', 'stroke-width': 3, 'stroke-linecap': 'round' }, gc);
    svgEl('circle', { cx: C, cy: C - R + 44, r: 5, fill: '#e34d4d' }, gc);
  }
}

/* 仰角·立面图：地面线 + 视线，负仰角画入地下；curElev 非空时叠加手机当前仰角 */
function drawElView(svg, elev, curElev) {
  clearSvg(svg);
  const ox = 34, oy = 140, L = 150;
  for (let x = 14; x < 210; x += 14) {
    svgEl('line', { x1: x, y1: oy, x2: x - 8, y2: oy + 8, stroke: '#c3ccd6', 'stroke-width': 1 }, svg);
  }
  svgEl('line', { x1: 8, y1: oy, x2: 212, y2: oy, stroke: '#7c8aa0', 'stroke-width': 2 }, svg);
  const below = (elev || 0) < 0;
  const col = below ? '#b3bcc7' : '#1a6fd4';
  const a = (elev || 0) * Math.PI / 180;
  const ex = ox + Math.cos(a) * L, ey = oy - Math.sin(a) * L;
  svgEl('line', { x1: ox, y1: oy, x2: ex, y2: ey, stroke: col, 'stroke-width': 3, 'stroke-linecap': 'round' }, svg);
  svgEl('polygon', { points: (ox - 11) + ',' + oy + ' ' + (ox + 11) + ',' + oy + ' ' + ox + ',' + (oy - 15),
    fill: '#ffffff', stroke: '#5b6779', 'stroke-width': 2 }, svg);
  svgEl('circle', { cx: ex, cy: ey, r: 6, fill: below ? '#b3bcc7' : '#f0b429', stroke: col, 'stroke-width': 1.5 }, svg);
  if (Math.abs(elev) > 0.5 && Math.abs(elev) <= 89.5) {
    const r = 46, px = ox + Math.cos(a) * r, py = oy - Math.sin(a) * r;
    svgEl('path', { d: 'M ' + (ox + r) + ' ' + oy + ' A ' + r + ' ' + r + ' 0 0 ' + (elev > 0 ? 1 : 0) + ' ' + px.toFixed(1) + ' ' + py.toFixed(1),
      fill: 'none', stroke: '#c8811a', 'stroke-width': 1.5, 'stroke-dasharray': '3 3' }, svg);
  }
  if (typeof curElev === 'number') {
    const a2 = curElev * Math.PI / 180;
    svgEl('line', { x1: ox, y1: oy, x2: ox + Math.cos(a2) * (L - 24), y2: oy - Math.sin(a2) * (L - 24),
      stroke: '#e34d4d', 'stroke-width': 2.5, 'stroke-linecap': 'round', 'stroke-dasharray': '7 4' }, svg);
  }
  const t = svgEl('text', { x: ox + 66, y: oy - (elev >= 0 ? 26 : 14), 'font-size': 14, fill: '#c8811a', 'font-weight': '600' }, svg);
  t.textContent = (elev || 0).toFixed(1) + '°';
  if (below) {
    const w = svgEl('text', { x: 110, y: 58, 'text-anchor': 'middle', 'font-size': 13, fill: '#d3453f', 'font-weight': '600' }, svg);
    w.textContent = '地平线以下，无法接收';
  }
}

/* 极化角·顶视图：外圈为天线口径，中间高频头按极化角旋转 */
function drawSkView(svg, skew) {
  clearSvg(svg);
  const C = 110, Cy = 86, R = 62;
  svgEl('circle', { cx: C, cy: Cy, r: R, fill: '#ffffff', stroke: '#d5dbe3', 'stroke-width': 1.5 }, svg);
  svgEl('line', { x1: C, y1: Cy - R - 8, x2: C, y2: Cy + R + 8, stroke: '#b3bcc7', 'stroke-width': 1, 'stroke-dasharray': '4 4' }, svg);
  const g = svgEl('g', { transform: 'rotate(' + (skew || 0) + ' ' + C + ' ' + Cy + ')' }, svg);
  svgEl('rect', { x: C - 9, y: Cy - R + 12, width: 18, height: 36, rx: 3, fill: '#e8f1fd', stroke: '#1a6fd4', 'stroke-width': 2 }, g);
  svgEl('line', { x1: C, y1: Cy - R + 12, x2: C, y2: Cy + R - 12, stroke: '#1a6fd4', 'stroke-width': 2 }, g);
  svgEl('circle', { cx: C, cy: Cy, r: 5, fill: '#1a6fd4' }, g);
  const t = svgEl('text', { x: C, y: Cy + R + 28, 'text-anchor': 'middle', 'font-size': 13, fill: '#c8811a', 'font-weight': '600' }, svg);
  t.textContent = ((skew || 0) >= 0 ? '面向天线顺时针 ' : '面向天线逆时针 ') + Math.abs(skew || 0).toFixed(1) + '°';
}

/* ---------------- 实时姿态：手机罗盘(方位角) + 加速度(俯仰角) ---------------- */
/* 设备给出的方位角是相对磁北的；切到真北基准时补磁偏角 */
const H = { on: false, az: null, elev: null, camAz: null, camEl: null, acc: 3, last: 0, timer: null, lastPaint: 0, warnTimer: null, warned: false };
function liveAzShown() {
  if (H.az === null) return null;
  return cfg.azMode === 'mag' ? H.az : norm360(H.az + currentDecl());
}
function startHeading() {
  /*
   * 已开启时也要有回应。这和「定位页停止按钮点了没反应」是同一类问题：
   * 用户点了按钮却看不到任何变化，就会判定按钮坏了。
   */
  if (H.on) {
    $('liveHint').textContent = '实时方向已在运行中；若数值长时间不刷新，请把手机平放做「8」字校准。';
    return;
  }
  H.on = true;
  if ($('setSensor')) $('setSensor').classList.add('on');
  H.warned = false;
  $('liveBox').classList.remove('off');
  Src.startCompass();
  $('liveHint').textContent = '已开启：三视图中红色指针 = 手机当前朝向与仰角。';
  updateViewLegends();
  paintLive();
  /* 3 秒内收不到方向数据就给现场提示（这是"只有蓝针没红针"最常见的原因） */
  clearTimeout(H.warnTimer);
  H.warnTimer = setTimeout(function () {
    if (!H.on || H.az !== null) return;
    H.warned = true;
    $('liveHint').textContent = '已开启实时方向，但未收到方向传感器数据：请确认手机带电子罗盘，'
      + '并把手机平放做「8」字校准；此时方位图只会有蓝色目标指针。';
    updateViewLegends();
  }, 3000);
}
function stopHeading() {
  if (!H.on) {
    $('liveHint').textContent = '当前未开启实时方向，点「开启实时方向」开始。';
    return;
  }
  H.on = false;
  if ($('setSensor')) $('setSensor').classList.remove('on');
  $('liveBox').classList.add('off');
  Src.stopCompass();
  clearTimeout(H.timer); H.timer = null;
  clearTimeout(H.warnTimer); H.warnTimer = null;
  H.warned = false;
  H.az = null; H.elev = null;
  $('liveAz').textContent = '--'; $('liveEl').textContent = '--';
  $('liveHint').textContent = '已停止实时方向，点击「开启实时方向」恢复。';
  renderResult();
}
/* 防御：任何进入 SVG rotate() 的角度必须是有限数，NaN 会让图形整体消失 */
function num(v, fallback) {
  const n = typeof v === 'number' ? v : parseFloat(v);
  return isFinite(n) ? n : (fallback || 0);
}
function paintLive() {
  if (!H.on) return;
  const fresh = (Date.now() - H.last) < 1500 && H.az !== null;
  const shown = liveAzShown();
  if (fresh && H.warned) {
    H.warned = false;
    $('liveHint').textContent = '已开启：三视图中红色指针 = 手机当前朝向与仰角。';
  }
  updateViewLegends();
  $('liveAzMode').textContent = cfg.azMode === 'mag' ? '磁北' : '真北';
  $('liveAz').textContent = fresh ? (shown.toFixed(1) + '°') : '--';
  $('liveEl').textContent = (fresh && H.elev !== null) ? (H.elev.toFixed(1) + '°') : '--';
  if (lastResult && fresh) {
    const useMag = cfg.azMode === 'mag';
    drawAzView($('vAz'), useMag ? lastResult.azM : lastResult.az, shown);
    drawElView($('vEl'), lastResult.elev, H.elev);
  }
}
function scheduleLive() {
  if (!H.on) return;
  const now = Date.now();
  if (now - H.lastPaint < 100) {
    if (!H.timer) H.timer = setTimeout(function () { H.timer = null; paintLive(); }, 120);
    return;
  }
  H.lastPaint = now;
  paintLive();
}

let lastResult = null;
/* 图例：明确告诉用户图上「几根指针、各自含义」，避免误判"只有一个指针"。
 * 分三态——实时方向未开 / 已开但传感器还没数据 / 已开且数据到位。 */
function updateViewLegends() {
  const az = $('azLeg'), el = $('elLeg');
  const live = H.on && (Date.now() - H.last) < 3000;
  const hasAz = live && H.az !== null, hasEl = live && H.elev !== null;
  if (az) az.textContent = !H.on
    ? '蓝针 = 目标方位（点下方「开启实时方向」后显示红针）'
    : (hasAz ? '蓝针 = 目标方位　红针 = 手机当前朝向'
             : '蓝针 = 目标方位（等待方向传感器数据…）');
  if (el) el.textContent = !H.on
    ? '实线 = 目标仰角（开启实时方向后显示红色虚线）'
    : (hasEl ? '实线 = 目标仰角　红色虚线 = 手机当前仰角'
             : '实线 = 目标仰角（等待姿态传感器数据…）');
}
function renderViews(v) {
  const useMag = cfg.azMode === 'mag';
  lastResult = v;
  updateViewLegends();
  if (!v) { ['vAz', 'vEl', 'vSk'].forEach(function (id) { clearSvg($(id)); }); return; }
  drawAzView($('vAz'), num(useMag ? v.azM : v.az), (H.on && H.az !== null ? num(liveAzShown()) : null));
  drawElView($('vEl'), num(v.elev), (H.on && H.elev !== null ? num(H.elev) : null));
  drawSkView($('vSk'), num(v.skew));
  const elCard = $('vEl').closest('.view');
  if (elCard) elCard.classList.toggle('bad', v.elev < 0);
}

/* ---------------- 结果 ---------------- */
function currentDecl() {
  if (loc.lat === null) return 0;
  if (cfg.declMode === 'manual') return parseFloat(cfg.manualDecl) || 0;
  return magDecl(loc.lat, loc.lon, (loc.alt || 0) / 1000, new Date());
}
function renderResult() {
  const war = $('resWarn'); war.innerHTML = '';
  if (satIdx < 0) { $('resMeta').textContent = '请选择一颗卫星'; renderViews(null); return; }
  if (loc.lat === null) {
    const s0 = ALL[satIdx];
    $('resTitle').innerHTML = esc(s0[1]) + '<small>' + (s0[2] && s0[2] !== s0[1] ? esc(s0[2]) + ' · ' : '') + s0[0].toFixed(1) + '°E · ' + esc(s0[4]) + '</small>';
    $('aAzM').textContent = '--'; $('aEl').textContent = '--'; $('aSk').textContent = '--'; $('aAzT').textContent = '真北 --';
    $('resMeta').textContent = '等待位置信息…'; renderViews(null); return;
  }
  const s = ALL[satIdx], v = look(num(loc.lat), num(loc.lon), num(s[0])), dcl = num(currentDecl());
  if (!isFinite(v.az) || !isFinite(v.elev)) {
    $('resMeta').textContent = '位置数据异常，无法计算（请重新定位或改用行政区选择）';
    renderViews(null); return;
  }
  const azM = toMagAz(v.az, dcl);
  const useMag = cfg.azMode === 'mag';
  /* 新增卫星暂无中文译名，cn 与 en 相同；此时副标题不再重复英文名 */
  const enPart = (s[2] && s[2] !== s[1]) ? esc(s[2]) + ' · ' : '';
  $('resTitle').innerHTML = esc(s[1]) + '<small>' + enPart + s[0].toFixed(1) + '°E · ' + esc(s[3]) + ' · ' + esc(s[4]) + '</small>';
  $('lblAz').textContent = useMag ? '方位角（磁北）' : '方位角（真北）';
  $('aAzM').textContent = (useMag ? azM : v.az).toFixed(1) + '°';
  $('aAzT').textContent = useMag ? ('真北 ' + v.az.toFixed(1) + '°') : ('磁北 ' + azM.toFixed(1) + '°');
  $('aEl').textContent = v.elev.toFixed(1) + '°';
  const pol = curPol(), pa = polAngle(v.skew, pol);
  syncPolBtns();
  $('aSk').textContent = pa.toFixed(1) + '°';
  renderViews({ elev: v.elev, az: v.az, azM: azM, skew: pa });
  const d = new Date();
  $('resMeta').innerHTML =
    '星地距离 <b>' + Math.round(v.dist).toLocaleString('en-US') + ' km</b>　极化角 ' + (pa >= 0 ? '+' : '') + pa.toFixed(1) + '°（' + (pol === 'h' ? '水平' : '垂直') + '极化，面向天线正值顺时针）<br>' +
    '磁偏角 <b>' + (dcl >= 0 ? '+' : '') + dcl.toFixed(2) + '°</b>（' + (cfg.declMode === 'manual' ? '手动' : 'WMM2025 模型，按当前日期 ' + d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())) + '）<br>' +
    '观测点 ' + fmtLat(loc.lat) + ' / ' + fmtLon(loc.lon) + '　' + (loc.src === 'region' ? loc.label : (loc.src === 'gps' ? '手机 GPS' : '手动坐标')) +
    (s[6] ? '<br>NORAD ' + esc(s[6]) + ' · ' + esc(s[7]) + ' · ' + esc(s[8]) + ' · 发射 ' + esc(s[9]) + ' · 倾角 ' + Number(s[10]).toFixed(2) + '° · ' + esc(s[11]) : '');
  if (v.elev < 0) war.innerHTML = '<div class="warnbox">该卫星位于本地地平线以下（仰角 ' + v.elev.toFixed(1) + '°），当前位置无法接收。</div>';
  else if (v.elev < 5) war.innerHTML = '<div class="warnbox">低仰角（' + v.elev.toFixed(1) + '°）：易受地形、树木和建筑物遮挡，实际接收需视通视条件而定。</div>';
}
function pad(n) { return n < 10 ? '0' + n : '' + n; }
function renderAll() {
  fillSatSelect(); renderResult(); updateSettingInfo(); renderAimSummary();
  /* 设置页「数据结构」一行：原来没有任何代码写过它，永远停在 "--" */
  if ($('setSatCnt')) $('setSatCnt').textContent = ALL.length + ' 颗（含自定义 ' + (cfg.customSats || []).length + ' 颗）';
  syncPolBtns();
}

/* ---------------- 罗盘页 ---------------- */
const SVGNS = 'http://www.w3.org/2000/svg';
function initDial() {
  const svg = $('dial');
  svg.innerHTML = '';
  const g = function (id) { const e = document.createElementNS(SVGNS, 'g'); e.setAttribute('id', id); svg.appendChild(e); return e; };
  /* 底盘 */
  const bg = document.createElementNS(SVGNS, 'circle');
  bg.setAttribute('cx', 150); bg.setAttribute('cy', 150); bg.setAttribute('r', 146);
  bg.setAttribute('fill', '#111a24'); bg.setAttribute('stroke', '#2b3d52'); bg.setAttribute('stroke-width', '2');
  svg.appendChild(bg);
  const gd = g('gDial'), gt = g('gTarget');
  for (let a = 0; a < 360; a += 5) {
    const major = a % 30 === 0, ln = document.createElementNS(SVGNS, 'line');
    ln.setAttribute('x1', 150); ln.setAttribute('y1', 8);
    ln.setAttribute('x2', 150); ln.setAttribute('y2', major ? 22 : 14);
    ln.setAttribute('stroke', major ? '#8fb3d9' : '#4a6076');
    ln.setAttribute('stroke-width', major ? 2 : 1);
    ln.setAttribute('transform', 'rotate(' + a + ' 150 150)');
    gd.appendChild(ln);
  }
  const mark = function (a, txt, dy, size, color) {
    const el = document.createElementNS(SVGNS, 'text');
    el.setAttribute('x', 150); el.setAttribute('y', dy);
    el.setAttribute('text-anchor', 'middle'); el.setAttribute('font-size', size);
    el.setAttribute('fill', color); el.setAttribute('font-weight', '600');
    el.setAttribute('font-family', 'ui-monospace,Menlo,Consolas,sans-serif');
    el.textContent = txt;
    el.setAttribute('transform', 'rotate(' + a + ' 150 150) rotate(' + (-a) + ' 150 ' + dy + ')');
    gd.appendChild(el);
  };
  for (let a = 0; a < 360; a += 30) mark(a, '' + a, 40, 14, '#9fb4cc');
  [['N', 0, '#e34d4d'], ['E', 90, '#9fb4cc'], ['S', 180, '#9fb4cc'], ['W', 270, '#9fb4cc']].forEach(function (m) {
    mark(m[1], m[0], 72, 20, m[2]);
  });
  /* 目标指针 */
  const poly = document.createElementNS(SVGNS, 'polygon');
  poly.setAttribute('points', '150,24 143,44 157,44');
  poly.setAttribute('fill', '#39e08b');
  poly.setAttribute('id', 'targetArrow');
  gt.appendChild(poly);
  const arc = document.createElementNS(SVGNS, 'circle');
  arc.setAttribute('cx', 150); arc.setAttribute('cy', 150); arc.setAttribute('r', 128);
  arc.setAttribute('fill', 'none'); arc.setAttribute('stroke', '#39e08b');
  arc.setAttribute('stroke-width', '1'); arc.setAttribute('stroke-dasharray', '2 6'); arc.setAttribute('opacity', '.5');
  gt.appendChild(arc);
}
function openCompass() {
  if (satIdx < 0 || loc.lat === null) { alert('请先选择卫星并获取位置'); return; }
  const s = ALL[satIdx], dcl = currentDecl(), v = look(loc.lat, loc.lon, s[0]);
  const piece = $('compass');
  piece.classList.remove('hidden');
  $('cmpTitle').textContent = s[1] + '  ' + s[0].toFixed(1) + '°E';
  $('cmpSub').textContent = '目标：方位 ' + (cfg.azMode === 'mag' ? toMagAz(v.az, dcl) : v.az).toFixed(1) + '°　仰角 ' + v.elev.toFixed(1) + '°　极化 ' + polAngle(v.skew, curPol()).toFixed(1) + '°';
  cmp.targetAz = num(cfg.azMode === 'mag' ? toMagAz(v.az, dcl) : v.az);
  cmp.targetElev = num(v.elev);
  cmp.on = true; cmp.locked = false; cmp.lockOnce = false; cmp.freeze = false;
  cmp.smoothed = null;
  $('btnLock').textContent = '锁定读数';
  $('cmpUnit').textContent = cfg.azMode === 'mag' ? '磁北' : '真北';
  Src.startCompass();
  Src.keepOn(cfg.keep);
  loop();
  pintodem('tglSound', cfg.sound ? '提示音 开' : '提示音 关', cfg.sound);
  pintodem('tglVib', cfg.vib ? '震动 开' : '震动 关', cfg.vib);
  /* 仰角标尺 */
  $('tiltMark').style.left = Math.max(0, Math.min(100, v.elev / 90 * 100)) + '%';
  $('tiltFill').style.width = Math.max(0, Math.min(100, v.elev / 90 * 100)) + '%';
}
function pintodem(id, txt, on) { $(id).textContent = txt; $(id).classList.toggle('on', !!on); }
function closeCompass() {
  cmp.on = false; $('compass').classList.add('hidden');
  Src.stopCompass(); Src.keepOn(false);
  if (_wl) { try { _wl.release(); } catch (e) {} _wl = null; }
}
let _raf = null;
function loop() {
  if (!cmp.on) return;
  const now = Date.now();
  const fresh = (now - cmp.last) < 1200;
  let az = cmp.az;
  if (cmp.smoothed === null) {
    /*
     * 只在拿到「新鲜读数」时初始化平滑起点。
     * 否则会拿打开罗盘前最后一次读数（实时方向关掉时可能是很久以前的朝向，
     * 甚至初始值 0）当起点，第一个真实读数到达后指针会从错误位置缓慢转过去。
     */
    if (fresh) cmp.smoothed = az;
  } else {
    const k = cfg.smooth;
    let d = az - cmp.smoothed;
    while (d > 180) d -= 360; while (d < -180) d += 360;
    cmp.smoothed = norm360(cmp.smoothed + d * k);
  }
  const shown = cmp.freeze ? cmp.frozen : cmp.smoothed;
  $('gDial').setAttribute('transform', 'rotate(' + (-num(shown)) + ' 150 150)');
  $('gTarget').setAttribute('transform', 'rotate(' + (num(cmp.targetAz) - num(shown)) + ' 150 150)');
  const diff = angDiff(num(shown), cmp.targetAz);
  const box = $('deltaBox');
  $('deltaNum').textContent = (diff >= 0 ? '+' : '') + diff.toFixed(1) + '°';
  const inTol = Math.abs(diff) <= cfg.tol;
  box.classList.toggle('lock', inTol);
  if (fresh) {
    $('deltaTxt').textContent = inTol ? '已对准：向左/向右微调至偏差最小' : (diff > 0 ? '向左转 ' + Math.abs(diff).toFixed(1) + '°' : '向右转 ' + Math.abs(diff).toFixed(1) + '°');
  } else {
    $('deltaTxt').textContent = '等待方向传感器数据…（请远离金属物体并校准）';
  }
  /* 仰角 */
  const cur = cmp.elevDev;
  $('tiltCur').style.left = Math.max(0, Math.min(100, (cur + 90) / 180 * 100)) + '%';
  const de = cur - cmp.targetElev;
  $('tiltNum').textContent = '当前 ' + cur.toFixed(0) + '° / Δ' + (de >= 0 ? '+' : '') + de.toFixed(0) + '°';
  /* 提示 */
  const cal = $('cmpCalib');
  cal.classList.toggle('show', fresh && cmp.acc > 2);
  /* 到位反馈（边沿触发） */
  if (inTol && fresh && !cmp.lockOnce) {
    cmp.lockOnce = true;
    if (cfg.sound) Src.beep(1000, 160);
    if (cfg.vib) Src.buzz(120);
  } else if (!inTol) cmp.lockOnce = false;
  _raf = requestAnimationFrame(loop);
}

/* ---------------- AR 实景对星 ----------------
 * 原生把相机预览垫在 WebView 下面，本层只画叠加 UI：
 *  - 屏幕中心 = 手机镜头当前指向（方位/仰角由罗盘数据流换算得出）；
 *  - 卫星标记按显示视场角(fovX/fovY，由原生 onArReady 报告)换算屏幕坐标，
 *    出视野时钉在边缘并亮对应方向键；
 *  - 方向键 ◀▶▲▼ 按偏差点亮，中心键在容差内变绿；对准后观察镜头里
 *    中心处有无树木/建筑遮挡。
 * 角度基准与罗盘页一致：azMode=mag 直接比磁北，true 则两侧都加磁偏角。
 * ★ 姿势模型：AR 是「拍照姿势」（镜头对准目标），姿态必须取原生上报的
 *   「镜头轴」读数(camAz/camEl = 设备 −Z)；罗盘页那套 az/elev 是「手机顶边」的
 *   指向（魔杖模型），手机竖起时顶边水平投影趋近 0、方位在退化区乱翻，
 *   照搬会得到「抬起时方位反向」（2026-12-07 真机实测踩坑）。 */
const AR = { on: false, fovX: 62, fovY: 45, fovReady: false, raf: null, lastPaint: 0,
             azSm: null, elSm: null, alignedOnce: false };

function arTarget() {
  if (satIdx < 0 || loc.lat === null) return null;
  const s = ALL[satIdx], v = look(num(loc.lat), num(loc.lon), num(s[0]));
  if (!isFinite(v.az) || !isFinite(v.elev)) return null;
  return { az: num(cfg.azMode === 'mag' ? toMagAz(v.az, currentDecl()) : v.az),
           elev: num(v.elev), name: s[1], lon: s[0] };
}

function fitArSvg() {
  const st = $('arStage'), svg = $('arSvg');
  const w = st.clientWidth, h = st.clientHeight;
  if (w > 0 && h > 0) {
    svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
  }
}

function openAr() {
  if (!Native) return;
  const t = arTarget();
  if (!t) { alert('请先选择卫星并获取位置'); return; }
  if (t.elev < 0) { alert('该卫星在本地地平线以下（仰角 ' + t.elev.toFixed(1) + '°），无法对星'); return; }
  AR.on = true;
  AR.fovReady = false; AR.fovX = 62; AR.fovY = 45;
  AR.azSm = null; AR.elSm = null; AR.alignedOnce = false;
  AR.lastPaint = 0;
  document.body.classList.add('ar-on'); /* 关键：body 背景透出相机层 */
  $('arView').classList.remove('hidden');
  $('arTitle').textContent = t.name + '  ' + t.lon.toFixed(1) + '°E';
  $('arSub').textContent = '目标：方位 ' + t.az.toFixed(1) + '°　仰角 ' + t.elev.toFixed(1) + '°';
  $('arUnit').textContent = cfg.azMode === 'mag' ? '磁北' : '真北';
  $('arCenter').classList.remove('ok');
  $('arHint').textContent = '正在启动相机…（首次使用会请求相机权限）';
  fitArSvg();
  Src.startCompass();
  Src.keepOn(cfg.keep);
  Src.startAr();
  arLoop();
}

function closeAr() {
  if (!AR.on) return;
  AR.on = false;
  if (AR.raf !== null) { cancelAnimationFrame(AR.raf); AR.raf = null; }
  $('arView').classList.add('hidden');
  document.body.classList.remove('ar-on');
  Src.stopAr();
  Src.keepOn(false);
  Src.stopCompass();
  /* 实时方向若原本开着（H.on），恢复传感器监听，红针不至于停摆 */
  if (H.on && !document.hidden) Src.startCompass();
  AR.azSm = null; AR.elSm = null;
}

/* AR 姿态换算：返回 {fresh, dAz, dEl, curAz, curEl, curElSrc}
 * ★ AR 是拍照姿势，必须用「镜头轴」读数（原生 camAz/camEl），不能用顶边模型：
 *   手机竖起时顶边水平投影≈0，方位在退化区乱翻（v1.4.1 实测「抬起时方位反了」）。
 *   老版本原生没有镜头读数时才降级：镜头仰角 = 顶边仰角 − 90°（拿平是 -90，竖直是 0）。 */
function arPose(t) {
  const hasCam = (typeof H.camAz === 'number' && typeof H.camEl === 'number');
  const srcAz = hasCam ? H.camAz : H.az;
  const srcEl = hasCam ? H.camEl : (H.elev === null ? null : H.elev - 90);
  const fresh = (Date.now() - H.last) < 1500 && srcAz !== null && srcEl !== null;
  if (fresh) {
    if (AR.azSm === null) { AR.azSm = srcAz; AR.elSm = srcEl; }
    let d = srcAz - AR.azSm;
    while (d > 180) d -= 360; while (d < -180) d += 360;
    AR.azSm = norm360(AR.azSm + d * cfg.smooth);
    AR.elSm = AR.elSm + (srcEl - AR.elSm) * cfg.smooth;
  }
  const curAz = (AR.azSm === null) ? null : (cfg.azMode === 'mag' ? AR.azSm : norm360(AR.azSm + currentDecl()));
  const curEl = (AR.elSm === null) ? null : AR.elSm; /* 已是镜头仰角 */
  if (curAz === null || !fresh) return { fresh: false, dAz: null, dEl: null, curAz: curAz, curEl: curEl };
  return { fresh: true, dAz: angDiff(curAz, t.az), dEl: curEl - t.elev, curAz: curAz, curEl: curEl };
}

function arLoop() {
  if (!AR.on) return;
  const now = Date.now();
  if (now - AR.lastPaint >= 66) {   /* 15fps 足够引导用，省电 */
    AR.lastPaint = now;
    arPaint();
  }
  AR.raf = requestAnimationFrame(arLoop);
}

function arPaint() {
  const t = arTarget();
  if (!t) return;
  const p = arPose(t);
  const tol = num(cfg.tol, 1);
  const st = $('arStage'), svg = $('arSvg');
  const W = st.clientWidth, H2 = st.clientHeight;

  /* 方向键与中心键 */
  const inAz = p.dAz !== null && Math.abs(p.dAz) <= tol;
  const inEl = p.dEl !== null && Math.abs(p.dEl) <= tol;
  const aligned = p.fresh && inAz && inEl;
  $('arKeyL').classList.toggle('on', p.dAz !== null && p.dAz > tol);
  $('arKeyR').classList.toggle('on', p.dAz !== null && p.dAz < -tol);
  $('arKeyU').classList.toggle('on', p.dEl !== null && p.dEl < -tol);
  $('arKeyD').classList.toggle('on', p.dEl !== null && p.dEl > tol);
  const ck = $('arCenter');
  ck.classList.toggle('ok', aligned);
  $('arCenterTxt').textContent = !p.fresh ? '等待数据'
    : (aligned ? '已对准' : (Math.abs(p.dAz) > Math.abs(p.dEl || 0)
        ? '差 ' + Math.abs(p.dAz).toFixed(1) + '°'
        : '差 ' + Math.abs(p.dEl).toFixed(1) + '°'));
  $('arCrosshair').classList.toggle('ok', aligned);

  /* 数值行 */
  $('arDeltaAz').textContent = p.dAz === null ? 'Δ方位 --'
    : 'Δ方位 ' + (p.dAz > 0 ? '左' : '右') + Math.abs(p.dAz).toFixed(1) + '°';
  $('arDeltaEl').textContent = p.dEl === null ? 'Δ仰角 --'
    : 'Δ仰角 ' + (p.dEl > 0 ? '降' : '升') + Math.abs(p.dEl).toFixed(1) + '°';
  $('arCur').textContent = p.fresh ? ('当前 ' + p.curAz.toFixed(1) + '° / ' + p.curEl.toFixed(1) + '°') : '当前 --';

  /* 提示语：对准后转遮挡观察 */
  if (aligned) {
    $('arHint').textContent = '已对准：屏幕中心圆即卫星方向 —— 观察画面中央有无树木/楼房遮挡，此方向即天线应对准的方向。';
  } else if (p.fresh && p.curEl < -55) {
    /* 镜头朝下太多 = 还在用平放/魔杖姿势，此时方位虽不退化但引导手感很怪，直接纠正 */
    $('arHint').textContent = '镜头几乎朝下：请把手机竖起来举在胸前（像拍照那样），用屏幕中心对准目标方向。';
  } else if (p.fresh) {
    $('arHint').textContent = '像拍照一样用镜头对准目标：按亮起的方向键转动手机，直到中心键变绿。';
  } else if (AR.fovReady) {
    $('arHint').textContent = '等待方向传感器数据…请远离金属物体，必要时按「8」字校准罗盘。';
  }

  /* 对准反馈（边沿触发，与罗盘页同款） */
  if (aligned && !AR.alignedOnce) {
    AR.alignedOnce = true;
    if (cfg.sound) Src.beep(1000, 160);
    if (cfg.vib) Src.buzz(120);
  } else if (!aligned) AR.alignedOnce = false;

  /* 叠加层：卫星标记 + 出视野边缘箭头（SVG 属性一律走 svgEl/setAttribute，
     不能用 Object.assign —— SVGLineElement 的 x1 等是只读属性，严格模式会抛 TypeError） */
  while (svg.firstChild) svg.removeChild(svg.firstChild);
  if (!p.fresh) return;
  const halfX = AR.fovX / 2, halfY = AR.fovY / 2;
  /* 目标相对中心的角偏移：dAz>0 = 目标在左，dEl>0 = 目标在下 */
  let x = W / 2 + (-p.dAz / halfX) * (W / 2);
  let y = H2 / 2 + (p.dEl / halfY) * (H2 / 2);
  const pad = 26;
  const inView = x >= pad && x <= W - pad && y >= pad && y <= H2 - pad;
  let ex = 0, ey = 0; /* 出视野时的边缘箭头方向 */
  if (!inView) {
    ex = x < pad ? -1 : (x > W - pad ? 1 : 0);
    ey = y < pad ? -1 : (y > H2 - pad ? 1 : 0);
    x = Math.max(pad, Math.min(W - pad, x));
    y = Math.max(pad, Math.min(H2 - pad, y));
  }
  const col = aligned ? '#39e08b' : '#ff5f56';
  if (!inView) {
    svgEl('line', { x1: x, y1: y, x2: x + ex * 30, y2: y + ey * 30,
      stroke: col, 'stroke-width': 3, 'stroke-linecap': 'round' }, svg);
    svgEl('circle', { cx: x, cy: y, r: 6, fill: col }, svg);
  } else {
    svgEl('circle', { cx: x, cy: y, r: 22, fill: 'rgba(255,95,86,.14)',
      stroke: col, 'stroke-width': 2.5 }, svg);
    svgEl('line', { x1: x - 26, y1: y, x2: x - 18, y2: y, stroke: col, 'stroke-width': 2 }, svg);
    svgEl('line', { x1: x + 18, y1: y, x2: x + 26, y2: y, stroke: col, 'stroke-width': 2 }, svg);
    svgEl('line', { x1: x, y1: y - 26, x2: x, y2: y - 18, stroke: col, 'stroke-width': 2 }, svg);
    svgEl('line', { x1: x, y1: y + 18, x2: x, y2: y + 26, stroke: col, 'stroke-width': 2 }, svg);
    const lbl = svgEl('text', { x: x, y: y - 32, 'text-anchor': 'middle',
      'font-size': 13, 'font-weight': 600, fill: col,
      style: 'paint-order:stroke;stroke:rgba(0,0,0,.55);stroke-width:3px' }, svg);
    lbl.textContent = '卫星方向';
  }
}

/* 原生回调 */
window.SatNative.onArReady = function (fovX, fovY) {
  AR.fovX = (isFinite(fovX) && fovX > 20 && fovX < 170) ? fovX : 62;
  AR.fovY = (isFinite(fovY) && fovY > 20 && fovY < 170) ? fovY : 45;
  AR.fovReady = true;
  if (AR.on) {
    $('arHint').textContent = '相机已就绪（视场 ' + AR.fovX.toFixed(0) + '°×' + AR.fovY.toFixed(0) +
      '°）：像拍照一样用镜头对准目标方向。';
  }
};
window.SatNative.onArError = function (code) {
  const map = {
    perm: '需要相机权限：请在弹窗中允许，或到「设置 → 应用权限」手动开启。',
    denied: '相机权限被拒绝：点「←」退出后，在系统设置里手动开启相机权限。',
    device: '相机启动失败：可能被其他应用占用，请退出后重试。',
    session: '相机会话创建失败：请退出 AR 重试。',
    nocamera: '未找到可用的后置摄像头。'
  };
  if (AR.on) $('arHint').textContent = map[code] || ('AR 启动失败：' + code);
  else Src.toast(map[code] || 'AR 启动失败');
};
window.SatNative.onArClosed = function () {
  /* 切后台等场景原生已自行关掉相机，这里只收 UI */
  if (AR.on) {
    AR.on = false;
    if (AR.raf !== null) { cancelAnimationFrame(AR.raf); AR.raf = null; }
    $('arView').classList.add('hidden');
    document.body.classList.remove('ar-on');
    Src.keepOn(false);
    Src.stopCompass();
    if (H.on && !document.hidden) Src.startCompass();
    AR.azSm = null; AR.elSm = null;
  }
};

/* ---------------- 设置页 ---------------- */
function bindSwitch(el, get, set) {
  el.classList.toggle('on', !!get());
  el.onclick = function () { set(!get()); el.classList.toggle('on', !!get()); if (get()) Src.buzz(15); };
}
function applySwitches() {
  bindSwitch($('setKeep'), function () { return cfg.keep; }, function (v) { cfg.keep = v; save(); if (cmp.on) Src.keepOn(v); });
  bindSwitch($('setSound'), function () { return cfg.sound; }, function (v) { cfg.sound = v; save(); pintodem('tglSound', v ? '提示音 开' : '提示音 关', v); });
  bindSwitch($('setVib'), function () { return cfg.vib; }, function (v) { cfg.vib = v; save(); pintodem('tglVib', v ? '震动 开' : '震动 关', v); });
  /*
   * 开关显示的是「当前是否真的在跑」，而不是单纯的配置值：
   * 结果页的「停止」按钮会真正停掉实时方向，若开关仍显示 ON 就与事实不符
   * （用户会以为按钮坏了）。它同时仍负责持久化「下次打开是否自动开启」。
   */
  bindSwitch($('setSensor'), function () { return H.on; }, function (v) {
    cfg.sensor = v; save();
    if (v) startHeading(); else stopHeading();
  });
}
/* App 版本：安卓端由原生桥提供（与 build.gradle 的 versionName 一致）；网页版没有桥 */
function appVersion() {
  if (!Native) return '网页版';
  try {
    const v = String(Native.version() || '').trim();
    if (v) return 'v' + v;
  } catch (e) { bridgeLog('version() 调用失败: ' + e); }
  return '未知';
}

/* ---------------- 检查更新（更新源：本仓库 GitHub Release） ---------------- */
function renderUpdate(r) {
  if (!$('updInfo')) return;
  upd.busy = false;
  const btn = $('btnUpdate');
  if (r.status === 'update') {
    upd.page = r.page || '';
    $('updInfo').textContent = '发现新版本 v' + r.latest + '（当前 v' + r.current + '）';
    if (btn) btn.textContent = upd.page ? '打开下载页' : '检查更新';
  } else if (r.status === 'latest') {
    upd.page = '';
    $('updInfo').textContent = '已是最新版本（v' + r.current + '）';
    if (btn) btn.textContent = '再次检查';
  } else {
    upd.page = '';
    $('updInfo').textContent = '检查失败：' + (r.message || '未知错误');
    if (btn) btn.textContent = '重试';
  }
}
window.SatNative.onUpdateResult = function (json) {
  let r = null;
  try { r = JSON.parse(String(json)); } catch (e) {}
  renderUpdate(r || { status: 'error', message: '返回数据无法解析' });
};

function updateSettingInfo() {
  if ($('setVer')) $('setVer').textContent = appVersion();
  if (loc.lat === null) { $('setDeclVal').textContent = '--'; $('setDeclInfo').textContent = '未获取位置'; return; }
  const dcl = cfg.declMode === 'manual' ? (parseFloat(cfg.manualDecl) || 0) : magDecl(loc.lat, loc.lon, (loc.alt || 0) / 1000, new Date());
  $('setDeclVal').textContent = (dcl >= 0 ? '+' : '') + dcl.toFixed(2) + '°';
  $('setDeclInfo').textContent = cfg.declMode === 'manual' ? '手动指定（' + (dcl >= 0 ? '东偏' : '西偏') + '）' : 'WMM2025 按当前日期现算（' + (dcl >= 0 ? '东偏' : '西偏') + '）';
}

/* ---------------- 事件绑定 ---------------- */
function bindUI() {
  /* 对星页摘要 = 修改入口；比单独放一个「修改」按钮更不易误触，整张卡都可点 */
  const goSetup = function () { showTab('setup'); };
  $('aimSummary').addEventListener('click', goSetup);
  $('aimSummary').addEventListener('keydown', function (e) {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); goSetup(); }
  });
  $('btnGps').onclick = function () { Src.startGps(); gpsChip('定位中…', 'idle'); setTabHint(); };
  $('btnHdg').onclick = function () { startHeading(); };
  $('btnHdgStop').onclick = function () { stopHeading(); };
  $('btnLocSet').onclick = function () { Src.openLocationSettings(); };
  $('btnPermSet').onclick = function () { Src.openAppSettings(); };
  /* 点击瞬间先给反馈，不等原生回调（体感"按钮真的有反应"） */
  $('btnGpsStop').onclick = function () { gpsChip('正在停止…', 'idle'); Src.stopGps(); };
  $('btnManual').onclick = function () {
    const la = parseFloat($('mLat').value), lo = parseFloat($('mLon').value);
    if (!isFinite(la) || !isFinite(lo) || Math.abs(la) > 90 || Math.abs(lo) > 180) { alert('请填写正确的纬度(-90~90)、经度(-180~180)'); return; }
    loc = { lat: la, lon: lo, alt: 0, acc: null, provider: '', ts: Date.now(), src: 'manual', label: '手动坐标' };
    setLocUI(); saveLoc(); renderAll();
    showTab('aim'); /* 手动输入是一次性确认动作，直接回结果页看算出的角度 */
  };
  $('rProv').onchange = function () { cfg.region.c = ''; cfg.region.d = ''; cfg.region.p = this.value; save(); fillCity(); };
  $('rCity').onchange = function () { cfg.region.d = ''; cfg.region.c = this.value; save(); fillDist(); };
  $('rDist').onchange = function () { cfg.region.d = this.value; save(); pickRegionNode(REGIONS.get(this.value)); useRegion(); };
  /* 只有显式点「确认」才回对星页：三级联动的 onchange 也调 useRegion()，
     若在那里跳页，用户刚选完区县就被弹走，没法回头改选。 */
  $('btnUseRegion').onclick = function () {
    useRegion();
    showTab('aim');
    Src.toast('已使用「' + ($('btnUseRegion').dataset.nm || '行政区') + '」位置');
  };
  $('rSearch').addEventListener('input', function (e) {
    const kw = e.target.value.trim(), box = $('rSearchList');
    if (!kw) { box.classList.add('hidden'); return; }
    const r = REGIONS.search(kw);
    box.innerHTML = '';
    if (!r.length) { box.classList.remove('hidden'); box.innerHTML = '<div style="padding:10px;color:#889;text-align:center;font-size:13px">无匹配</div>'; return; }
    const frag = document.createDocumentFragment();
    r.forEach(function (x) {
      const d = document.createElement('div');
      d.className = 'sat-item';
      d.innerHTML = '<div class="orb">' + fmtLon(x.lon).slice(0, 6) + '</div><div class="nm"><b>' + esc(x.name) + '</b><s>' + esc(regionPath(x)) + ' ' + fmtLat(x.lat) + ' / ' + fmtLon(x.lon) + '</s></div>';
      d.onclick = function () {
        const tgt = x;
        loc = { lat: tgt.lat, lon: tgt.lon, alt: 0, acc: null, provider: '', ts: Date.now(), src: 'region', label: tgt.name };
        applyRegionByCode(tgt.code);
        setLocUI(); saveLoc(); renderAll();
        $('rSearch').value = ''; box.classList.add('hidden');
      };
      frag.appendChild(d);
    });
    box.appendChild(frag); box.classList.remove('hidden');
  });
  $('cmpBack').onclick = closeCompass;
  $('btnAr').onclick = openAr;
  $('arBack').onclick = closeAr;
  $('arUnit').onclick = function () {
    cfg.azMode = cfg.azMode === 'mag' ? 'true' : 'mag'; save();
    this.textContent = cfg.azMode === 'mag' ? '磁北' : '真北';
    $('setAzMode').value = cfg.azMode;
    renderResult();
    const t = arTarget();
    if (t) $('arSub').textContent = '目标：方位 ' + t.az.toFixed(1) + '°　仰角 ' + t.elev.toFixed(1) + '°';
  };
  window.addEventListener('resize', function () { if (AR.on) fitArSvg(); });
  $('cmpUnit').onclick = function () {
    cfg.azMode = cfg.azMode === 'mag' ? 'true' : 'mag'; save();
    this.textContent = cfg.azMode === 'mag' ? '磁北' : '真北';
    $('setAzMode').value = cfg.azMode;
    renderResult();
    const v = look(loc.lat, loc.lon, ALL[satIdx][0]), dcl = currentDecl();
    cmp.targetAz = cfg.azMode === 'mag' ? toMagAz(v.az, dcl) : v.az;
  };
  $('btnLock').onclick = function () {
    cmp.freeze = !cmp.freeze;
    cmp.frozen = cmp.freeze ? cmp.smoothed : null;
    this.textContent = cmp.freeze ? '解除锁定' : '锁定读数';
    Src.buzz(15);
  };
  $('tglSound').onclick = function () { cfg.sound = !cfg.sound; save(); pintodem('tglSound', cfg.sound ? '提示音 开' : '提示音 关', cfg.sound); };
  $('tglVib').onclick = function () { cfg.vib = !cfg.vib; save(); pintodem('tglVib', cfg.vib ? '震动 开' : '震动 关', cfg.vib); };

  $('btnSet').onclick = function () { $('settings').classList.remove('hidden'); updateSettingInfo(); };
  $('setBack').onclick = function () { $('settings').classList.add('hidden'); };
  $('btnUpdate').onclick = function () {
    if (upd.page) { Src.openUpdatePage(upd.page); return; }
    if (upd.busy) { $('updInfo').textContent = '正在检查，请稍候…'; return; }
    upd.busy = true;
    $('updInfo').textContent = '正在连接 GitHub Release…';
    this.textContent = '检查中…';
    Src.checkUpdate();
  };
  $('setAzMode').onchange = function () { cfg.azMode = this.value; save(); renderResult(); };
  $('setDeclMode').onchange = function () {
    cfg.declMode = this.value; save();
    $('rowManualDecl').classList.toggle('hidden', this.value !== 'manual');
    renderResult(); updateSettingInfo();
  };
  $('setDecl').oninput = function () { cfg.manualDecl = parseFloat(this.value) || 0; save(); renderResult(); updateSettingInfo(); };
  $('setTol').onchange = function () { cfg.tol = parseFloat(this.value); save(); };
  $('setSmooth').onchange = function () { cfg.smooth = parseFloat(this.value); save(); };
  $('btnReset').onclick = function () {
    const fav = cfg.fav.slice();
    const keepSat = satIdx >= 0 ? satKey(ALL[satIdx]) : null;
    /* 自定义卫星/改名覆盖是用户数据，不随「恢复默认设置」清除 */
    const keepCustom = cfg.customSats, keepOvr = cfg.satOverrides;
    cfg = JSON.parse(JSON.stringify(DEFAULT_CFG));
    cfg.fav = fav; cfg.customSats = keepCustom; cfg.satOverrides = keepOvr;
    /*
     * 「恢复默认设置」不能把当前选中的卫星一起清掉：否则重置后重启，
     * 下拉又变回「请选择卫星」，看上去就像刚修好的「记忆功能又坏了」。
     */
    cfg.lastSat = keepSat;
    rebuildSats();
    save();
    applyCfgUI(); applySwitches(); renderAll();
    showTab(cfg.lastTab);
    /* 开关状态要真正落到传感器上：原来只改了 cfg.sensor，实时方向的实际开关没跟着变 */
    if (cfg.sensor && !H.on) startHeading();
    else if (!cfg.sensor && H.on) stopHeading();
    Src.toast('已恢复默认设置');
  };
}
function setTabHint() { $('gMeta').textContent = '正在获取卫星定位，请在室外开阔处等待…'; }
function applyCfgUI() {
  $('setAzMode').value = cfg.azMode;
  $('setDeclMode').value = cfg.declMode;
  $('rowManualDecl').classList.toggle('hidden', cfg.declMode !== 'manual');
  $('setDecl').value = cfg.manualDecl;
  $('setTol').value = String(cfg.tol);
  $('setSmooth').value = String(cfg.smooth);
}

/* ---------------- 启动 ---------------- */
function boot() {
  loadLoc();
  initDial();
  bindUI();
  applyCfgUI();
  applySwitches();
  fillProv();
  /* 组装有效卫星表（内置 + 自定义），再恢复上次选中的卫星 */
  rebuildSats();
  if (cfg.lastSat) {
    for (let i = 0; i < ALL.length; i++) { if (satKey(ALL[i]) === cfg.lastSat) { satIdx = i; break; } }
  }
  setLocUI();
  if (Src.isNative) {
    $('nativeOnly').hidden = false;
    $('btnAr').hidden = false; /* AR 依赖原生相机，网页版隐藏 */
  }
  renderAll();
  /* 恢复页签：旧版 gps/region 由 normTab 迁移到 aim/setup */
  const bootTab = normTab(cfg.lastTab);
  showTab(bootTab);
  /* 默认落在对星页并主动定位；用户上次若在「位置与卫星」页，尊重页签选择 */
  if (bootTab === 'aim') Src.startGps();
  /* 现场诊断：把启动态写进 logcat（adb logcat -s SatFinder-JS 可见） */
  bridgeLog('boot native=' + Src.isNative + ' lastTab=' + cfg.lastTab + ' locSrc=' + loc.src +
            ' sensor=' + cfg.sensor + ' lastSat=' + cfg.lastSat + '->satIdx=' + satIdx +
            ' diag=' + Src.diag());
  setTimeout(function () {
    bridgeLog('boot+1.5s lat=' + loc.lat + ' lon=' + loc.lon + ' src=' + loc.src +
              ' chip=' + ($('gpsChip') ? $('gpsChip').textContent : '') + ' diag=' + Src.diag());
  }, 1500);
  /* 实时方向：进入即开启（可在设置里关掉） */
  if (cfg.sensor) startHeading();
  document.addEventListener('visibilitychange', function () {
    if (!cfg.sensor) return;
    if (document.hidden) { if (H.on && !cmp.on) Src.stopCompass(); }
    else if (H.on && !cmp.on) Src.startCompass();
  });
  /* iOS 需要手势请求方向传感器权限 */
  const req = function () {
    const D = window.DeviceOrientationEvent;
    if (D && typeof D.requestPermission === 'function') D.requestPermission().catch(function () {});
    window.removeEventListener('touchend', req);
  };
  window.addEventListener('touchend', req);
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();

/* 供原生调用：处理物理返回键（先关全屏页） */
window.SatApp = {
  onBack: function () {
    if (!$('arView').classList.contains('hidden')) { closeAr(); return true; }
  if (!$('compass').classList.contains('hidden')) { closeCompass(); return true; }
    if (!$('satEdit').classList.contains('hidden')) { closeSatEdit(); return true; }
    if (!$('settings').classList.contains('hidden')) { $('settings').classList.add('hidden'); return true; }
    return false;
  },
  /* 供自动化测试读取内部状态 */
  debug: function () {
    return {
      liveOn: H.on, liveAz: H.az, liveElev: H.elev,
      lastResult: lastResult, azMode: cfg.azMode,
      lat: loc.lat, lon: loc.lon, satIdx: satIdx, pol: curPol(),
      arOn: AR.on, arFovReady: AR.fovReady, arFovX: AR.fovX, arFovY: AR.fovY
    };
  }
};

})();
