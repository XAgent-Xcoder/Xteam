"""Start the same build twice with synthetic identities and private temporary data."""
import base64
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import threading
from http.server import HTTPServer, BaseHTTPRequestHandler
import secrets
import shutil
import socket
import sqlite3
from socketserver import StreamRequestHandler, TCPServer
import subprocess
import tempfile
import time
from contextlib import contextmanager
from urllib.error import HTTPError, URLError
from urllib.request import Request, build_opener, ProxyHandler

root = Path(__file__).resolve().parents[1]
launcher = ['node', root / 'scripts/start.mjs']
http = build_opener(ProxyHandler({}))


def login(email, provider="google"):
    def encode(raw):
        return base64.urlsafe_b64encode(raw).rstrip(b'=')

    claims = dict(app_metadata=dict(provider=provider), sub=email, email=email, aud='authenticated', role='authenticated',
                  exp=int(time.time()) + 600, iss=env['SUPABASE_URL'] + '/auth/v1')
    body = encode(b'{"alg":"HS256"}') + b'.' + encode(json.dumps(claims).encode())
    signature = hmac.digest(env['SUPABASE_JWT_SECRET'].encode(), body, hashlib.sha256)
    return (body + b'.' + encode(signature)).decode()


class MailSink(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        message = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        mail[message['to'][0]] = message['html']
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b'{"id":"test"}')


class SmtpSink(StreamRequestHandler):
    def handle(self):
        self.wfile.write(b'220 localhost ready\r\n')
        while line := self.rfile.readline():
            verb = line.split()[0].upper()
            if verb == b'QUIT':
                self.wfile.write(b'221 bye\r\n')
                return
            if verb == b'DATA':
                self.wfile.write(b'354 send message\r\n')
                self.server.body = b''
                while part := self.rfile.readline():
                    if part == b'.\r\n':
                        break
                    self.server.body += part
            self.wfile.write(b'250 localhost\r\n')


def email_login(address):
    link = re.search(r'#/\w+-password\?token=([0-9a-f]+)', mail[address])
    assert link
    password = secrets.token_hex(18)
    api('set-password', data=dict(token=link[1], password=password))
    return password_login(address, password)


def password_login(address, password):
    request = Request(base + '/api/auth/core/sign-in/email',
                      json.dumps(dict(email=address, password=password)).encode(),
                      {'Content-Type': 'application/json', 'Origin': env['BETTER_AUTH_URL']})
    with http.open(request, timeout=5) as res:
        return next(c.split(';')[0] for c in res.headers.get_all('Set-Cookie')
                    if c.startswith('__Secure-better-auth.session_token='))


def api(path, token='', data=None, status=200, **headers):
    if token:
        headers['Authorization'] = 'Bearer ' + token
    headers['Content-Type'] = 'application/json'
    req = Request(base + '/api/' + path, None if data is None else json.dumps(data).encode(), headers)
    try:
        response = http.open(req, timeout=5)
    except HTTPError as error:
        response = error
    with response:
        assert response.status == status, (path, response.status, status)
        return json.load(response)


def refused(**changes):
    result = subprocess.run(launcher + ['production', 'start'], cwd=work,
                            env={**env, **changes}, timeout=10, capture_output=True)
    assert result.returncode != 0 and b'[Xteam]' in result.stderr


@contextmanager
def serve(mode):
    server = subprocess.Popen(launcher + [mode, 'start'], env=env, cwd=work)
    try:
        for _ in range(100):
            assert server.poll() is None
            try:
                cfg = api('auth/config')
                break
            except URLError:
                time.sleep(.1)
        else:
            raise TimeoutError(mode)
        yield cfg
    finally:
        server.terminate()
        server.wait(timeout=12)


