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

# 注入：切到行政区页 -> 上海/上海/浦东 -> 选中星9C 92.2E -> 模拟实时朝向 120°/25°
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
    if(window.SATLIB){ } 
    setTimeout(function(){
      if(window.SatNative && window.SatNative.onCompass){
        document.getElementById('btnHdg').dispatchEvent(new Event('click',{bubbles:true}));
        window.SatNative.onCompass(120.0, 25.0, 3);
        window.SatNative.onCompass(120.0, 25.0, 3);
      }
      document.title = 'READY';
    }, 300);
  }, 400);
})();
</script>
"""


def main():
    out = sys.argv[1] if len(sys.argv) > 1 else OUT_PNG
    with open(HTML, 'r', encoding='utf-8') as f:
        html = f.read()
    html = html.replace('</body>', INJECT + '</body>')
    with open(OUT_HTML, 'w', encoding='utf-8') as f:
        f.write(html)

    url = 'file:///' + OUT_HTML.replace('\\', '/')
    cmd = [
        EDGE, '--headless=new', '--disable-gpu', '--hide-scrollbars',
        '--virtual-time-budget=4000',
        '--window-size=430,1500',
        '--screenshot=' + out,
        url,
    ]
    print('running:', ' '.join(cmd[:3]), '...')
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
    if r.returncode != 0:
        print('edge rc=', r.returncode)
        print(r.stdout[-2000:])
        print(r.stderr[-2000:])
    print('png:', out, os.path.getsize(out) if os.path.exists(out) else 'MISSING')


if __name__ == '__main__':
    main()
