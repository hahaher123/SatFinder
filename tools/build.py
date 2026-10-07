# -*- coding: utf-8 -*-
"""把 src/ 下的分块源码打包成自包含 HTML。

输出：
  app/src/main/assets/index.html   —— 安卓 WebView 加载的入口（离线，无外部依赖）
"""
import io, os

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(BASE, 'src')
ASSETS = os.path.join(BASE, 'app', 'src', 'main', 'assets')


def rd(p):
    with io.open(p, encoding='utf-8') as f:
        return f.read()


LIB_ORDER = ['lib_head.js', 'lib_wmm.js', 'lib_sats.js', 'lib_regions.js', 'lib_footer.js']


def main():
    tpl = rd(os.path.join(SRC, 'index.template.html'))
    css = rd(os.path.join(SRC, 'app.css'))
    lib = '\n'.join(rd(os.path.join(SRC, n)) for n in LIB_ORDER)
    app = rd(os.path.join(SRC, 'app.js'))

    html = (tpl.replace('/*__CSS__*/', css)
               .replace('/*__LIB__*/', lib)
               .replace('/*__APP__*/', app)
               .replace('<link rel="manifest" href="manifest.json">', ''))

    if not os.path.isdir(ASSETS):
        os.makedirs(ASSETS)
    out = os.path.join(ASSETS, 'index.html')
    with io.open(out, 'w', encoding='utf-8') as f:
        f.write(html)
    print('generated app/src/main/assets/index.html  %d bytes' % os.path.getsize(out))


if __name__ == '__main__':
    main()
