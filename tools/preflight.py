# -*- coding: utf-8 -*-
"""推送前离线预检（本机无 JDK/Android SDK，用静态规则拦截 CI 才会暴露的低级错误）。

覆盖四类已真实踩过的坑：
  1. Kotlin 跨作用域引用：MainActivity 里调用只在内部类 JsBridge 中声明的方法
     （CI 报 `Unresolved reference: xxx`）。
  2. 重复注解：同一注解连写两遍（`@SuppressLint(...)` 写两次）。
  3. `R.<type>.<name>` 引用的资源不存在（CI 报 `Unresolved reference: color/bg`）。
  4. 内部类里裸调用与自身同名的方法（`mainHandler.post { startGps() }`）：
     Kotlin 会解析到内部类自己的方法 -> 无限递归自我投递，外层逻辑永不执行，
     且不报编译错、不抛异常，只在运行期表现为「点了没反应 + CPU 拉满」。
     必须写成 `this@MainActivity.startGps()`。
另加：assets/index.html 是否与 src/ 同步（防止忘记重新 build）。

用法：python tools/preflight.py
退出码 0 = 全部通过。
"""
import io
import os
import re
import subprocess
import sys

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
KT = os.path.join(BASE, 'app', 'src', 'main', 'java', 'com', 'kaka', 'satfinder', 'MainActivity.kt')
RES = os.path.join(BASE, 'app', 'src', 'main', 'res')
ASSET = os.path.join(BASE, 'app', 'src', 'main', 'assets', 'index.html')

problems = []


def err(msg):
    problems.append(msg)


def strip_comments(s):
    """把注释内容替换成等长空白（保留换行），保证报错行号不偏移。"""
    def blank(m):
        return re.sub(r'[^\n]', ' ', m.group(0))
    s = re.sub(r'/\*.*?\*/', blank, s, flags=re.S)
    s = re.sub(r'//[^\n]*', blank, s)
    return s


def match_brace(text, start):
    """start 指向 '{'，返回配对的 '}' 下标。"""
    depth = 0
    i = start
    n = len(text)
    in_str = None
    while i < n:
        c = text[i]
        if in_str:
            if c == '\\':
                i += 2
                continue
            if c == in_str:
                in_str = None
        elif c in '"\'':
            in_str = c
        elif c == '{':
            depth += 1
        elif c == '}':
            depth -= 1
            if depth == 0:
                return i
        i += 1
    return -1


