# -*- coding: utf-8 -*-
"""查询 GitHub Actions 最近一次运行状态，并在失败时打印编译错误明细。

用法：python tools/ci.py [wait_seconds]
"""
import io, json, os, subprocess, sys, time

GCM = r'C:\Users\admin\.workbuddy\binaries\PortableGit\versions\1.2.0\mingw64\bin\git-credential-manager.exe'
PROXY = 'http://127.0.0.1:7890'
REPO = 'hahaher123/SatFinder'
BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def token():
    out = subprocess.run([GCM, 'get'], input='protocol=https\nhost=github.com\n\n',
                         capture_output=True, text=True).stdout
    for line in out.splitlines():
        if line.startswith('password='):
            return line[9:]
    raise SystemExit('no credential')


def curl(url, out=None, extra=None):
    args = ['curl', '-sL', '-m', '60', '--ssl-no-revoke', '-x', PROXY,
            '-H', 'Authorization: Bearer ' + TOK,
            '-H', 'Accept: application/vnd.github+json', url]
    if extra:
        args += extra
    if out:
        args += ['-o', out]
    return subprocess.run(args, capture_output=True, text=True)


def main():
    global TOK
    TOK = token()
    wait = int(sys.argv[1]) if len(sys.argv) > 1 else 0
    deadline = time.time() + wait
    run = None
    while True:
        curl('https://api.github.com/repos/%s/actions/runs?per_page=1' % REPO, '_ci_runs.json')
        d = json.load(io.open(os.path.join(BASE, '_ci_runs.json'), encoding='utf-8'))
        run = d['workflow_runs'][0]
        if run['status'] == 'completed' or time.time() > deadline:
            break
        print('[%s] %s ... %s' % (run['run_number'], run['name'], run['status']))
        time.sleep(30)
    os.remove(os.path.join(BASE, '_ci_runs.json'))
    print('[%s] %s | %s | %s' % (run['run_number'], run['name'], run['status'], run['conclusion']))
    print('run: ' + run['html_url'])

    if run['conclusion'] != 'success':
        curl('https://api.github.com/repos/%s/actions/runs/%d/jobs' % (REPO, run['id']), '_ci_jobs.json')
        jobs = json.load(io.open(os.path.join(BASE, '_ci_jobs.json'), encoding='utf-8'))
        os.remove(os.path.join(BASE, '_ci_jobs.json'))
        for j in jobs['jobs']:
            for s in j['steps']:
                if s['conclusion'] == 'failure':
                    print('  失败步骤: %s' % s['name'])
            if j['conclusion'] != 'success':
                lp = os.path.join(BASE, '_ci_log.txt')
                curl('https://api.github.com/repos/%s/actions/jobs/%d/logs' % (REPO, j['id']), lp)
                txt = io.open(lp, encoding='utf-8', errors='replace').read()
                os.remove(lp)
                keep = [l for l in txt.splitlines()
                        if l.strip().startswith('e:') or 'error:' in l or 'FAILED' in l
                        or 'What went wrong' in l or 'Execution failed' in l]
                seen = set()
                for l in keep:
                    key = l[24:] if len(l) > 24 else l
                    if key in seen:
                        continue
                    seen.add(key)
                    print('  ' + l[:300])
        return 1

    # 成功：列出产物
    arts = json.loads(curl('https://api.github.com/repos/%s/actions/runs/%d/artifacts'
                           % (REPO, run['id'])).stdout or '{}')
    for a in arts.get('artifacts', []):
        print('  artifact: %s (%.1f MB) id=%s' % (a['name'], a['size_in_bytes'] / 1048576.0, a['id']))
    return 0


if __name__ == '__main__':
    sys.exit(main())
