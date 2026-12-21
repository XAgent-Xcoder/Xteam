"""Isolated 0.1 contract replay. Run after pnpm build with port 3100 free."""
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile
import time
from urllib.request import Request, urlopen

root = Path(__file__).resolve().parents[1]
script = root / 'skills/xteam/scripts/team.py'
if not __debug__:
    raise SystemExit('Run without -O')
with socket.socket() as probe:
    probe.bind(('127.0.0.1', 3100))
with tempfile.TemporaryDirectory() as tmp:
    work = Path(tmp)
    (work / 'node_modules').symlink_to(root / 'node_modules')
    shutil.copytree(root / '.next', work / '.next', ignore=shutil.ignore_patterns('cache'))
    env = {k: os.environ[k] for k in ('PATH', 'HOME', 'TMPDIR') if k in os.environ}
    subprocess.run(['node', root / 'init.mjs'], cwd=work, check=True, env=env)
    demo = work / '.local/demo'
    demo.mkdir(mode=0o700)
    (work / '.local/keys.json').rename(demo / 'keys.json')
    (demo / '.xteam-mode').write_text('demo')
    keys = json.loads((demo / 'keys.json').read_text())
    env['XTEAM_MODE'] = 'demo'
    server = subprocess.Popen(['node', root / 'node_modules/next/dist/bin/next',
                               'start', '-H', '127.0.0.1', '-p', '3100'], cwd=work, env=env)
    def call(role, *args, body=None, error=None):
        assert server.poll() is None
        p = subprocess.run(['python3', script, *map(str,args)], capture_output=True,
                           cwd=work, env={**env,'XTEAM_TOKEN':keys[role]},
                           input=None if body is None else json.dumps(body).encode(), timeout=25)
        if error:
            assert p.returncode and f'HTTP {error} '.encode() in p.stderr, (args,error)
            return
        assert not p.returncode, (args,p.stderr)
        return json.loads(p.stdout)

    def review(kind, v):
        req = Request(f'http://127.0.0.1:3100/api/tasks/{i}/{kind}',
                      json.dumps(dict(version=v,note='模拟独立审核 A2')).encode(),
                      {'Authorization':'Bearer '+keys['review'],'Content-Type':'application/json'})
        with urlopen(req, timeout=5) as r:
            return json.load(r)

    try:
        for _ in range(100):
            assert server.poll() is None
            try:
                with socket.create_connection(('127.0.0.1',3100),timeout=.1):
                    break
            except OSError:
                time.sleep(.1)
        else:
            raise RuntimeError('service unavailable')
        spec=json.loads((root/'skills/xteam/references/planning.md').read_text().split('```json')[1].split('```')[0])
        assert call('tl','list')['me']['role']=='tl'
        d=call('tl','draft',body={'goal':spec['goal'],'project':spec['project']})['id']
        assert call('tl','drafts')[0]['id']==d
        assert not call('lin','list')['tasks']
        call('lin','show-draft',d,error=403)
        call('tl','assign',d,body={'days':4},error=400)
        t=call('tl','assign',d,body=spec)
        i=t['id']
        assert t['version']==0 and t['spec']['assignee']=='lin'
        call('tl','assign',d,body=spec,error=409)
        assert call('tl','show-draft',d)['task']==i
        assert len(call('tl','list')['tasks'])==1
        call('chen','get',i,error=404)
        call('chen','claim',i,0,'代领',error=404)
        call('lin','claim',i,0,'本人领取')
        call('lin','claim',i,0,'旧版本',error=409)
        assert call('lin','progress',i,1,'A1 已验证')['version']==2
        def submit(v,revision):
            return call('lin','submit',i,v,'模拟交付','--revision',revision,'--tests','模拟回归')
        assert submit(2,'r1')['status']==2
        call('tl','accept',i,3,'提前完成',error=409)
        assert review('fail',3)['returns']==1
        assert submit(4,'r2')['approved']==0
        assert review('pass',5)['status']==2
        assert call('tl','reject',i,6,'A2 未满足')['returns']==2
        assert submit(7,'r3')['approved']==0
        call('tl','accept',i,8,'复用旧审核',error=409)
        review('pass',8)
        done=call('tl','accept',i,9,'A1-A3 已复验')
        assert (done['stage'],done['returns'],done['version'],len(done['history']))==('已完成',2,10,11)
        call('lin','progress',i,10,'追加',error=409)
        assert call('tl','create',body=dict(spec,assignee='chen'))['spec']['assignee']=='chen'
        print('Xteam Skill contract OK')
    finally:
        server.terminate()
        server.wait(timeout=10)
