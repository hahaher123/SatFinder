# -*- coding: utf-8 -*-
import io, json, re, subprocess
GCM = r'C:\Users\admin\.workbuddy\binaries\PortableGit\versions\1.2.0\mingw64\bin\git-credential-manager.exe'
PROXY = 'http://127.0.0.1:7890'
REPO = 'hahaher123/SatFinder'
out = subprocess.run([GCM,'get'], input='protocol=https\nhost=github.com\n\n', capture_output=True, text=True).stdout
TOK = [l[9:] for l in out.splitlines() if l.startswith('password=')][0]
def curl(u, extra=None):
    a = ['curl','-sS','-m','90','--ssl-no-revoke','-x',PROXY,
         '-H','Authorization: Bearer '+TOK,'-H','Accept: application/vnd.github+json']
    if extra: a += extra
    return subprocess.run(a+[u], capture_output=True, text=True)
rid = json.loads(curl('https://api.github.com/repos/%s/actions/runs?per_page=1'%REPO).stdout)['workflow_runs'][0]['id']
jobs = json.loads(curl('https://api.github.com/repos/%s/actions/runs/%d/jobs'%(REPO,rid)).stdout)['jobs']
print('run_id =', rid, ' jobs =', [(j['name'], j['conclusion']) for j in jobs])
for j in jobs:
    if j['conclusion'] == 'success': continue
    u = 'https://api.github.com/repos/%s/actions/jobs/%d/logs'%(REPO,j['id'])
    r = curl(u, ['-o','_tmp.bin','-w','%{redirect_url}'])
    loc = r.stdout.strip()
    print('job %s -> redirect len=%d' % (j['name'], len(loc)))
    if not loc:
        print('  no redirect; body:', io.open('_tmp.bin','rb').read()[:200]); continue
    subprocess.run(['curl','-sSL','-m','120','--ssl-no-revoke','-x',PROXY,'-o','_joblog.txt',loc], capture_output=True)
    txt = io.open('_joblog.txt', encoding='utf-8', errors='replace').read()
    print('  log bytes =', len(txt))
    for l in txt.splitlines():
        s = re.sub(r'^\S+Z ', '', l)
        if re.search(r'(^e: |error:|Unresolved|overrides nothing|Overrides nothing|\.kt:\d+)', s):
            print('  ' + s[:300])
