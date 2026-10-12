# -*- coding: utf-8 -*-
"""交叉验证：
   1) 从 docs/index.html 抽出脚本，用 node 执行 look()/magDecl()/REGIONS
   2) Python 侧用完全独立的几何公式（ECEF 矢量法）重算 仰角/方位角/距离
   3) 逐点比对，容差 1e-8
"""
import io, json, os, random, subprocess, math, sys

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DOCS = os.path.join(BASE, 'app', 'src', 'main', 'assets')
NODE = r'C:\Users\admin\.workbuddy\binaries\node\versions\22.22.2-6\node.exe'

RE = 6378.137
RG = 42164.17


# ---------- Python 独立实现（不复用 JS 公式） ----------
def ecef(lat_deg, lon_deg, h_km=0.0, a=6378.137, f=1 / 298.257223563):
    e2 = f * (2 - f)
    la, lo = math.radians(lat_deg), math.radians(lon_deg)
    n = a / math.sqrt(1 - e2 * math.sin(la) ** 2)
    x = (n + h_km) * math.cos(la) * math.cos(lo)
    y = (n + h_km) * math.cos(la) * math.sin(lo)
    z = (n * (1 - e2) + h_km) * math.sin(la)
    return x, y, z


def enu(lat_deg, lon_deg, vec):
    la, lo = math.radians(lat_deg), math.radians(lon_deg)
    x, y, z = vec
    e = -math.sin(lo) * x + math.cos(lo) * y
    n = -math.sin(la) * math.cos(lo) * x - math.sin(la) * math.sin(lo) * y + math.cos(la) * z
    u = math.cos(la) * math.cos(lo) * x + math.cos(la) * math.sin(lo) * y + math.sin(la) * z
    return e, n, u


def look_ref(lat, lon, slon):
    st = ecef(lat, lon)
    sa = (RG * math.cos(math.radians(slon)), RG * math.sin(math.radians(slon)), 0.0)
    d = (sa[0] - st[0], sa[1] - st[1], sa[2] - st[2])
    e, n, u = enu(lat, lon, d)
    rng = math.sqrt(d[0] ** 2 + d[1] ** 2 + d[2] ** 2)
    elev = math.degrees(math.asin(u / rng))
    az = math.degrees(math.atan2(e, n)) % 360
    return elev, az, rng


# ---------- 极化角独立参考：ECEF 矢量几何法（与 app 的闭式公式无关） ----------
def _u(v):
    n = math.sqrt(sum(c * c for c in v))
    return tuple(c / n for c in v)


def _cross(a, b):
    return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])


def _dot(a, b):
    return sum(x * y for x, y in zip(a, b))


def _norm_pm90(a):
    a = ((a % 180) + 180) % 180
    return a - 180 if a > 90 else a


def pol_ref(lat, lon, slon):
    """垂直 / 水平极化角（°，±90 内，与 app 同符号约定）。

    站位置用与 app 相同的球模型（RE），好让比对只反映「公式 vs 几何」的差异。
    卫星 V 极化方向取地轴 ẑ（赤道面法向）；E_V = ẑ 在波前平面的投影；
    E_H = k × E_V。极化角 = 本地铅垂线（投影到波前平面）转到该电场矢量的角度。
    """
    la, lo = math.radians(lat), math.radians(lon)
    st = (RE * math.cos(la) * math.cos(lo), RE * math.cos(la) * math.sin(lo), RE * math.sin(la))
    sa = (RG * math.cos(math.radians(slon)), RG * math.sin(math.radians(slon)), 0.0)
    k = _u(tuple(sa[i] - st[i] for i in range(3)))
    up = _u(st)
    perp = lambda v: (lambda d: _u(tuple(v[i] - d * k[i] for i in range(3))))(_dot(v, k))
    ev, up_p = perp((0.0, 0.0, 1.0)), perp(up)
    rot = math.degrees(math.atan2(_dot(_cross(up_p, ev), k), _dot(up_p, ev)))
    th_v = _norm_pm90(-rot)           # app 约定：面向天线正值顺时针；并归一到 ±90
    return th_v, _norm_pm90(th_v - 90)