with tempfile.TemporaryDirectory() as tmp:
    work = Path(tmp) / 'app'
    work.mkdir()
    (work / 'node_modules').symlink_to(root / 'node_modules')
    shutil.copytree(root / '.next', work / '.next', ignore=shutil.ignore_patterns('cache'))
    with socket.socket() as probe:
        probe.bind(('127.0.0.1', 0))
        port = str(probe.getsockname()[1])
    base = 'http://127.0.0.1:' + port
    owner = 'owner@example.invalid'
    storage = Path(tmp) / 'live'
    env = dict(PATH=os.environ['PATH'], HOME=tmp, PORT=port, NEXT_TELEMETRY_DISABLED='1', XTEAM_CALENDAR_SYNC='0',
               SUPABASE_URL='https://test.example.invalid',
               SUPABASE_ANON_KEY='sb_publishable_' + secrets.token_hex(16),
               SUPABASE_JWT_SECRET=secrets.token_hex(32), XTEAM_OWNER_EMAIL=owner,
               XTEAM_ORG_NAME='Isolated team', XTEAM_DATA_DIR=str(storage))
    refused(SUPABASE_JWT_SECRET='')
    refused(XTEAM_MODE='demo')
    refused(XTEAM_DATA_DIR=str(work / '.local/demo'))
    refused(SUPABASE_ANON_KEY='sb_secret_invalid')
    assert not storage.exists()
    with serve('demo') as cfg:
        assert cfg == dict(mode='demo', url='', anonKey='')
        api('auth/demo', data=dict(role='tl'), status=403)
        api('tasks', status=403, Host='public.example.invalid')
        demo = api('auth/demo', data=dict(role='tl'), **{'x-xteam-demo': '1'})['token']
        assert len(api('tasks', demo)['tasks']) == 18
        assert not storage.exists()
    with serve('demo'):
        assert len(api('tasks', demo)['tasks']) == 18
    with serve('production') as cfg:
        assert cfg == dict(mode='supabase', url=env['SUPABASE_URL'], anonKey=env['SUPABASE_ANON_KEY'])
        api('auth/demo', data=dict(role='tl'), status=404, **{'x-xteam-demo': '1'})
        api('tasks', demo, status=401)
        api('tasks', status=401, Cookie='better-auth.session_token=fake')
        api('register', data={}, status=404)
        api('tasks', login(owner, 'email'), status=401)
        tl = login(owner)
        board = api('tasks', tl)
        assert board['me']['id'] == 'owner' and not board['tasks']
        email = 'dev@example.invalid'
        member = login(email)
        api('tasks', member, status=403)
        invite = dict(email=email, name='Developer', roles=['dev'], org='team')
        code = api('invitations', tl, invite)['invitation']
        api('invitations/accept', tl, dict(token=code), 403)
        api('invitations/accept', member, dict(token=code))
        api('invitations', tl, invite, 409)
        token = api('tokens', member, {})['token']
        assert api('workbench', token)['me']['roles'] == ['dev']
    refused(SUPABASE_URL='https://other.example.invalid')
    refused(XTEAM_OWNER_EMAIL='other@example.invalid')
    with serve('production'):
        assert api('workbench', token)['me']['roles'] == ['dev']
    assert not (storage / 'keys.json').exists()
    (storage / 'workflow.db').rename(storage / 'backup.db')
    refused()
    (storage / '.xteam-mode').write_text('demo')
    refused()
    refused(XTEAM_DATA_DIR=str(tmp))
    # No Supabase variables or real email credentials in the production email profile.
    env = {k: v for k, v in env.items() if not k.startswith('SUPABASE_')}
    env.update(XTEAM_DATA_DIR=str(Path(tmp) / 'email'), BETTER_AUTH_SECRET=secrets.token_hex(32),
               BETTER_AUTH_URL='https://team.example.invalid')
    refused()
    mail = {}
    with HTTPServer(('127.0.0.1', 0), MailSink) as resend:
        threading.Thread(target=resend.serve_forever, daemon=True).start()
        env.update(RESEND_API_KEY='mock', RESEND_API_ENDPOINT=f'http://127.0.0.1:{resend.server_port}/emails')
        refused(BETTER_AUTH_SECRET='')
        refused(BETTER_AUTH_URL='http://team.example.invalid')
        with serve('production') as cfg:
            assert cfg == dict(mode='email', url='', anonKey='')
            api('outbox', status=404)
            api('tasks', demo, status=401)
            api('forgot-password', data=dict(email=owner))
            cookie = email_login(owner)
            me = api('tasks', Cookie=cookie)['me']
            assert me['id'] == 'owner' and me['org'] == 'team'
            api('invite', data=dict(email=email), Cookie=cookie)
            dev = email_login(email)
            assert api('tasks', Cookie=dev)['me']['roles'] == ['dev']
            api('register', data=dict(email='other@example.invalid', name='Other'))
            pending = api('requests', Cookie=cookie)[0]
            api('decide', data=dict(email=pending['email'], requestedAt=pending['created'],
                                    approve=True), Cookie=cookie)
            assert pending['email'] in mail
            api('auth/logout', data={}, Cookie=cookie)
            api('tasks', Cookie=cookie, status=401)
        legacy = Path(tmp) / 'legacy'
        legacy.mkdir(mode=0o700)
        (legacy / '.local').mkdir(mode=0o700)
        old_key = secrets.token_hex(32)
        legacy_password = secrets.token_hex(18)
        (legacy / '.local/keys.json').write_text(json.dumps({'tl': old_key}))
        fixture = subprocess.run(['node', '--input-type=module', '-e', '''
          const base = process.env.XTEAM_TEST_ROOT;
          const {dispatch} = await import(base + '/lib/workflow.ts');
          const {store} = await import(base + '/lib/store.ts');
          const {handleTokens} = await import(base + '/lib/auth.ts');
          const {provisionUser,setCredential,_resetAuthForTest} = await import(base + '/lib/betterauth.ts');
          const call = (path, body) => dispatch(path.split('/'), body ? 'POST' : 'GET', process.env.TEST_KEY, body);
          const {id: requirement} = call('requirements', {goal:'Legacy requirement',project:'移动端'});
          const {id: attachment} = call(`requirements/${requirement}/attachments`, {name:'legacy.txt',data:'bGVnYWN5IGF0dGFjaG1lbnQ='});
          const {id: task} = call('tasks', {title:'Legacy task', goal:'Carry data', acceptance:'Keep history', project:'移动端', assignee:'lin', priority:'P1', difficulty:'中等', days:1, due:'2027-01-01'});
          const {token} = handleTokens(['tokens'], 'POST', process.env.TEST_KEY, {});
          const email = process.env.XTEAM_OWNER_EMAIL;
          const userId = await provisionUser({email,name:'Legacy owner'});
          await setCredential({userId,password:process.env.TEST_PASSWORD});
          const db = store();
          db.prepare("UPDATE members SET email=?, auth_user_id=? WHERE id='tl'").run(email,userId);
          db.prepare('DELETE FROM task_orgs WHERE task=?').run(task);
          db.close();
          _resetAuthForTest();
          console.log(JSON.stringify({requirement,attachment,task,token}));
        '''], cwd=legacy, env={**env, 'NODE_ENV': 'test', 'XTEAM_TEST_ROOT': str(root),
                              'TEST_KEY': old_key, 'TEST_PASSWORD': legacy_password},
             capture_output=True, text=True, timeout=15)
        assert fixture.returncode == 0, fixture.stderr
        fixture = json.loads(fixture.stdout)
        adopted = Path(tmp) / 'adopted'
        adopted.mkdir(mode=0o700)
        with sqlite3.connect(legacy / '.local/workflow.db') as original, sqlite3.connect(adopted / 'workflow.db') as backup:
            original.backup(backup)
        shutil.copytree(legacy / '.local/attachments', adopted / 'attachments')
        (adopted / '.xteam-local-snapshot').write_text('local\n')
        fresh_email_storage = env['XTEAM_DATA_DIR']
        env['XTEAM_DATA_DIR'] = str(adopted)
        refused()
        attach_file = adopted / 'attachments/demo' / fixture['attachment']
        attach_file.rename(legacy / 'temporary-attachment')
        command = launcher + ['production', 'adopt']
        incomplete = subprocess.run(command, cwd=work, env=env, capture_output=True, timeout=10)
        assert incomplete.returncode and '快照附件' in incomplete.stderr.decode()
        assert not (adopted / '.xteam-mode').exists()
        (legacy / 'temporary-attachment').rename(attach_file)
        subprocess.run(command, cwd=work, env=env, check=True, timeout=10)
        assert not (legacy / '.local/.xteam-mode').exists()
        with serve('production') as cfg:
            assert cfg['mode'] == 'email'
            cookie = password_login(owner, legacy_password)
            me = api('tasks', Cookie=cookie)['me']
            assert me['id'] == 'tl' and me['org'] == 'demo'
            api('tasks', old_key, status=401)
            task = api(f'tasks/{fixture["task"]}', fixture['token'])
            assert task['history'] and task['spec']['title'] == 'Legacy task'
            req = Request(base + f'/api/attachments/{fixture["attachment"]}', headers={'Cookie': cookie})
            with http.open(req, timeout=5) as res:
                assert res.read() == b'legacy attachment'
            api('members/remove', data=dict(org='demo', member='tl'), Cookie=cookie, status=403)
            api('invite', data=dict(email='new@example.invalid'), Cookie=cookie)
            newcomer = email_login('new@example.invalid')
            assert api('tasks', Cookie=newcomer)['me']['org'] == 'demo'
        with serve('production'):
            assert api('tasks', fixture['token'])['me']['id'] == 'tl'
        env['XTEAM_DATA_DIR'] = fresh_email_storage
        resend.shutdown()
    del env['RESEND_API_KEY'], env['RESEND_API_ENDPOINT']
    with TCPServer(('127.0.0.1', 0), SmtpSink) as smtp:
        threading.Thread(target=smtp.serve_forever, daemon=True).start()
        config = Path(tmp) / 'mail.json'
        config.write_text(json.dumps({'host': '127.0.0.1', 'port': smtp.server_address[1],
                                      'from': 'team@example.invalid'}))
        env['XTEAM_SMTP_FILE'] = str(config)
        with serve('production') as cfg:
            assert cfg['mode'] == 'email'
            api('forgot-password', data=dict(email=owner))
            assert b'To: owner@example.invalid' in smtp.body
        smtp.shutdown()
    print('Runtime isolation OK')
