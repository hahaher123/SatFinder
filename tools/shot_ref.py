# -*- coding: utf-8 -*-
"""运行参考程序并抓取主窗口截图（仅用于 UI 参考，抓完立即结束进程）。"""
import ctypes, subprocess, sys, time, os, zlib, struct
from ctypes import wintypes

EXE = sys.argv[1]
OUT = sys.argv[2]
WAIT = float(sys.argv[3]) if len(sys.argv) > 3 else 4.0

user32 = ctypes.WinDLL('user32', use_last_error=True)
gdi32 = ctypes.WinDLL('gdi32', use_last_error=True)
kernel32 = ctypes.WinDLL('kernel32', use_last_error=True)

EnumWindowsProc = ctypes.WINFUNCTYPE(ctypes.c_bool, wintypes.HWND, wintypes.LPARAM)


def find_windows(pid):
    res = []

    def cb(hwnd, lParam):
        p = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(p))
        if p.value == pid and user32.IsWindowVisible(hwnd):
            n = user32.GetWindowTextLengthW(hwnd)
            buf = ctypes.create_unicode_buffer(n + 1)
            user32.GetWindowTextW(hwnd, buf, n + 1)
            r = wintypes.RECT()
            user32.GetWindowRect(hwnd, ctypes.byref(r))
            res.append((hwnd, buf.value, r.right - r.left, r.bottom - r.top))
        return True
    user32.EnumWindows(EnumWindowsProc(cb), 0)
    return res


def grab(hwnd, path):
    r = wintypes.RECT()
    if hasattr(user32, 'GetWindowRect'):
        user32.GetWindowRect(hwnd, ctypes.byref(r))
    w, h = r.right - r.left, r.bottom - r.top
    hdc = user32.GetWindowDC(hwnd)
    mem = gdi32.CreateCompatibleDC(hdc)
    bmp = gdi32.CreateCompatibleBitmap(hdc, w, h)
    gdi32.SelectObject(mem, bmp)
    # PrintWindow: PW_RENDERFULLCONTENT = 0x2
    user32.PrintWindow(hwnd, mem, 0x2)
    bi = struct.pack('<IiiHHIIiiII', 40, w, -h, 1, 32, 0, 0, 0, 0, 0, 0)
    size = w * h * 4
    buf = ctypes.create_string_buffer(size)
    gdi32.GetDIBits(mem, bmp, 0, h, buf, ctypes.byref(struct.unpack('<40s', bi)[0] and
                                                       ctypes.cast(ctypes.create_string_buffer(bi, 40),
                                                                   ctypes.POINTER(wintypes.BYTE * 40)).contents), 0)
    write_png(path, w, h, buf.raw)
    gdi32.DeleteObject(bmp)
    gdi32.DeleteDC(mem)
    user32.ReleaseDC(hwnd, hdc)


def write_png(path, w, h, raw_bgra):
    rows = []
    for y in range(h):
        row = bytearray()
        row.append(0)
        start = y * w * 4
        for x in range(w):
            i = start + x * 4
            b, g, r = raw_bgra[i], raw_bgra[i + 1], raw_bgra[i + 2]
            row += bytes((r, g, b))
        rows.append(bytes(row))
    data = b''.join(rows)

    def chunk(tag, payload):
        c = struct.pack('>I', len(payload)) + tag + payload
        return c + struct.pack('>I', zlib.crc32(tag + payload) & 0xffffffff)
    png = b'\x89PNG\r\n\x1a\n'
    png += chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0))
    png += chunk(b'IDAT', zlib.compress(data, 6))
    png += chunk(b'IEND', b'')
    with open(path, 'wb') as f:
        f.write(png)


proc = subprocess.Popen([EXE])
try:
    time.sleep(WAIT)
    wins = find_windows(proc.pid)
    print('windows:', [(t, w, hh) for _, t, w, hh in wins])
    if wins:
        # 取面积最大的窗口
        hwnd, title, w, h = max(wins, key=lambda x: x[2] * x[3])
        grab(hwnd, OUT)
        print('saved %s (%dx%d) title=%s' % (OUT, w, h, title))
    else:
        print('no visible window found')
finally:
    proc.terminate()
    try:
        proc.wait(timeout=5)
    except Exception:
        proc.kill()
