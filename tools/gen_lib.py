# -*- coding: utf-8 -*-
"""从抽取出的片段生成 src 下的 JS 数据/算法库文件。"""
import json, os, io

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(BASE, 'src')
REF = os.path.join(BASE, 'tools', 'data')

with io.open(os.path.join(REF, 'wmm_block.txt'), encoding='utf-8') as f:
    wmm = f.read().strip()
with io.open(os.path.join(REF, 'sats_block.txt'), encoding='utf-8') as f:
    sats = f.read().strip()

with io.open(os.path.join(SRC, 'lib_wmm.js'), 'w', encoding='utf-8') as f:
    f.write(wmm + '\n')
with io.open(os.path.join(SRC, 'lib_sats.js'), 'w', encoding='utf-8') as f:
    f.write(sats + '\n')

with io.open(os.path.join(REF, 'regions.json'), encoding='utf-8') as f:
    arr = json.load(f)

bad = [r for r in arr if any(ch in str(r[3]) for ch in ',;|')]
if bad:
    raise SystemExit('名称含分隔符: %s' % bad[:3])


def enc(rows):
    # code,parent,name,lon,lat
    return ';'.join('%s,%s,%s,%s,%s' % (r[0], r[1], r[3], round(r[5], 5), round(r[6], 5)) for r in rows)


p = enc([r for r in arr if r[2] == 0])
c = enc([r for r in arr if r[2] == 1])
d = enc([r for r in arr if r[2] == 2])
out = 'window.REGIONS_DATA={p:"' + p + '",c:"' + c + '",d:"' + d + '"};\n'
with io.open(os.path.join(SRC, 'lib_regions.js'), 'w', encoding='utf-8') as f:
    f.write(out)
print('regions ok: p=%d c=%d d=%d bytes=%d' % (len(p), len(c), len(d), len(out)))
