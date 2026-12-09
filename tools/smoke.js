/* 冒烟测试：用 jsdom 加载 assets/index.html，走一遍真实交互路径。
 * 运行：NODE_PATH=<node workspace>/node_modules node tools/smoke.js
 */
const fs = require('fs');
const path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');

const BASE = path.dirname(__dirname);
const HTML = path.join(BASE, 'app', 'src', 'main', 'assets', 'index.html');

const errors = [];
const vc = new VirtualConsole();
vc.on('jsdomError', (e) => errors.push('jsdomError: ' + (e.detail ? e.detail.stack : e.message)));
vc.on('error', (...a) => errors.push('console.error: ' + a.join(' ')));

const html = fs.readFileSync(HTML, 'utf8');

let gpsCb = null, gpsErr = null;
const dom = new JSDOM(html, {
  runScripts: 'dangerously',
  pretendToBeVisual: true,
  url: 'http://localhost/index.html',
  virtualConsole: vc,
  beforeParse(win) {
    win.navigator.geolocation = {
      watchPosition: (ok, err) => { gpsCb = ok; gpsErr = err; ok({ coords: { latitude: 39.9042, longitude: 116.4074, altitude: 50, accuracy: 8 } }); return 1; },
      clearWatch: () => {}
    };
    /* 注意：jsdom 的 window.localStorage 是只读访问器，赋值会被静默忽略，
       所以不要注入 mock，直接用 jsdom 原生的（url 用 http:// 时可用，file:// 不可用）。 */
    win.navigator.vibrate = () => true;
    /* jsdom 未实现 scrollTo（会往 virtualConsole 抛 not implemented），stub 掉 */
    win.scrollTo = () => {};
    win.alert = (m) => errors.push('alert: ' + m);
    win.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 16);
    win.cancelAnimationFrame = (id) => clearTimeout(id);
  }
});
const win = dom.window;
const doc = win.document;
const $ = (id) => doc.getElementById(id);

function assert(cond, msg, extra) {
  if (cond) console.log('  OK   ' + msg + (extra ? '  -> ' + extra : ''));
  else { console.log('  FAIL ' + msg + (extra ? '  -> ' + extra : '')); process.exitCode = 1; }
}

function flush(ms) { return new Promise((r) => setTimeout(r, ms)); }

/* 造一个"新会话"：全新 JSDOM，但共用同一份 localStorage（模拟重新打开 App） */
function createExtraDom(sharedStore) {
  const vc2 = new VirtualConsole();
  vc2.on('jsdomError', (e) => errors.push('jsdomError(page2): ' + (e.detail ? e.detail.stack : e.message)));
  vc2.on('error', (...a) => errors.push('console.error(page2): ' + a.join(' ')));
  return new JSDOM(html, {
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    url: 'http://localhost/index.html',
    virtualConsole: vc2,
    beforeParse(w) {
      /* 把上一个会话的存储灌进新会话：jsdom 每个实例的 localStorage 互相独立 */
      try { for (const k in sharedStore) w.localStorage.setItem(k, sharedStore[k]); } catch (e) {}
      w.navigator.geolocation = { watchPosition: () => 1, clearWatch: () => {} };
      w.navigator.vibrate = () => true;
      w.scrollTo = () => {};
      w.alert = () => {};
      w.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 16);
      w.cancelAnimationFrame = (id) => clearTimeout(id);
    }
  });
}

/* 取某个 window 的全部 localStorage 内容 */
function lsAll(w) {
  const o = {};
  try {
    const ls = w.localStorage;
    for (let i = 0; i < ls.length; i++) { const k = ls.key(i); o[k] = ls.getItem(k); }
  } catch (e) {}
  return o;
}

