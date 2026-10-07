# -*- coding: utf-8 -*-
"""用无头 Edge 渲染 assets/index.html 的结果页并截图，用于肉眼核对三视图。
用法: python tools/shot.py [输出png]
"""
import os
import subprocess
import sys

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HTML = os.path.join(BASE, 'app', 'src', 'main', 'assets', 'index.html')
OUT_HTML = os.path.join(BASE, 'tools', '_shot.html')
OUT_PNG = os.path.join(BASE, 'tools', '_shot.png')
EDGE = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"

# 注入：切到行政区页 -> 上海/上海/浦东 -> 选中星9C 92.2E
# __CMP__ 位置决定是否喂传感器数据（喂了才有红色实时指针）
INJECT = """
<script>
(function(){
  function ev(id, t){ var e=document.getElementById(id); if(e) e.dispatchEvent(new Event(t,{bubbles:true})); }
  function setv(id, v){ var e=document.getElementById(id); if(e){ e.value=v; e.dispatchEvent(new Event('change',{bubbles:true})); } }
  setTimeout(function(){
    ev('tabRegion','click');
    setv('rProv','31');
    setv('rCity','3101');
    setv('rDist','310115');
    var sel=document.getElementById('satSel');
    var opt=null;
    for(var i=0;i<sel.options.length;i++){ if(sel.options[i].textContent.indexOf('92.2')>=0){ opt=sel.options[i]; break; } }
    if(opt){ sel.value=opt.value; sel.dispatchEvent(new Event('change',{bubbles:true})); }
    setTimeout(function(){
__CMP__
      document.title = 'READY';
    }, 300);
  }, 400);
})();
</script>
"""

CMP_WITH = """      if(window.SatNative){ window.SatNative.onCompass(120.0, 25.0, 3); window.SatNative.onCompass(120.0, 25.0, 3); }"""
CMP_NONE = """      /* 不喂传感器数据：模拟"实时方向已开但拿不到数据" */"""


def render(cmp_js, out):
    with open(HTML, 'r', encoding='utf-8') as f:
        html = f.read()
    html = html.replace('</body>', INJECT.replace('__CMP__', cmp_js) + '</body>')
    with open(OUT_HTML, 'w', encoding='utf-8') as f:
        f.write(html)
    url = 'file:///' + OUT_HTML.replace('\\', '/')
    cmd = [
        EDGE, '--headless=new', '--disable-gpu', '--hide-scrollbars',
        '--virtual-time-budget=4000',
        '--window-size=430,1200',
        '--screenshot=' + out,
        url,
    ]
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
    if r.returncode != 0:
        print('edge rc=', r.returncode, r.stderr[-800:])
    print('png:', out, os.path.getsize(out) if os.path.exists(out) else 'MISSING')


def main():
    base = sys.argv[1] if len(sys.argv) > 1 else os.path.join(BASE, 'tools', '_shot')
    render(CMP_WITH, base + '_with.png')
    render(CMP_NONE, base + '_nodata.png')


if __name__ == '__main__':
    main()
