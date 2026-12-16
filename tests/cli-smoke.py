"""Run against an isolated local production build with port 3100 free."""
import json
import os
import shutil
import subprocess
import tempfile
import time
from pathlib import Path

root = Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory() as directory:
    work = Path(directory)
    (work / 'node_modules').symlink_to(root / 'node_modules')
    shutil.copytree(root / '.next', work / '.next', ignore=shutil.ignore_patterns('cache'))
    subprocess.run(['node', root / 'init.mjs'], cwd=work, check=True)
    keys = json.loads((work / '.local/keys.json').read_text())
    server = subprocess.Popen(['node', root / 'node_modules/next/dist/bin/next', 'start',
                               '-H', '127.0.0.1', '-p', '3100'], cwd=work)

    def cli(role, *args, body=None):
        return json.loads(subprocess.check_output(
            ['python3', root / 'skills/xteam/scripts/team.py', *args],
            input=json.dumps(body).encode(), env={**os.environ, 'XTEAM_TOKEN': keys[role]}))

    try:
        time.sleep(1)
        assert server.poll() is None
        assert cli('tl', 'list')['tasks'] == []
        draft = cli('tl', 'draft', body={'goal': '登录回跳'})
        ident = str(draft['id'])
        assert cli('tl', 'drafts')[0]['id'] == draft['id']
        spec = dict(title='回跳', acceptance='返回原页面', project='移动端',
                    priority='P1', difficulty='中等', days=2, due='2027-01-05')
        task = cli('tl', 'assign', ident, body=spec)
        assert cli('tl', 'show-draft', ident)['task'] == task['id']
        assert cli('lin', 'list')['tasks'][0]['id'] == task['id']
        assert cli('chen', 'list')['tasks'] == []
        direct = cli('tl', 'create', body=dict(spec, goal='测试', assignee='chen'))
        assert direct['spec']['assignee'] == 'chen'
        # 结构化进度上报（XT-204）：done/blocked 独立落库，服务端 latest_progress 可读
        claimed = cli('chen', 'claim', str(direct['id']),
                      str(direct['version']), '领取开发')
        assert claimed['status'] == 1
        progress = cli('chen', 'progress', str(direct['id']),
                       str(claimed['version']),
                       '--done', '完成开发', '--blocked', '等待测试账号')
        latest = progress['latest_progress']
        assert latest['done'] == '完成开发'
        assert latest['blocked'] == '等待测试账号'
        assert latest['note'] is None
        print('CLI smoke OK')
    finally:
        server.terminate()
        server.wait()
