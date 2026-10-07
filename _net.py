# -*- coding: utf-8 -*-
import os, ssl, urllib.request, json
print('env proxies:', {k:v for k,v in os.environ.items() if 'proxy' in k.lower()})
ctx = ssl.create_default_context(); ctx.check_hostname=False; ctx.verify_mode=ssl.CERT_NONE
for label, proxy in [('7890','http://127.0.0.1:7890'), ('52087','http://127.0.0.1:52087'), ('direct',None)]:
    try:
        h = urllib.request.ProxyHandler({} if proxy is None else {'http':proxy,'https':proxy})
        op = urllib.request.build_opener(h, urllib.request.HTTPSHandler(context=ctx))
        r = op.open('https://api.github.com/rate_limit', timeout=15)
        print('%-8s -> HTTP %s len=%d' % (label, r.status, len(r.read())))
    except Exception as e:
        print('%-8s -> ERR %s: %s' % (label, type(e).__name__, str(e)[:120]))
