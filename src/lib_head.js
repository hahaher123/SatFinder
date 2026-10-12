/* ===========================================================
 *  lib_head.js —— 对星计算核心（算法与参考网页一致）
 *  参考：本目录「对星计算_自包含5.html」
 * =========================================================== */
'use strict';

/* --- 基本常数 --- */
const RE = 6378.137;      // 地球赤道半径 km
const RG = 42164.17;      // 同步轨道半径 km
const K  = RE / RG;

/* -----------------------------------------------------------
 * look(lat, lon, slon)
 *   地面站纬度 lat(°，北纬正)、经度 lon(°，东经正)
 *   卫星轨位经度 slon(°，东经正)
 *   返回 { elev 仰角°, az 方位角°(真北起算), skew 极化角°, dist 距离km }
 *
 *   说明：采用圆球模型（K=Re/Rg），与参考网页算法一致；
 *         相对 WGS84 椭球精确解的角度差 < 0.04°（tools/verify.py 已核对）。
 *   方位角使用矢量式 atan2(sinΔL, -sinφ·cosΔL)，在 |ΔL|>90°（卫星在地平线下）
 *   时仍给出正确象限；正切式 180-atan2(tanΔL, sinφ) 在该区间会反 180°。
 * ----------------------------------------------------------- */
function look(lat, lon, slon) {
  const phi = lat * Math.PI / 180, dl = (slon - lon) * Math.PI / 180;
  const cp = Math.cos(phi), sp = Math.sin(phi), cd = Math.cos(dl), sd = Math.sin(dl);
  const elev = Math.atan2(cp * cd - K, Math.sqrt(Math.max(0, 1 - cp * cp * cd * cd))) * 180 / Math.PI;
  let az = Math.atan2(sd, -sp * cd) * 180 / Math.PI;   /* 等价于 WGS 矢量解 */
  az = ((az % 360) + 360) % 360;
  const skew = Math.atan2(sd, Math.tan(phi)) * 180 / Math.PI;
  const dist = Math.sqrt(RE * RE + RG * RG - 2 * RE * RG * cp * cd);
  return { elev, az, skew, dist };
}

/* -----------------------------------------------------------
 * polAngle(skew, pol)
 *   由 look() 给出的 LNB 旋转量换算「选定接收极化」的极化角。
 *   线极化下 V/H 两种极化正交 ⇒ 电场矢量相对本地铅垂线的夹角相差 90°：
 *       pol='v' 垂直极化 → skew
 *       pol='h' 水平极化 → skew ± 90
 *   结果规范化到 (-90, 90]，与「极化旋转角 ±90°」的惯例一致
 *   （双极化高频头转 skew 即同时对准两路，此处给的是「该极化面相对铅垂线的朝向」）。
 * ----------------------------------------------------------- */
function polAngle(skew, pol) {
  if (!isFinite(skew)) return NaN;
  let a = (pol === 'h') ? skew - 90 : skew;
  a = ((a % 180) + 180) % 180;     /* [0,180) */
  if (a > 90) a -= 180;            /* (-90,90] */
  return a;
}

/* --- 十进制年（WMM 需要），默认取设备当前时间 --- */
function decYear(date) {
  const t = date || new Date();
  const y = t.getUTCFullYear();
  const start = Date.UTC(y, 0, 1);
  const end = Date.UTC(y + 1, 0, 1);
  return y + (t.getTime() - start) / (end - start);
}

/* --- 磁偏角（°，东偏为正）--- */
function magDecl(lat, lon, altKm, date) {
  try {
    const r = WMM2025.calc(lat, lon, altKm || 0, decYear(date || new Date()));
    return isFinite(r.D) ? r.D : 0;
  } catch (e) { return 0; }
}

/* --- 真北方位角 → 磁北方位角 --- */
function toMagAz(azTrue, decl) { return ((azTrue - decl) % 360 + 360) % 360; }

/* --- 角度规范化辅助 --- */
function norm360(a) { return ((a % 360) + 360) % 360; }
function angDiff(a, b) { let d = norm360(a - b); if (d > 180) d -= 360; return d; }
function fmtLat(v) { return Math.abs(v).toFixed(4) + '°' + (v >= 0 ? 'N' : 'S'); }
function fmtLon(v) { return Math.abs(v).toFixed(4) + '°' + (v >= 0 ? 'E' : 'W'); }

/* -----------------------------------------------------------
 *  行政区划（省 / 市 / 县三级）—— 数据来自 window.REGIONS_DATA
 *  字符串格式：每条「代码,父代码,名称,经度,纬度」，条目之间用 ";" 分隔
 * ----------------------------------------------------------- */
const REGIONS = (function () {
  /* level: 0=省 1=市 2=区县 */
  function parse(str, level) {
    const out = {};
    if (!str) return out;
    str.split(';').forEach(function (line) {
      if (!line) return;
      const p = line.split(',');
      if (p.length < 5) return;
      out[p[0]] = { code: p[0], parent: p[1], name: p[2], lon: parseFloat(p[3]), lat: parseFloat(p[4]), level: level };
    });
    return out;
  }
  let P = null, C = null, D = null;
  function init() {
    if (P) return;
    P = parse(window.REGIONS_DATA && window.REGIONS_DATA.p, 0);
    C = parse(window.REGIONS_DATA && window.REGIONS_DATA.c, 1);
    D = parse(window.REGIONS_DATA && window.REGIONS_DATA.d, 2);
  }
  function list(obj) {
    const arr = [];
    for (const k in obj) arr.push(obj[k]);
    arr.sort(function (a, b) { return a.code < b.code ? -1 : 1; });
    return arr;
  }
  function children(obj, parent) {
    return list(obj).filter(function (r) { return r.parent === parent; });
  }
  return {
    provinces: function () { init(); return list(P); },
    cities: function (provCode) { init(); return children(C, provCode); },
    districts: function (cityCode) { init(); return children(D, cityCode); },
    get: function (code) { init(); return P[code] || C[code] || D[code] || null; },
    /* 关键字搜索区县/市，返回 [{code,name,parent,lat,lon}] */
    search: function (kw) {
      init();
      kw = (kw || '').trim();
      if (!kw) return [];
      const res = [];
      [D, C].forEach(function (obj) {
        for (const k in obj) {
          const r = obj[k];
          if (r.name.indexOf(kw) >= 0) {
            res.push(r);
            if (res.length > 60) return;
          }
        }
      });
      return res;
    }
  };
})();
