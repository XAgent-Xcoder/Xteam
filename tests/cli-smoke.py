"""Run against an isolated local production build on a dedicated loopback port."""
import json
import os
import shutil
import socket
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
    with socket.socket() as probe:
        probe.bind(('127.0.0.1', 0))
        port = str(probe.getsockname()[1])
    server = subprocess.Popen(['node', root / 'node_modules/next/dist/bin/next', 'start',
                               '-H', '127.0.0.1', '-p', port], cwd=work)

    def cli(role, *args, body=None):
        return json.loads(subprocess.check_output(
            ['python3', root / 'skills/xteam/scripts/team.py', *args],
            input=json.dumps(body).encode(), env={**os.environ, 'XTEAM_TOKEN': keys[role],
                'XTEAM_BASE_URL': 'http://127.0.0.1:' + port}))

    try:
        time.sleep(1)
        assert server.poll() is None
        assert cli('tl', 'list')['tasks'] == []
        draft = cli('tl', 'draft', body={'goal': '登录回跳', 'project': '移动端'})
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
        # 工期申请（XT-203）：申请不改版本，TL 审批通过才写回 days 且 version+1
        applied = cli('chen', 'schedule', 'apply', str(direct['id']),
                      str(progress['version']), '联调环境排队', '--days', '3')
        assert applied['version'] == progress['version']
        assert applied['schedule_requests'][-1]['status'] == 'pending'
        approved = cli('tl', 'schedule', 'approve', str(direct['id']),
                       str(applied['version']), '同意延期')
        assert (approved['spec']['days'], approved['version']) == (3, applied['version'] + 1)
        assert approved['schedule_requests'][-1]['status'] == 'approved'
        assert cli('chen', 'schedule', 'list', str(direct['id']))['version'] == approved['version']
        # 技术方案（XT-205）：提交与批准只改方案状态，任务版本不变
        design = cli('chen', 'design', 'submit', str(direct['id']),
                     str(approved['version']), '方案：复用登录态')
        reviewed = cli('tl', 'design', 'approve', str(direct['id']), str(design['version']))
        assert (reviewed['design_reviews'][-1]['status'],
                reviewed['version']) == ('approved', design['version'])
        # TL 日报（XT-305）：指定日期与时区，服务端原样回显
        daily = cli('tl', 'report', 'daily', '--date', '2027-01-04', '--tz-offset', '480')
        assert (daily['date'], daily['tz_offset']) == ('2027-01-04', 480)
        withdrawn = cli('tl', 'withdraw', str(task['id']), '0', '误派')
        assert withdrawn['status'] == 4 and withdrawn['version'] == 1
        assert cli('lin', 'list')['tasks'] == []
        assert cli('lin', 'get', str(task['id']))['history'][-1]['kind'] == 'withdraw'
        print('CLI smoke OK')
    finally:
        server.terminate()
        server.wait()