def check_kotlin(path=None):
    path = path or KT
    if not os.path.exists(path):
        err('MainActivity.kt 不存在')
        return
    raw = io.open(path, encoding='utf-8').read()
    src = strip_comments(raw)

    # --- 1. 重复注解 ---
    lines = raw.splitlines()
    for i in range(1, len(lines)):
        a, b = lines[i - 1].strip(), lines[i].strip()
        if a.startswith('@') and a == b:
            err('第 %d-%d 行重复注解: %s' % (i, i + 1, a))

    # --- 2. 跨作用域引用 ---
    m = re.search(r'\bclass\s+MainActivity\b[^{]*\{', src)
    if not m:
        err('未找到 MainActivity 类声明')
        return
    cls_open = src.index('{', m.start())
    cls_close = match_brace(src, cls_open)
    cls_body = src[cls_open + 1:cls_close]

    # 找出所有嵌套类/对象块，收集其内部方法名与区间
    nested = []
    for nm in re.finditer(r'\b(?:inner\s+|private\s+|public\s+)*(?:class|object)\s+(\w+)[^{;]*\{', cls_body):
        o = cls_body.index('{', nm.start())
        c = match_brace(cls_body, o)
        if c < 0:
            continue
        nested.append((nm.group(1), o, c, cls_body[o + 1:c]))

    nested_names = set()
    for name, o, c, body in nested:
        for fm in re.finditer(r'\bfun\s+(?:<[^>]*>\s*)?(\w+)\s*\(', body):
            nested_names.add(fm.group(1))

    # 主作用域 = 去掉所有嵌套类块
    main_scope = cls_body
    for name, o, c, body in sorted(nested, key=lambda t: -t[1]):
        main_scope = main_scope[:o] + main_scope[c + 1:]

    main_fns = set(re.findall(r'\bfun\s+(?:<[^>]*>\s*)?(\w+)\s*\(', main_scope))
    main_scope_nonl = main_scope  # 已去注释
    locals_ = set(re.findall(r'\b(?:val|var)\s+(\w+)', main_scope))

    # Kotlin / Android / 常用函数白名单（避免误报）
    WHITE = set("""
    if else for while when return run let apply also with try catch print println
    arrayOf listOf mapOf setOf mutableListOf mutableMapOf intArrayOf floatArrayOf
    floatArrayOf doubleArrayOf booleanArrayOf charArrayOf getSystemService setContentView
    findViewById runOnUiThread startActivity finish superlazy lazy toDouble toFloat toInt
    toString toLong coerceIn minOf maxOf abs sqrt sin cos asin atan2 hypot min max
    require check requireNotNull checkNotNull error TODO repeat forEach map filter
    any all none count first last find single sum sortedBy sortedByDescending
    emptyList emptyMap mutableSetOf joinToString contains indexOf setOf add remove
    Thread sleep Math System String Int Long Float Double Boolean Exception
    """ .split())
    whitelist = WHITE | main_fns | locals_

    for cm in re.finditer(r'(?<![\w.$])(\w+)\s*\(', main_scope_nonl):
        name = cm.group(1)
        if name in nested_names and name not in whitelist:
            ln = src[:cls_open + 1 + cm.start()].count('\n') + 1
            err('MainActivity 第 %d 行调用了只在内部类中声明的 %s()（CI: Unresolved reference）'
                % (ln, name))

    # --- 4. 内部类里裸调用同名方法 -> 无限递归自我投递 ---
    for name, o, c, body in nested:
        fns = set(re.findall(r'\bfun\s+(?:<[^>]*>\s*)?(\w+)\s*\(', body))
        for fn in fns:
            for cm2 in re.finditer(r'(?<![\w.$])' + re.escape(fn) + r'\s*\(', body):
                s = cm2.start()
                pre = body[max(0, s - 40):s]
                if re.search(r'fun\s+$', pre):
                    continue                      # 方法定义本身
                if re.search(r'this@\w+\.\s*$', pre):
                    continue                      # 已显式限定到外部类，正确写法
                ln = src[:cls_open + 1 + o + 1 + s].count('\n') + 1
                err('第 %d 行：内部类 %s 中裸调用同名方法 %s()，会解析到自身造成无限递归 '
                    '（应写 this@MainActivity.%s()）' % (ln, name, fn, fn))

    # --- 5. 字符串里裸写 $标识符 必须是本文件真实存在的变量 ---
    # 踩过：日志里写 "lat=$latitude"（其实应该 ${location.latitude} -> Unresolved reference: latitude）
    names = set()
    names |= set(re.findall(r'\b(?:val|var)\s+(\w+)', src))
    for pm in re.finditer(r'\bfun\s+(?:<[^>]*>\s*)?\w+\s*\(([^)]*)\)', src):
        names |= set(re.findall(r'(\w+)\s*:', pm.group(1)))
    names |= set(re.findall(r'\{\s*(\w+)\s*->', src))          # lambda 参数
    names |= set(re.findall(r'\bfor\s*\(\s*(\w+)\s+in', src))
    names |= set(re.findall(r'\bcatch\s*\(\s*(\w+)\s*:', src))
    names |= {'it', 'this'}
    attr_names = set(re.findall(r'\.\s*([A-Za-z_]\w*)', src))   # 文件里以 obj.xxx 出现过的属性名
    for im in re.finditer(r'(?<!\\)\$([A-Za-z_]\w*)', src):
        nm = im.group(1)
        if nm in names:
            continue
        if nm not in attr_names:
            continue        # 可能是 Activity/Context 的隐式属性（如 $packageName），不报以免误伤
        ln = src[:im.start()].count('\n') + 1
        err('第 %d 行字符串插值 $%s：%s 在文件里是某对象的属性，裸写会 Unresolved（应写 ${obj.%s}）'
            % (ln, nm, nm, nm))

    # --- 3. R.<type>.<name> 资源引用 ---
    res_names = {}
    if os.path.isdir(RES):
        for root, _dirs, files in os.walk(RES):
            typ = os.path.basename(root)
            for f in files:
                if not f.endswith('.xml'):
                    continue
                txt = io.open(os.path.join(root, f), encoding='utf-8', errors='replace').read()
                for rm in re.finditer(r'<(color|string|style|dimen|bool|integer|array|drawable|layout|mipmap)\s+name="([^"]+)"', txt):
                    res_names.setdefault(rm.group(1), set()).add(rm.group(2))
    for rm in re.finditer(r'\bR\.(\w+)\.(\w+)', src):
        typ, nm = rm.group(1), rm.group(2)
        if typ in ('layout', 'drawable', 'mipmap'):
            d = os.path.join(RES, typ)
            hit = os.path.exists(os.path.join(d, nm + '.xml')) or any(
                os.path.exists(os.path.join(d, nm + e)) for e in ('.png', '.webp', '.jpg'))
            if not hit:
                err('R.%s.%s 对应的资源文件不存在' % (typ, nm))
        elif typ in res_names:
            if nm not in res_names[typ]:
                err('R.%s.%s 未在 res 中定义（CI: Unresolved reference）' % (typ, nm))


def check_assets_synced():
    if not os.path.exists(ASSET):
        err('assets/index.html 不存在')
        return
    before = io.open(ASSET, 'rb').read()
    r = subprocess.run([sys.executable, os.path.join(BASE, 'tools', 'build.py')],
                       capture_output=True, text=True)
    if r.returncode != 0:
        err('build.py 执行失败: ' + (r.stderr or r.stdout)[-300:])
        return
    after = io.open(ASSET, 'rb').read()
    if before != after:
        err('assets/index.html 与 src/ 不同步（已重新生成，请 git add）')


def check_version_consistent():
    """JsBridge.version() 与 app/build.gradle 的 versionName 必须一致。"""
    gradle = os.path.join(BASE, 'app', 'build.gradle')
    if not (os.path.exists(gradle) and os.path.exists(KT)):
        return
    gt = io.open(gradle, encoding='utf-8').read()
    gm = re.search(r"versionName\s+['\"]([^'\"]+)['\"]", gt)
    kt = io.open(KT, encoding='utf-8').read()
    km = re.search(r'fun\s+version\(\)\s*:\s*String\s*=\s*"([^"]*)"', kt)
    if gm and km and gm.group(1) != km.group(1):
        err('版本号不一致：build.gradle=%s 但 JsBridge.version()=%s' % (gm.group(1), km.group(1)))


def main():
    only = sys.argv[1] if len(sys.argv) > 1 else None
    check_kotlin(only)
    if not only:
        check_assets_synced()
        check_version_consistent()
    if problems:
        print('PREFLIGHT: FAIL')
        for p in problems:
            print('  ! ' + p)
        return 1
    print('PREFLIGHT: PASS')
    return 0


if __name__ == '__main__':
    sys.exit(main())
