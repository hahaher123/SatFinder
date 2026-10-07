# -*- coding: utf-8 -*-
"""通过 Chrome DevTools Protocol 连接手机 WebView，执行任意 JS 并读回结果。

用法：
    python tools/cdp.py "表达式"
依赖：adb 已在 PATH（脚本内用绝对路径），websocket-client。
"""
import json
import os
import re
import subprocess
import sys
import time

ADB = r"D:/工作/设备资料/公司自研产品/i-trunk/total/adb/adb.exe"
PKG = "com.kaka.satfinder"


def sh(*args):
    return subprocess.run([ADB] + list(args), capture_output=True, text=True).stdout


def find_socket():
    out = sh("shell", "cat /proc/net/unix")
    names = sorted(set(re.findall(r"webview_devtools_remote_\d+", out)))
    if not names:
        return None
    return names[0]


def main():
    expr = sys.argv[1] if len(sys.argv) > 1 else "1+1"
    sock = find_socket()
    if not sock:
        print("未找到 WebView 调试套接字（App 未运行或未开启调试）")
        return 1
    sh("forward", "tcp:9222", "localabstract:" + sock)

    import urllib.request
    op = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    for _ in range(10):
        try:
            data = json.loads(op.open("http://127.0.0.1:9222/json", timeout=5).read())
            break
        except Exception:
            time.sleep(0.5)
    else:
        print("无法连接 DevTools HTTP 端点")
        return 1

    pages = [p for p in data if p.get("type") == "page" and p.get("webSocketDebuggerUrl")]
    if not pages:
        print("没有可调试页面:", json.dumps(data)[:300])
        return 1
    ws_url = pages[0]["webSocketDebuggerUrl"]
    print("page:", pages[0].get("title"), pages[0].get("url"))

    import websocket
    ws = websocket.create_connection(ws_url, timeout=15,
                                     suppress_origin=True,
                                     http_proxy_host=None, http_proxy_port=None)
    def call(msg_id, method, params=None):
        ws.send(json.dumps({"id": msg_id, "method": method, "params": params or {}}))
        while True:
            m = json.loads(ws.recv())
            if m.get("id") == msg_id:
                return m

    print("--- Runtime.evaluate ---")
    r = call(1, "Runtime.evaluate", {
        "expression": expr, "returnByValue": True, "awaitPromise": False})
    res = r.get("result", {})
    if "exceptionDetails" in res:
        print("EXCEPTION:", json.dumps(res["exceptionDetails"])[:600])
    val = res.get("result", {}).get("value", res.get("result"))
    print(json.dumps(val, ensure_ascii=False, indent=2) if not isinstance(val, str) else val)
    ws.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