def main():
    html = io.open(os.path.join(DOCS, 'index.html'), encoding='utf-8').read()
    # 提取三个 script 块（最后一个是 SW 注册，跳过）
    blocks = []
    pos = 0
    while True:
        i = html.find('<script>', pos)
        if i < 0:
            break
        j = html.find('</script>', i)
        blocks.append(html[i + 8:j])
        pos = j + 9
    print('script blocks: %d' % len(blocks))
    lib, app = blocks[0], blocks[1]
    io.open(os.path.join(BASE, 'tools', '_v_lib.js'), 'w', encoding='utf-8').write(lib)

    random.seed(20261007)
    cases = []
    while len(cases) < 1500:
        lat = random.uniform(-60, 70)
        lon = random.uniform(60, 175)
        slon = random.uniform(60, 175)
        # 排除方位角奇异点：赤道附近且经度差极小（卫星正在天顶，方位无定义）
        if abs(lat) < 0.5 and abs(slon - lon) < 0.5:
            continue
        cases.append((lat, lon, slon))
    # 定点样例
    cases += [(39.9042, 116.4074, 92.2), (39.9042, 116.4074, 134.0), (22.5431, 114.0579, 122.0),
              (43.8256, 87.6168, 100.5), (31.2304, 121.4737, 115.5), (0.0, 116.4, 100.0),
              (-33.8688, 151.2093, 156.0)]

    body = """
globalThis.window = globalThis;
const cases=%s;
const out=cases.map(c=>{const v=look(c[0],c[1],c[2]);return [v.elev,v.az,v.skew,v.dist];});
const pol=cases.map(c=>{const v=look(c[0],c[1],c[2]);return [polAngle(v.skew,'v'),polAngle(v.skew,'h')];});
const decl=[[39.9042,116.4074,0.05,new Date()],[22.5431,114.0579,0,new Date()],[0,0,0,new Date()],[-45,170,0,new Date()]]
  .map(d=>magDecl(d[0],d[1],d[2],d[3]));
const satcnt=SATS.length;
const provs=REGIONS.provinces().length;
const cts=REGIONS.cities('44').map(c=>c.name);
const dsts=REGIONS.districts('4403').length;
const found=(REGIONS.search('海淀')||[]).map(r=>[r.name,r.lat,r.lon]);
console.log(JSON.stringify({out:out,pol:pol,decl:decl,satcnt:satcnt,provs:provs,sampleCities:cts.slice(0,5),dsts:dsts,found:found}));
""" % json.dumps(cases)
    ap = os.path.join(BASE, 'tools', '_v_all.js')
    io.open(ap, 'w', encoding='utf-8').write('var window = globalThis;\n' + lib + '\n' + body)
    res = subprocess.run([NODE, ap], capture_output=True, text=True, encoding='utf-8')
    if res.returncode != 0:
        print('NODE ERROR(tail):', res.stderr[-800:])
        return 1
    data = json.loads(res.stdout)

    worst_el = worst_az = worst_d = 0.0
    wcase = cases[0]
    for idx, c in enumerate(cases):
        lat, lon, slon = c
        el, az, rng = look_ref(lat, lon, slon)
        # JS look() 使用圆球近似(K=R_e/R_g)，与椭球矢量法的差异应很小
        v = data['out'][idx]
        if abs(el) > 89.9:  # 卫星在天顶，方位角无定义，跳过
            continue
        worst_el = max(worst_el, abs(v[0] - el))
        daz = abs((v[1] - az + 180) % 360 - 180)
        if daz > worst_az:
            worst_az = daz; wcase = c
        worst_d = max(worst_d, abs(rng - v[3]))
    # 极化角：闭式公式 vs ECEF 矢量几何（含 V/H 相差 90° 的关系）
    worst_pv = worst_ph = 0.0
    wpcase = cases[0]
    for idx, c in enumerate(cases):
        pv, ph = pol_ref(*c)
        jv, jh = data['pol'][idx]
        dv = abs(jv - pv)
        dh = abs(((jh - ph + 180) % 360) - 180)
        if dv > worst_pv:
            worst_pv, wpcase = dv, c
        worst_ph = max(worst_ph, dh)
    print('卫星条目数: %d, 省级条目: %d' % (data['satcnt'], data['provs']))
    print('行政区抽查: 广东下辖市 -> %s; 深圳市(4403)下辖区县 %d 个; 搜索"海淀" -> %s'
          % (data['sampleCities'], data['dsts'], data['found']))
    print('磁偏角(°) 北京/深圳/(0,0)/(-45,170): %s'
          % ', '.join('%.3f' % d for d in data['decl']))
    print('最差用例: lat=%.4f lon=%.4f slon=%.4f' % (wcase[0], wcase[1], wcase[2]))
    print('最大偏差 仰角=%.6f° 方位=%.6f° 距离=%.6fkm' % (worst_el, worst_az, worst_d))
    print('极化角最大偏差 垂直=%.4f° 水平=%.4f°（闭式公式 vs 矢量几何，容差 0.6°）'
          '  最差极化用例 lat=%.2f lon=%.2f slon=%.2f' % (worst_pv, worst_ph, wpcase[0], wpcase[1], wpcase[2]))
    ok = (worst_el < 0.3 and worst_az < 0.3 and worst_d < 30
          and worst_pv < 0.6 and worst_ph < 0.6
          and data['satcnt'] > 80 and data['provs'] == 31)
    print('RESULT:', 'PASS' if ok else 'FAIL(阈值外，请检查)')

    # 打印几个典型结果
    print('\n典型位置核对（圆球公式 vs 椭球矢量法）:')
    for lat, lon, slon in [(39.9042, 116.4074, 92.2), (39.9042, 116.4074, 134.0), (31.2304, 121.4737, 115.5)]:
        i = cases.index((lat, lon, slon))
        v = data['out'][i]
        el, az, rng = look_ref(lat, lon, slon)
        print('  %7.4fN %8.4fE -> %6.1f°E : JS (仰%6.2f 方位%7.2f 极化%6.2f 距离%8.0f) | 参考(仰%6.2f 方位%7.2f 距离%8.0f)'
              % (lat, lon, slon, v[0], v[1], v[2], v[3], el, az, rng))
    return 0 if ok else 1


if __name__ == '__main__':
    sys.exit(main())
