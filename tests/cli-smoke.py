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
    env = {k: os.environ[k] for k in ('PATH', 'HOME', 'TMPDIR') if k in os.environ}
    subprocess.run(['node', root / 'init.mjs'], cwd=work, check=True, env=env)
    demo = work / '.local/demo'
    demo.mkdir(mode=0o700)
    (work / '.local/keys.json').rename(demo / 'keys.json')
    (demo / '.xteam-mode').write_text('demo')
    keys = json.loads((demo / 'keys.json').read_text())
    env['XTEAM_MODE'] = 'demo'
    with socket.socket() as probe:
        probe.bind(('127.0.0.1', 0))
        port = str(probe.getsockname()[1])
    server = subprocess.Popen(['node', root / 'node_modules/next/dist/bin/next', 'start',
                               '-H', '127.0.0.1', '-p', port], cwd=work, env=env)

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
        # 移动项目（XT-408）：仅 TL/admin，直接生效并 version+1，负责人不变；开发者被拒
        moved = cli('tl', 'move', str(direct['id']), str(direct['version']), '服务端',
                    '--reason', '归属调整')
        assert (moved['spec']['project'], moved['version']) == ('服务端', direct['version'] + 1)
        assert moved['spec']['assignee'] == 'chen'
        assert moved['history'][-1]['kind'] == 'move_project'
        try:
            cli('chen', 'move', str(direct['id']), str(moved['version']), '移动端')
            raise AssertionError('开发者不应能移动项目')
        except subprocess.CalledProcessError:
            pass
        # 结构化进度上报（XT-204）：done/blocked 独立落库，服务端 latest_progress 可读
        claimed = cli('chen', 'claim', str(direct['id']),
                      str(moved['version']), '领取开发')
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
        sch_req_id = str(applied['schedule_requests'][-1]['id'])
        assert applied['schedule_requests'][-1]['status'] == 'pending'
        approved = cli('tl', 'schedule', 'approve', str(direct['id']),
                       str(applied['version']), '同意延期', '--request', sch_req_id)
        assert (approved['spec']['days'], approved['version']) == (3, applied['version'] + 1)
        assert approved['schedule_requests'][-1]['status'] == 'approved'
        assert cli('chen', 'schedule', 'list', str(direct['id']))['version'] == approved['version']
        # 普通进度上报不清除已有开放阻塞，传 --unblock 后才显式解除（XT-402 S06）
        kept = cli('chen', 'progress', str(direct['id']), str(approved['version']), '--next', '继续联调')
        assert kept['active_blocked']['blocked'] == '等待测试账号'
        cleared = cli('chen', 'progress', str(direct['id']), str(kept['version']), '账号已就绪', '--unblock')
        assert cleared['active_blocked'] is None
        # 技术方案（XT-205 + XT-402）：提交与批准只改方案状态，任务版本不变，评审绑定 --request
        design = cli('chen', 'design', 'submit', str(direct['id']),
                     str(cleared['version']), '方案：复用登录态')
        des_req_id = str(design['design_reviews'][-1]['id'])
        reviewed = cli('tl', 'design', 'approve', str(direct['id']),
                       str(design['version']), '--request', des_req_id)
        assert (reviewed['design_reviews'][-1]['status'],
                reviewed['version']) == ('approved', design['version'])
        # TL 日报（XT-305）：指定日期与时区，服务端原样回显
        daily = cli('tl', 'report', 'daily', '--date', '2027-01-04', '--tz-offset', '480')
        assert (daily['date'], daily['tz_offset']) == ('2027-01-04', 480)
        withdrawn = cli('tl', 'withdraw', str(task['id']), '0', '误派')
        assert withdrawn['status'] == 4 and withdrawn['version'] == 1
        assert cli('lin', 'list')['tasks'] == []
        assert cli('lin', 'get', str(task['id']))['history'][-1]['kind'] == 'withdraw'
        req = cli('tl', 'requirements', 'create', body=dict(spec, goal='独立验收'))
        rid = str(req['id'])
        batch = {'items': [dict(requirement=req['id'], project='移动端',
                                deliverable='独立验收', assignee='lin')]}
        preview = cli('tl', 'batches', 'preview', body=batch)
        assert not cli('tl', 'requirements', 'get', rid)['delivery']['items']
        cli('tl', 'batches', 'create', '--batch-key', preview['batch_key'],
            '--preview', preview['preview'], body=batch)
        tid = str(cli('tl', 'requirements', 'get', rid)['delivery']['items'][0]['id'])
        assert cli('lin', 'resume', 'T-' + tid)['status'] == 'matched'
        assert cli('lin', 'resume', '回跳')['status'] == 'matched'
        cli('tl', 'schedule', 'direct', tid, '0', '联调', '--due', '2027-01-06')
        cli('lin', 'claim', tid, '1', '领取')
        sub = cli('lin', 'submit', tid, '2', '提交', '--revision', 'v1', '--tests', '通过')
        sid = str(sub['submissions'][0]['id'])
        passed = cli('tl', 'pass', tid, str(sub['version']), '通过', '--submission', sid)
        cli('tl', 'accept', tid, str(passed['version']), '任务和需求均通过', '--submission', sid,
            '--complete-requirement', str(sub['spec']['requirementVersion']))
        assert cli('tl', 'requirements', 'get', rid)['stage'] == 'completed'
        print('CLI smoke OK')
    finally:
        server.terminate()
        server.wait()