(async function run() {
  await flush(120);
  console.log('== 启动 ==');
  assert($('satSel').options.length > 0, '卫星下拉渲染', $('satSel').options.length + ' 项');
  assert($('rProv').options.length === 32, '省级下拉(31省+占位)', $('rProv').options.length + ' 项');

  console.log('== 页面结构 v1.5（对星 / 位置与卫星 / AR 实景）==');
  assert(!$('pane-aim').classList.contains('hidden'), '默认落在对星页');
  assert($('pane-setup').classList.contains('hidden'), '位置与卫星页默认隐藏');
  assert($('pane-ar').classList.contains('hidden'), 'AR 实景页默认隐藏');
  assert(doc.querySelector('.tab[data-tab="aim"]').classList.contains('on'), '对星页签高亮');
  assert(!!doc.querySelector('.tab[data-tab="ar"]'), '存在 AR 实景页签');
  assert($('btnAr') !== null && $('btnAr').closest('#pane-ar') !== null,
    'AR 启动按钮位于独立 AR 页');
  const setupOrder = Array.from($('pane-setup').children).filter((e) => e.id).map((e) => e.id).join(',');
  assert(setupOrder === 'gpsCard,satCard,regionCard', '合并页顺序：GPS → 卫星 → 行政区', setupOrder);
  assert((JSON.parse(win.localStorage.getItem('satfinder.v1') || '{}') || {}).lastTab === 'aim',
    'lastTab 归一化为 aim');
  assert($('aimLoc').textContent.indexOf('手机 GPS') >= 0, '摘要显示位置来源', $('aimLoc').textContent);
  $('aimSummary').dispatchEvent(new win.Event('click'));
  await flush(20);
  assert(!$('pane-setup').classList.contains('hidden') && $('pane-aim').classList.contains('hidden'),
    '点摘要进入位置与卫星页');
  assert((JSON.parse(win.localStorage.getItem('satfinder.v1') || '{}') || {}).lastTab === 'setup',
    '页签选择写入持久化');
  doc.querySelector('.tab[data-tab="aim"]').dispatchEvent(new win.Event('click'));
  await flush(20);
  assert(!$('pane-aim').classList.contains('hidden'), '点页签切回对星页');
  doc.querySelector('.tab[data-tab="ar"]').dispatchEvent(new win.Event('click'));
  await flush(20);
  assert(!$('pane-ar').classList.contains('hidden') && $('pane-aim').classList.contains('hidden'),
    '点页签进入 AR 实景页');
  assert((JSON.parse(win.localStorage.getItem('satfinder.v1') || '{}') || {}).lastTab === 'ar',
    'AR 页签写入持久化');
  doc.querySelector('.tab[data-tab="aim"]').dispatchEvent(new win.Event('click'));
  await flush(20);

  console.log('== GPS 定位（mock）==');
  assert($('gLat').textContent !== '--', 'GPS 文案写入', $('gLat').textContent + ' / ' + $('gLon').textContent);
  assert($('gpsChip').className.indexOf('live') >= 0 || $('gpsChip').textContent.indexOf('已定位') >= 0,
    '状态徽章', $('gpsChip').textContent);

  console.log('== 选择中星9C 92.2°E ==');
  const sel = $('satSel');
  const opt = Array.from(sel.options).find((o) => o.textContent.indexOf('92.2') >= 0);
  assert(!!opt, '下拉中找到目标卫星', opt && opt.textContent);
  const idx = parseInt(opt.value, 10);
  sel.value = opt.value;
  sel.dispatchEvent(new win.Event('change'));
  await flush(30);
  assert(sel.value === String(idx), '下拉选中态保持', sel.value);
  const s = win.SATLIB.SATS[idx];
  assert($('aimSat').textContent === s[1], '对星页摘要显示当前卫星', $('aimSat').textContent);
  assert($('aimSatMeta').textContent.indexOf('92.2') >= 0, '摘要显示轨位/波段', $('aimSatMeta').textContent);
  console.log('       卫星=' + s[1] + ' @' + s[0]);
  assert(Math.abs(parseFloat($('aEl').textContent) - 37.51) < 0.05, '仰角', $('aEl').textContent);
  assert(Math.abs(parseFloat($('aAzM').textContent) - (215.02 + 7.56)) < 0.3, '方位角(磁北)', $('aAzM').textContent);
  assert(Math.abs(parseFloat($('aSk').textContent) + 26.12) < 0.05, '极化角', $('aSk').textContent);
  assert($('aAzT').textContent.indexOf('215.0') >= 0, '真北副显示', $('aAzT').textContent);
  console.log('       resMeta=', $('resMeta').textContent.slice(0, 80));
  assert($('resMeta').textContent.indexOf('磁偏角') >= 0, '结果元信息含磁偏角');

  console.log('== 记住上次卫星（持久化）==');
  const saved = JSON.parse(win.localStorage.getItem('satfinder.v1') || 'null');
  assert(saved && saved.lastSat === (s[0] + '|' + s[1]), 'lastSat 已写入', saved && saved.lastSat);

  $('btnStar').dispatchEvent(new win.Event('click'));
  await flush(20);
  assert($('btnStar').className.indexOf('on') >= 0, '收藏按钮生效');
  assert(sel.options[0].textContent.indexOf('\u2605') >= 0 || Array.from(sel.options).some(o => o.textContent.indexOf('\u2605') >= 0), '收藏项带星标');
  $('btnStar').dispatchEvent(new win.Event('click'));
  await flush(20);

  console.log('== 接收极化选择（垂直 / 水平）==');
  const polBtn = (p) => doc.querySelector('.chips.pol button[data-p="' + p + '"]');
  assert(!!polBtn('v') && !!polBtn('h'), '极化按钮存在（垂直 / 水平）',
    [polBtn('v') && polBtn('v').textContent, polBtn('h') && polBtn('h').textContent].join(' / '));
  assert(polBtn('v').className.indexOf('on') >= 0, '默认选中「垂直」');
  const skV = parseFloat($('aSk').textContent);
  assert(Math.abs(skV + 26.12) < 0.05, '垂直极化角＝LNB 旋转量', $('aSk').textContent);
  polBtn('h').dispatchEvent(new win.Event('click'));
  await flush(30);
  const skH = parseFloat($('aSk').textContent);
  assert(Math.abs(skH - 63.88) < 0.15, '水平极化角＝垂直 −90°（归一到 ±90°）', $('aSk').textContent);
  assert(Math.abs(Math.abs(skV - skH) - 90) < 0.15, 'V/H 两个极化角相差 90°', skV + ' / ' + skH);
  assert(Math.abs(skV) <= 90 && Math.abs(skH) <= 90, '极化角落在 ±90° 内', skV + ' / ' + skH);
  assert(polBtn('h').className.indexOf('on') >= 0, '选中态切到「水平」');
  assert($('skSub').textContent.indexOf('水平') >= 0, '极化角说明随极化更新', $('skSub').textContent);
  assert($('resMeta').textContent.indexOf('水平极化') >= 0, '结果元信息标注当前极化');
  const cfgPol = JSON.parse(win.localStorage.getItem('satfinder.v1') || 'null');
  assert(cfgPol && cfgPol.pol === 'h', '极化选择已持久化', cfgPol && cfgPol.pol);
  polBtn('v').dispatchEvent(new win.Event('click'));
  await flush(30);
  assert(Math.abs(parseFloat($('aSk').textContent) + 26.12) < 0.05, '切回垂直恢复原值', $('aSk').textContent);

  /* polAngle() 单元：V 原值透传；H ＝ −90° 后归一到 ±90；越界输入退化 */
  const pa = win.SATLIB.polAngle;
  assert(typeof pa === 'function', 'SATLIB.polAngle 已导出');
  const allSats = win.SATLIB.SATS;
  assert(allSats.length === 190, '内置卫星表合并后共 190 颗', String(allSats.length));
  const eu = allSats.find((x) => x[2] === 'EUTELSAT 36B');
  assert(!!eu && eu[0] === 50.5 && eu[6] === '36101' && eu[8] === '商用/民用通信',
    '新增卫星带 NORAD/类型元数据', eu ? eu.slice(0, 9).join('|') : 'missing');
  assert(Math.abs(pa(-26.1159, 'v') + 26.1159) < 1e-9, 'V 极化角 = LNB 旋转量', String(pa(-26.1159, 'v')));
  assert(Math.abs(pa(-26.1159, 'h') - 63.8841) < 1e-3, 'H = −26.12−90 归一到 +63.88', String(pa(-26.1159, 'h')));
  assert(Math.abs(pa(26.03, 'h') + 63.97) < 1e-2, 'H = +26.03−90 归一到 −63.97', String(pa(26.03, 'h')));
  assert(Math.abs(Math.abs(pa(0, 'h')) - 90) < 1e-9, 'H(0) = ±90（与 V 正交）', String(pa(0, 'h')));
  assert(Number.isNaN(pa(NaN, 'v')), '非有限输入返回 NaN');
  let inRange = true, gapOk = true;
  for (let k = -89.9; k <= 89.9; k += 3.7) {
    const av = pa(k, 'v'), ah = pa(k, 'h');
    if (Math.abs(av) > 90 + 1e-9 || Math.abs(ah) > 90 + 1e-9) inRange = false;
    if (Math.abs(Math.abs(av - ah) - 90) > 1e-9) gapOk = false;
  }
  assert(inRange, '扫掠 -89.9…89.9：极化角恒在 ±90° 内');
  assert(gapOk, '扫掠：同一轨位的 V/H 极化角恒相差 90°');

  console.log('== 行政区联动 ==');
  $('rProv').value = '11';
  $('rProv').dispatchEvent(new win.Event('change'));
  await flush(20);
  assert($('rCity').options.length >= 2, '北京下辖市', $('rCity').options.length + ' 项');
  $('rCity').value = '1101';
  $('rCity').dispatchEvent(new win.Event('change'));
  await flush(20);
  assert($('rDist').options.length > 10, '北京市下辖区县', $('rDist').options.length + ' 项');
  $('rDist').value = '110108';
  $('rDist').dispatchEvent(new win.Event('change'));
  await flush(20);
  assert($('rCoord').textContent.indexOf('海淀') >= 0, '区县坐标显示', $('rCoord').textContent);
  assert($('gLat').textContent.indexOf('39.9') >= 0, '位置切换到海淀区', $('gLat').textContent + ' ' + $('gLon').textContent);

  console.log('== 行政区确认按钮 ==');
  doc.querySelector('.tab[data-tab="setup"]').dispatchEvent(new win.Event('click'));
  $('rDist').dispatchEvent(new win.Event('change'));
  await flush(20);
  assert(!$('pane-setup').classList.contains('hidden'),
    '三级联动后仍停留设置页（不打断改选区县）');
  $('btnUseRegion').dispatchEvent(new win.Event('click'));
  await flush(20);
  assert(!$('pane-aim').classList.contains('hidden') && $('pane-setup').classList.contains('hidden'),
    '点「确认位置并回到对星」后切回对星页');
  assert($('aimLoc').textContent.indexOf('海淀') >= 0, '对星页摘要同步为行政区位置', $('aimLoc').textContent);

  console.log('== 行政区搜索 ==');
  const rs = $('rSearch');
  rs.value = '浦东';
  rs.dispatchEvent(new win.Event('input'));
  await flush(20);
  const hits = $('rSearchList').querySelectorAll('.sat-item');
  assert(hits.length > 0, '搜索结果', hits.length + ' 条: ' + (hits[0] ? hits[0].textContent : ''));
  hits[0].dispatchEvent(new win.Event('click', { bubbles: true }));
  await flush(20);
  assert($('gLon').textContent.indexOf('121') >= 0, '点击后切换到上海浦东', $('gLon').textContent);
  assert($('rProv').value === '31', '省下拉回填', $('rProv').value + ' / ' + $('rProv').selectedOptions[0].textContent);
  assert($('rCity').value === '3101', '市下拉回填', $('rCity').value + ' / ' + ($('rCity').selectedOptions[0] || {}).textContent);
  assert($('rDist').value === '310115', '区县下拉回填', $('rDist').value + ' / ' + ($('rDist').selectedOptions[0] || {}).textContent);
  assert($('rCoord').textContent.indexOf('浦东') >= 0, '坐标行显示命中项', $('rCoord').textContent);

  console.log('== 结果页图例与双指针 ==');
  /* 默认 cfg.sensor=true，boot() 会自动开启实时方向；此时还没有传感器数据，
   * 方位图只有蓝针，图例必须如实说明"等待数据"，而不是假装红针存在。 */
  assert(win.SatApp.debug().liveOn === true, '启动即自动开启实时方向(cfg.sensor 默认)');
  assert($('azLeg').textContent.indexOf('等待方向传感器数据') >= 0,
    '无传感器数据时图例如实提示（对应"只有一个指针"）', $('azLeg').textContent);
  assert($('vAz').querySelectorAll('[stroke="#1a6fd4"]').length >= 1, '蓝针=目标方位存在');
  assert($('vAz').querySelectorAll('[stroke="#e34d4d"]').length === 0, '无数据时不画红针');
  $('btnHdg').dispatchEvent(new win.Event('click'));
  win.SatNative.onCompass(120, 25, 3);
  await flush(80);
  assert($('azLeg').textContent.indexOf('红针 = 手机当前朝向') >= 0, '开启后图例说明红针含义', $('azLeg').textContent);
  assert($('elLeg').textContent.indexOf('红色虚线') >= 0, '仰角图例说明红色虚线', $('elLeg').textContent);
  assert($('vAz').querySelectorAll('[stroke="#1a6fd4"]').length >= 1, '开启后蓝针仍在（目标方位）',
    $('vAz').querySelectorAll('[stroke="#1a6fd4"]').length + ' 个');
  assert($('vAz').querySelectorAll('[stroke="#e34d4d"]').length >= 1, '开启后出现红针（手机当前朝向）',
    $('vAz').querySelectorAll('[stroke="#e34d4d"]').length + ' 个');
  assert($('vEl').querySelectorAll('[stroke="#e34d4d"]').length >= 1, '仰角图出现红色虚线', $('liveEl').textContent);
  assert($('liveAz').textContent.indexOf('°') > 0, '实时方位读数', $('liveAz').textContent);
  assert($('liveEl').textContent.indexOf('°') > 0, '实时仰角读数', $('liveEl').textContent);
  $('btnHdgStop').dispatchEvent(new win.Event('click'));
  await flush(40);
  assert($('azLeg').textContent.indexOf('开启实时方向') >= 0, '停止后图例恢复提示', $('azLeg').textContent);
  assert($('vAz').querySelectorAll('[stroke="#e34d4d"]').length === 0, '停止后红针被移除');

  console.log('== 罗盘对星入口已移除 ==');
  assert($('btnAim') === null, '页面不再提供「开始对星 · 罗盘」按钮');
  assert(win.SatApp.onBack() === false, '无全屏页时返回 false（退出）');

  console.log('== 定位按钮状态同步 ==');
  /* 回归 1：「停止」按钮曾点了完全没反应（自动收工后静默返回）
     回归 2：曾把非定位阶段的「停止」置灰，用户直接以为按钮坏了
     => 正确做法：两个按钮始终可点，点击时立刻有反馈 */
  win.SatNative.onGpsStatus('正在搜索卫星…', 'searching', '自检:ok');
  assert($('btnGpsStop').disabled === false, '搜索中：停止按钮可点');
  assert($('btnGps').disabled === false, '搜索中：开始按钮可点');
  win.SatNative.onGpsStatus('已定位 · network ±30m', 'ok', '自检:ok');
  assert($('btnGpsStop').disabled === false, '定位完成后：停止按钮依然可点（不允许置灰）');
  assert(!$('btnGpsStop').style.opacity || $('btnGpsStop').style.opacity === '1', '停止按钮无置灰样式');
  assert($('gpsChip').textContent.indexOf('已定位') >= 0, 'chip 显示定位结果', $('gpsChip').textContent);
  /* 点击瞬间要有反馈 */
  $('btnGpsStop').dispatchEvent(new win.Event('click'));
  await flush(20);
  assert($('gpsChip').textContent.indexOf('停止') >= 0, '点停止后 chip 立刻有变化', $('gpsChip').textContent);

  console.log('== 设置 ==');
  $('btnSet').dispatchEvent(new win.Event('click'));
  await flush(20);
  assert(!$('settings').className.includes('hidden'), '设置页打开');
  assert($('setDeclVal').textContent.indexOf('°') > 0, '磁偏角显示', $('setDeclVal').textContent);
  assert(($('setSatCnt').textContent || '').indexOf('颗') >= 0,
    '「数据结构」行已填充（原来没有任何代码写过它，永远是 --）', $('setSatCnt').textContent);
  /* jsdom 里没有原生桥，应退化为「网页版」；安卓端为 v<versionName> */
  assert(($('setVer').textContent || '').trim().length > 0 && ($('setVer').textContent || '') !== '--',
    '「App 版本」行已填充（不在原生壳里时应显示「网页版」）', $('setVer').textContent);
  /* 检查更新：模拟原生回调，校验新版本/最新/失败三种状态 */
  win.SatNative.onUpdateResult(JSON.stringify({
    status: 'update', latest: '1.5', current: '1.4',
    page: 'https://github.com/hahaher123/SatFinder/releases/tag/v1.5'
  }));
  await flush(20);
  assert($('updInfo').textContent.indexOf('发现新版本 v1.5') >= 0, '检查更新：显示新版本', $('updInfo').textContent);
  assert($('btnUpdate').textContent === '打开下载页', '检查更新：按钮改为打开下载页');
  win.SatNative.onUpdateResult(JSON.stringify({ status: 'latest', latest: '1.4', current: '1.4' }));
  await flush(20);
  assert($('updInfo').textContent.indexOf('已是最新版本') >= 0, '检查更新：已是最新', $('updInfo').textContent);
  win.SatNative.onUpdateResult(JSON.stringify({ status: 'error', message: 'HTTP 500' }));
  await flush(20);
  assert($('updInfo').textContent.indexOf('HTTP 500') >= 0, '检查更新：错误可见', $('updInfo').textContent);
  $('setDeclMode').value = 'manual';
  $('setDeclMode').dispatchEvent(new win.Event('change'));
  await flush(20);
  assert(!$('rowManualDecl').className.includes('hidden'), '手动磁偏角行显示');
  $('setDecl').value = '-10';
  $('setDecl').dispatchEvent(new win.Event('input'));
  await flush(20);
  assert($('resMeta').textContent.indexOf('-10.00') >= 0, '手动磁偏角生效', $('resMeta').textContent.match(/磁偏角[^（]*/)[0]);
  win.SatApp.onBack();

  console.log('== 实时方向按钮始终有反馈 ==');
  /* 与「定位停止按钮点了没反应」同一类问题：状态已经是目标状态时直接 return，
     用户点了按钮看不到任何变化，会判定按钮坏了。这里要求两种"无操作"也给出说明。 */
  assert(win.SatApp.debug().liveOn === false, '前置：实时方向当前是关闭的');
  $('btnHdgStop').dispatchEvent(new win.Event('click'));
  await flush(30);
  assert($('liveHint').textContent.indexOf('未开启实时方向') >= 0,
    '已停止时再点「停止」：给出说明而不是静默', $('liveHint').textContent);
  $('btnHdg').dispatchEvent(new win.Event('click'));
  await flush(30);
  assert(win.SatApp.debug().liveOn === true, '点「开启实时方向」生效');
  $('btnHdg').dispatchEvent(new win.Event('click'));
  await flush(30);
  assert($('liveHint').textContent.indexOf('已在运行') >= 0,
    '已开启时再点「开启」：给出说明', $('liveHint').textContent);
  $('btnHdgStop').dispatchEvent(new win.Event('click'));
  await flush(30);
  assert(win.SatApp.debug().liveOn === false, '再点「停止」可真正关闭');
  assert($('setSensor').className.indexOf('on') < 0,
    '停止后设置页开关同步为「关」（原来仍显示 ON，与事实不符）', $('setSensor').className);
  $('btnHdg').dispatchEvent(new win.Event('click'));
  await flush(30);
  assert($('setSensor').className.indexOf('on') >= 0, '开启后设置页开关同步为「开」', $('setSensor').className);

  console.log('== 恢复默认设置 ==');
  const satBefore = win.SatApp.debug().satIdx;
  const keyBefore = (JSON.parse(win.localStorage.getItem('satfinder.v1') || '{}') || {}).lastSat;
  $('btnReset').dispatchEvent(new win.Event('click'));
  await flush(60);
  const keyAfter = (JSON.parse(win.localStorage.getItem('satfinder.v1') || '{}') || {}).lastSat;
  assert(satBefore >= 0, '前置：重置前已选中一颗卫星', 'satIdx=' + satBefore);
  assert(win.SatApp.debug().satIdx === satBefore, '重置后当前选中的卫星不变');
  assert(!!keyAfter && keyAfter === keyBefore,
    '重置不会清掉卫星记忆（否则重启后又变「请选择卫星」，像记忆功能坏了）', String(keyAfter));
  assert(win.SatApp.debug().liveOn === true && $('setSensor').className.indexOf('on') >= 0,
    '重置后「实时方向」开关与实际状态一致', $('setSensor').className);

  console.log('== AR 实景对星（mock 原生桥）==');
  /* AR 依赖原生桥（相机 + 透明 WebView），网页版无桥时按钮隐藏。
     这里造一个带 SatBridge mock 的新页面实例走完整交互路径。 */
  const arVc = new VirtualConsole();
  arVc.on('jsdomError', (e) => errors.push('jsdomError(AR): ' + (e.detail ? e.detail.stack : e.message)));
  arVc.on('error', (...a) => errors.push('console.error(AR): ' + a.join(' ')));
  const arDom = new JSDOM(html, {
    runScripts: 'dangerously', pretendToBeVisual: true,
    url: 'http://localhost/index.html', virtualConsole: arVc,
    beforeParse(w) {
      w.navigator.geolocation = { watchPosition: (ok) => { ok({ coords: { latitude: 39.9042, longitude: 116.4074, altitude: 50, accuracy: 8 } }); return 1; }, clearWatch: () => {} };
      w.navigator.vibrate = () => true;
      w.scrollTo = () => {};
      w.alert = () => {};
      w.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 16);
      w.cancelAnimationFrame = (id) => clearTimeout(id);
      w.SatBridge = {
        _calls: [],
        startAr() { this._calls.push('startAr'); },
        stopAr() { this._calls.push('stopAr'); },
        startCompass() { this._calls.push('startCompass'); },
        stopCompass() { this._calls.push('stopCompass'); },
        startGps() {}, stopGps() {},
        keepScreenOn() {}, vibrate() {}, beep() {}, toast() {},
        openLocationSettings() {}, openAppSettings() {},
        locationDiagnostics() { return ''; },
        version() { return '1.4'; },
        log() {}
      };
    }
  });
  await flush(260);
  const aw = arDom.window;
  const $a = (id) => aw.document.getElementById(id);
  assert(!$a('btnAr').hidden, '原生环境下 AR 按钮可见', !$a('btnAr').hidden ? '可见' : '仍隐藏');
  /* 有原生桥时定位走原生侧，web 兜底不启用 —— 用回调直接喂一个真实位置 */
  aw.SatNative.onFix(39.9042, 116.4074, 50, 8, 'gps', 0);
  await flush(30);
  /* 选卫星：直接从下拉里挑（跳过按名字找，选哪个都能测） */
  const asel = $a('satSel');
  const aopt = Array.from(asel.options).find((o) => o.value !== '');
  asel.value = aopt.value;
  asel.dispatchEvent(new aw.Event('change'));
  await flush(30);
  $a('btnAr').dispatchEvent(new aw.Event('click'));
  await flush(60);
  const dbgA = aw.SatApp.debug();
  assert(dbgA.arOn === true, '点 AR 按钮：AR 层打开', dbgA.arOn);
  assert($a('arView').classList.contains('hidden') === false, 'AR 全屏层显示');
  assert($a('arSub').textContent.indexOf('方位') >= 0, '标题副行含目标角度', $a('arSub').textContent);
  assert(aw.SatBridge._calls.indexOf('startAr') >= 0, '调用了原生 startAr', aw.SatBridge._calls.join(','));
  assert(aw.SatBridge._calls.indexOf('startCompass') >= 0, 'AR 打开时启动了罗盘监听');
  /* 相机就绪回调（提示语随后会被 arPaint 的状态分支接管，这里断言 FOV 生效） */
  aw.SatNative.onArReady(62, 45);
  await flush(30);
  const fovDbg = aw.SatApp.debug();
  assert(fovDbg.arFovReady === true && fovDbg.arFovX === 62 && fovDbg.arFovY === 45,
    'onArReady 视场角生效', fovDbg.arFovX + '×' + fovDbg.arFovY);
  /* 喂姿态：正对目标 -> 中心键变绿。
     AR 走「镜头轴」口径：onCompass(顶边az, 顶边elev, acc, 镜头az, 镜头elev)，
     手机竖起拍照时顶边仰角≈90°，所以顶边那两参数喂 90−tgtEl 只是陪衬。 */
  const tgtAzM = dbgA.lastResult.azM, tgtEl = dbgA.lastResult.elev;
  aw.SatNative.onCompass(tgtAzM, 90 - tgtEl, 3, tgtAzM, tgtEl);
  await flush(180);
  assert($a('arCenterTxt').textContent === '已对准', '正对目标：中心键显示已对准', $a('arCenterTxt').textContent);
  assert($a('arCenter').className.indexOf('ok') >= 0, '中心键变绿');
  assert($a('arKeyL').className.indexOf('on') < 0 && $a('arKeyR').className.indexOf('on') < 0,
    '已对准时左右方向键不亮');
  /* 偏右 10°、镜头仍对准目标仰角：目标在左 -> 左键亮 */
  aw.SatNative.onCompass((tgtAzM + 10 + 360) % 360, 90 - tgtEl, 3, (tgtAzM + 10 + 360) % 360, tgtEl);
  await flush(180);
  assert($a('arCenterTxt').textContent.indexOf('已对准') < 0, '偏 10° 后退出对准态', $a('arCenterTxt').textContent);
  assert($a('arKeyL').className.indexOf('on') >= 0, '目标在左：左键亮起');
  assert($a('arDeltaAz').textContent.indexOf('左') >= 0, '数值行提示向左', $a('arDeltaAz').textContent);
  assert($a('arSvg').querySelector('line') !== null, '叠加层画出了卫星标记');
  /*
   * ★ 回归 v1.4.1 真机 bug：拍照姿势下顶边近竖直、顶边方位在退化区乱翻。
   * 这里喂「顶边方位 = 目标（看似对准）、镜头方位 = 目标+30」，
   * 正确行为是以镜头为准判为偏左 30°，绝不能因为顶边对上了就判已对准。
   */
  aw.SatNative.onCompass(tgtAzM, 90 - tgtEl, 3, (tgtAzM + 30 + 360) % 360, tgtEl);
  await flush(180);
  assert($a('arCenterTxt').textContent.indexOf('已对准') < 0, '顶边对上但镜头偏 30°：不算对准（镜头口径优先）', $a('arCenterTxt').textContent);
  assert($a('arKeyL').className.indexOf('on') >= 0, '以镜头方位为准：目标在左、左键亮');
  /* 镜头几乎朝下（平放手机/魔杖姿势）：给出姿势纠正提示
     （姿态有平滑滤波，需连续喂几帧才能收敛到阈值） */
  for (let i = 0; i < 10; i++) {
    aw.SatNative.onCompass(tgtAzM, 90 - tgtEl, 3, tgtAzM, -80);
    await flush(80);
  }
  assert($a('arHint').textContent.indexOf('镜头几乎朝下') >= 0, '镜头朝下时提示竖机', $a('arHint').textContent.slice(0, 30));
  /* 数据断流：回退到等待提示且键全灭 */
  /* 返回键先关 AR */
  assert(aw.SatApp.onBack() === true, '返回键先关 AR');
  await flush(30);
  assert(dbgA.arOn === false || aw.SatApp.debug().arOn === false, 'AR 已关闭');
  assert($a('arView').classList.contains('hidden'), 'AR 层隐藏');
  assert(aw.SatBridge._calls.indexOf('stopAr') >= 0, '关闭时调用了原生 stopAr', aw.SatBridge._calls.join(','));
  arDom.window.close();

  console.log('== 跨会话持久化（重开 App 应恢复上次选中的卫星）==');
  /*
   * 回归：cfg 曾在 store/load 定义之前初始化（TDZ），load() 抛错被 catch 吞掉，
   * 于是每次启动都读回默认配置 —— 写入正常但读回永远是 null，
   * 表现为「卫星记忆没实现、设置也全都不生效」，而单会话测试完全看不出来。
   * 这里用同一份 localStorage 开第二个页面实例来复现「重新打开 App」。
   */
  const selv = $('satSel');
  const pick = selv.options[5] ? selv.options[5].value : selv.options[1].value;
  const pickText = selv.options[5] ? selv.options[5].textContent : selv.options[1].textContent;
  selv.value = pick;
  selv.dispatchEvent(new win.Event('change', { bubbles: true }));
  await flush(60);
  const remembered = (JSON.parse(lsAll(win)['satfinder.v1'] || '{}') || {}).lastSat;
  assert(!!remembered, '选择后写入 lastSat', String(remembered));

  const dom2 = createExtraDom(lsAll(win));
  await new Promise((r) => setTimeout(r, 260));
  const w2 = dom2.window;
  const dbg2 = (w2.SatApp && w2.SatApp.debug) ? w2.SatApp.debug() : null;
  assert(!!dbg2 && dbg2.satIdx >= 0, '重开 App 后恢复上次选中的卫星',
    dbg2 ? ('satIdx=' + dbg2.satIdx + '，记忆=' + remembered) : '未拿到 SatApp');
  const sel2 = w2.document.getElementById('satSel');
  assert(sel2 && sel2.value !== '' && sel2.options[sel2.selectedIndex] &&
    sel2.options[sel2.selectedIndex].textContent === pickText,
    '下拉恢复到记忆的那颗卫星', sel2 && sel2.options[sel2.selectedIndex] ? sel2.options[sel2.selectedIndex].textContent : 'n/a');
  w2.close();

  console.log('\n== JS 错误 ==');
  if (errors.length) { errors.forEach((e) => console.log('  ! ' + e)); process.exitCode = 1; }
  else console.log('  无');
  console.log(process.exitCode ? '\nSMOKE: FAIL' : '\nSMOKE: PASS');
})();
