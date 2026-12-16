"""Xteam 命令行客户端。结构化输入从 stdin 读取，凭据仅来自环境变量。

服务地址由 XTEAM_BASE_URL 配置（缺省为本机演示 http://127.0.0.1:3100）：
HTTPS 地址直接使用；明文 http 的远程地址拒绝发送凭据，本机回环地址豁免。
写操作超时或连接中断时不假定失败：先回读确认是否已生效，再报告结果。
"""
import argparse
import json
import os
import socket
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid

DEFAULT_BASE = 'http://127.0.0.1:3100'
LOCAL_HOSTS = {'127.0.0.1', 'localhost', '::1'}
DEFAULT_TIMEOUT = 20.0


class Unreachable(Exception):
    """网络层失败，未收到服务端回执。"""


# 凭据只发给 XTEAM_BASE_URL 指定的服务端：不走环境或系统代理，避免 Bearer 外泄
OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def resolve_base(parser):
    raw = (os.getenv('XTEAM_BASE_URL') or DEFAULT_BASE).strip().rstrip('/')
    parsed = urllib.parse.urlparse(raw)
    if parsed.scheme not in ('http', 'https') or not parsed.hostname:
        parser.error('XTEAM_BASE_URL 必须是完整的 http(s)://主机[:端口] 地址')
    if parsed.username or parsed.password:
        parser.error('XTEAM_BASE_URL 不得内嵌用户名或密码')
    if parsed.scheme == 'http' and parsed.hostname not in LOCAL_HOSTS:
        parser.error('拒绝向明文 http 远程地址发送凭据（'
                     + parsed.scheme + '://' + parsed.hostname + '）。'
                     '远程接入请改用可信 HTTPS 地址；本机演示地址'
                     '（127.0.0.1、localhost、::1）不受限制')
    return raw


def build_parser():
    parser = argparse.ArgumentParser(prog='team.py', description='Xteam 命令行客户端')
    commands = parser.add_subparsers(dest='action', required=True)
    for name in ('list', 'get', 'draft', 'drafts', 'show-draft', 'assign', 'create',
                 'claim', 'progress', 'submit', 'accept', 'reject'):
        cmd = commands.add_parser(name)
        if name not in ('list', 'draft', 'drafts', 'create'):
            cmd.add_argument('id', type=int)
        if name in ('claim', 'progress', 'submit', 'accept', 'reject'):
            cmd.add_argument('version', type=int)
        if name == 'progress':
            # 结构化进度（XT-204）：note 可缺省，字段名与服务端 progress 一致；
            # 至少提供 note 或一项结构化内容，缺内容由服务端校验并报 400
            cmd.add_argument('note', nargs='?', default=None,
                             help='自由备注；未提供时须带至少一项结构化参数')
            cmd.add_argument('--done', help='已完成事项')
            cmd.add_argument('--next', help='下一步计划')
            cmd.add_argument('--blocked', help='阻塞说明')
            cmd.add_argument('--eta', help='预期完成日期，格式 YYYY-MM-DD')
            cmd.add_argument('--risk', help='风险说明')
        elif name in ('claim', 'submit', 'accept', 'reject'):
            cmd.add_argument('note')
        if name == 'submit':
            cmd.add_argument('--revision', required=True)
            cmd.add_argument('--tests', required=True)
            cmd.add_argument('--evidence', help='证据说明，可含文本与附件引用')
        if name in ('accept', 'reject'):
            cmd.add_argument('--submission', type=int,
                             help='审核对象提交编号，缺省取最新一轮')

    tokens = commands.add_parser('tokens', help='个人令牌（签发需已登录成员凭据）')
    sub = tokens.add_subparsers(dest='sub', required=True)
    issue = sub.add_parser('issue', help='签发个人令牌，明文只在本次响应出现一次')
    issue.add_argument('--purpose', help='用途标记，如 cli、agent')
    issue.add_argument('--expires-in', type=int, help='有效期秒数（60 秒至 30 天）')
    sub.add_parser('list', help='查看本人令牌（仅掩码前缀与状态）')
    revoke = sub.add_parser('revoke', help='撤销令牌，撤销立即生效')
    revoke.add_argument('id', type=int)

    requirements = commands.add_parser('requirements', help='需求创建、版本与发布')
    sub = requirements.add_subparsers(dest='sub', required=True)
    sub.add_parser('create', help='记录需求，stdin JSON 至少 goal')
    version = sub.add_parser('version', help='编辑当前版本生成新版本，旧版本只读保留')
    version.add_argument('id', type=int)
    publish = sub.add_parser('publish', help='派发并冻结当前版本号进任务快照')
    publish.add_argument('id', type=int)

    batches = commands.add_parser('batches', help='批量派发（TL）')
    sub = batches.add_subparsers(dest='sub', required=True)
    create = sub.add_parser('create', help='批量建单，stdin JSON 含 items 数组（1–100 项）')
    create.add_argument('--batch-key',
                        help='幂等键；缺省自动生成并打印，重试必须复用同一键')
    return parser


