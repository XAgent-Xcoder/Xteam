"""Start the same build twice with synthetic identities and private temporary data."""
import base64
import hashlib
import hmac
import json
import os
from pathlib import Path
import secrets
import shutil
import socket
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
    env = dict(PATH=os.environ['PATH'], HOME=tmp, PORT=port, NEXT_TELEMETRY_DISABLED='1',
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
    print('Runtime isolation OK')
