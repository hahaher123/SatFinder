# -*- coding: utf-8 -*-
"""卫星新增/编辑功能冒烟：无头 Edge 渲染 + 注入脚本驱动真实页面，dump-dom 取结果。"""
import os, subprocess, io, re, sys

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HTML = os.path.join(BASE, 'app', 'src', 'main', 'assets', 'index.html')
SMOKE = os.path.join(BASE, 'tools', '_smoke.html')
EDGE = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"

INJECT = """
<script>
(function(){
  setTimeout(function(){
    var r = {};
    try {
      var btnAdd = document.getElementById('btnSatAdd');
      r.hasBtn = !!btnAdd;
      btnAdd.click();
      r.layerShown = !document.getElementById('satEdit').classList.contains('hidden');
      r.layerTitle = document.getElementById('satEditTtl').textContent;
      document.getElementById('satEdLon').value = '99.9';
      document.getElementById('satEdCn').value = '测试卫星X';
      document.getElementById('satEdEn').value = 'TEST-99';
      document.getElementById('satEdOp').value = '自测';
      document.getElementById('btnSatSave').click();
      var sel = document.getElementById('satSel');
      r.addFound = sel.textContent.indexOf('测试卫星X') >= 0;
      r.cntText = document.getElementById('satCnt').textContent;
      // 编辑：把刚加的卫星改名（当前选中即它）
      document.getElementById('btnSatEdit').click();
      r.editLayerTitle = document.getElementById('satEditTtl').textContent;
      r.prefillCn = document.getElementById('satEdCn').value;
      document.getElementById('satEdCn').value = '测试卫星Y';
      document.getElementById('btnSatSave').click();
      r.editFound = sel.textContent.indexOf('测试卫星Y') >= 0;
      r.oldGone = sel.textContent.indexOf('测试卫星X') < 0;
      // 内置星改名覆盖：编辑 92.2 中星9C -> 中文名加后缀
      var opts = sel.options;
      for (var i = 0; i < opts.length; i++) {
        if (opts[i].textContent.indexOf('92.2') >= 0) { sel.value = opts[i].value; sel.dispatchEvent(new Event('change',{bubbles:true})); break; }
      }
      document.getElementById('btnSatEdit').click();
      document.getElementById('satEdCn').value = '中星9C改';
      document.getElementById('btnSatSave').click();
      r.builtinEditFound = sel.textContent.indexOf('中星9C改') >= 0;
      // 持久化（file:// 下 localStorage 可能退化为内存，如实报告）
      try {
        var cfg = JSON.parse(localStorage.getItem('satfinder.v1'));
        r.storedCustom = cfg.customSats.length;
        r.storedOvr = Object.keys(cfg.satOverrides).length;
      } catch (e2) { r.storedCustom = 'n/a(' + e2.message + ')'; }
      r.result = 'ALL-PASS';
    } catch (e) {
      r.result = 'ERR:' + (e.message || e);
    }
    document.title = 'SMOKE:' + JSON.stringify(r);
  }, 600);
})();
</script>
"""

def main():
    html = io.open(HTML, encoding='utf-8').read()
    html = html.replace('</body>', INJECT + '</body>')
    io.open(SMOKE, 'w', encoding='utf-8').write(html)
    url = 'file:///' + SMOKE.replace('\\', '/')
    r = subprocess.run([EDGE, '--headless=new', '--disable-gpu', '--dump-dom',
                        '--virtual-time-budget=5000', url],
                       capture_output=True, text=True, timeout=120)
    dom = r.stdout
    m = re.search(r'<title>(SMOKE[^<]*)</title>', dom)
    if not m:
        print('FAIL: 未取到结果（title 未写入）')
        print(dom[:300])
        sys.exit(1)
    print(m.group(1)[:1200])
    ok = ('ALL-PASS' in m.group(1)) and ('"addFound":true' in m.group(1)) and \
         ('"editFound":true' in m.group(1)) and ('"builtinEditFound":true' in m.group(1)) and \
         ('"oldGone":true' in m.group(1))
    print('总结:', 'PASS' if ok else 'FAIL')
    sys.exit(0 if ok else 1)

main()