def main(argv=None):
    parser = build_parser()
    args = parser.parse_args(argv)
    base = resolve_base(parser)
    token = os.getenv('XTEAM_TOKEN') or os.getenv('TEAM_TOKEN')
    if not token:
        parser.error('请先在环境变量 XTEAM_TOKEN 配置本人凭据')
    try:
        timeout = float(os.getenv('XTEAM_TIMEOUT') or DEFAULT_TIMEOUT)
    except ValueError:
        parser.error('XTEAM_TIMEOUT 必须为秒数')
    if timeout <= 0:
        parser.error('XTEAM_TIMEOUT 必须为正数')

    def check_id(value):
        if value < 1:
            parser.error('编号必须为正整数')
        return value

    def call(method, path, body=None):
        data = None if body is None else json.dumps(body).encode()
        req = urllib.request.Request(base + path, data, {
            'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token},
            method=method)
        try:
            with OPENER.open(req, timeout=timeout) as response:
                return json.load(response)
        except urllib.error.HTTPError as exc:
            raise SystemExit(f'HTTP {exc.code} {exc.read().decode()}')
        except ValueError:
            raise Unreachable('服务返回了无法解析的内容')
        except (urllib.error.URLError, TimeoutError, socket.timeout, OSError) as exc:
            raise Unreachable(str(getattr(exc, 'reason', None) or exc))

    def readback(path):
        try:
            return call('GET', path)
        except Unreachable:
            raise SystemExit('回读失败：连接仍不可用，操作结果未知。'
                             '请稍后手动查询确认，不要盲目重试')

    def confirm(readback_path, extra=None):
        payload = {'unconfirmed': True,
                   'action': args.action + ((' ' + args.sub) if getattr(args, 'sub', None) else ''),
                   'readback': readback(readback_path)}
        payload.update(extra or {})
        payload.setdefault('hint', '请求超时或连接中断，未收到服务端回执；以上为回读结果。'
                                   '请核对操作是否已生效（如 version 与 history），'
                                   '确认未生效才可重试')
        print(json.dumps(payload, ensure_ascii=False, indent=2))
        print('结果未确认：未收到服务端回执，已回读当前状态', file=sys.stderr)
        raise SystemExit(3)

    def write(method, path, body, readback_path, extra=None):
        try:
            return call(method, path, body)
        except Unreachable:
            confirm(readback_path, extra)

    def stdin_object(required=True):
        text = sys.stdin.read().strip()
        if not text:
            if required:
                parser.error('请从标准输入传入 JSON 对象')
            return None
        try:
            obj = json.loads(text)
        except ValueError:
            parser.error('请从标准输入传入 JSON 对象')
        if not isinstance(obj, dict):
            parser.error('输入必须为 JSON 对象')
        return obj

    def emit(result):
        print(json.dumps(result, ensure_ascii=False, indent=2))

    action = args.action
    if action == 'list':
        emit(call('GET', '/api/tasks'))
    elif action == 'drafts':
        emit(call('GET', '/api/drafts'))
    elif action == 'get':
        emit(call('GET', '/api/tasks/' + str(check_id(args.id))))
    elif action == 'show-draft':
        emit(call('GET', '/api/drafts/' + str(check_id(args.id))))
    elif action == 'draft':
        emit(write('POST', '/api/drafts', stdin_object(), '/api/drafts',
                   {'hint': '请求超时或连接中断；草稿可能已创建，请核对回读列表，'
                            '确认未创建才可重发，避免产生重复草稿'}))
    elif action == 'assign':
        ident = str(check_id(args.id))
        emit(write('POST', f'/api/drafts/{ident}/assign', stdin_object(),
                   f'/api/drafts/{ident}',
                   {'hint': '请求超时或连接中断；请核对回读中 show-draft 的 task 字段'
                            '确认是否已派发，已派发则勿再次派发'}))
    elif action == 'create':
        emit(write('POST', '/api/tasks', stdin_object(), '/api/tasks',
                   {'hint': '请求超时或连接中断；直接派发无幂等键，请比对回读任务列表'
                            '确认是否已建单，确认未建单才可重发'}))
    elif action in ('claim', 'progress'):
        ident = str(check_id(args.id))
        body = dict(version=args.version)
        if action == 'progress':
            # 结构化进度（XT-204）：只携带实际提供的字段，未提供的结构化字段
            # 保持缺席（服务端落 null）；仅 note 用法与旧客户端完全一致
            for key in ('note', 'done', 'next', 'blocked', 'eta', 'risk'):
                value = getattr(args, key)
                if value is not None:
                    body[key] = value
        else:
            body['note'] = args.note
        emit(write('POST', f'/api/tasks/{ident}/{action}',
                   body, f'/api/tasks/{ident}',
                   {'expected_version': args.version + 1}))
    elif action == 'submit':
        ident = str(check_id(args.id))
        body = dict(version=args.version, note=args.note,
                    revision=args.revision, tests=args.tests)
        if args.evidence:
            body['evidence'] = args.evidence
        emit(write('POST', f'/api/tasks/{ident}/submit', body, f'/api/tasks/{ident}',
                   {'expected_version': args.version + 1}))
    elif action in ('accept', 'reject'):
        ident = str(check_id(args.id))
        body = dict(version=args.version, note=args.note)
        if args.submission is not None:
            if args.submission < 1:
                parser.error('提交编号必须为正整数')
            body['submission'] = args.submission
        emit(write('POST', f'/api/tasks/{ident}/{action}', body, f'/api/tasks/{ident}',
                   {'expected_version': args.version + 1}))
    elif action == 'tokens':
        if args.sub == 'issue':
            body = stdin_object(required=False) or {}
            if args.purpose:
                body['purpose'] = args.purpose
            if args.expires_in is not None:
                body['expires_in'] = args.expires_in
            emit(write('POST', '/api/tokens', body, '/api/tokens',
                       {'hint': '令牌明文只在签发回执出现一次：若签发实际已生效而明文丢失，'
                                '该令牌无法找回，请在回读列表核对新令牌，'
                                '多余的用 tokens revoke 撤销后重新签发'}))
        elif args.sub == 'list':
            emit(call('GET', '/api/tokens'))
        else:
            emit(write('POST', '/api/tokens/revoke', {'id': check_id(args.id)},
                       '/api/tokens',
                       {'hint': '请核对回读列表中目标令牌是否已变为撤销/失效状态'}))
    elif action == 'requirements':
        if args.sub == 'create':
            emit(write('POST', '/api/requirements', stdin_object(),
                       '/api/requirements',
                       {'hint': '需求创建无幂等键，请比对回读列表确认是否已创建，'
                                '确认未创建才可重发，避免重复需求'}))
        else:
            ident = str(check_id(args.id))
            emit(write('POST', f'/api/requirements/{ident}/{args.sub}',
                       stdin_object(), f'/api/requirements/{ident}',
                       {'hint': '请核对回读中的版本历史与引用任务，'
                                '确认本次' + ('编辑' if args.sub == 'version' else '发布')
                                + '是否已生效，确认未生效才可重发'}))
    elif action == 'batches':
        body = stdin_object()
        items = body.get('items')
        if not isinstance(items, list):
            parser.error('请在 stdin JSON 提供 items 数组')
        if not 1 <= len(items) <= 100:
            parser.error('items 需为 1–100 项')
        key = args.batch_key or body.get('batch_key')
        generated = not key
        if generated:
            key = time.strftime('%Y-%m-%d') + '-' + uuid.uuid4().hex[:8]
        payload = dict(body)
        payload['batch_key'] = key
        if generated:
            print(f'batch_key={key}', file=sys.stderr)
            print(f'重试或核对请复用同一幂等键：--batch-key {key}', file=sys.stderr)
        try:
            emit(call('POST', '/api/batches', payload))
        except Unreachable as exc:
            try:
                result = call('POST', '/api/batches', payload)
                print('首次请求未收到回执，已用同一 batch_key 幂等重放成功', file=sys.stderr)
                emit(result)
            except Unreachable:
                print(json.dumps({
                    'unconfirmed': True, 'action': 'batches create',
                    'batch_key': key, 'error': str(exc),
                    'hint': '批量派发带 batch_key 幂等键，结果未知。'
                            '确认后可用同一 batch_key 安全重试，不会重复建单：'
                            f'--batch-key {key}'}, ensure_ascii=False, indent=2),
                    file=sys.stderr)
                print('结果未确认：两次请求均未收到服务端回执', file=sys.stderr)
                raise SystemExit(3)
    else:  # pragma: no cover - argparse 已限定子命令
        parser.error(f'未知命令 {action}')


if __name__ == '__main__':
    try:
        main()
    except Unreachable as exc:
        # 只剩读取类命令会走到这里；写操作的未确认路径已单独处理
        raise SystemExit(f'请求未送达（{exc}）：请检查网络与 XTEAM_BASE_URL。'
                         '读取操作可安全重试')
