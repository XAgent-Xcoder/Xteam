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
    for name in ('list', 'get', 'draft', 'show-draft', 'assign', 'create',
                 'withdraw', 'claim', 'progress', 'submit', 'pass', 'fail',
                 'accept', 'reject'):
        cmd = commands.add_parser(name)
        if name == 'list':
            cmd.add_argument('--summary', action='store_true',
                             help='返回轻量任务摘要（省略全量 history/progress_reports/submissions，降低 Token 消耗）')
        if name not in ('list', 'draft', 'create'):
            cmd.add_argument('id', type=int)
        if name in ('withdraw', 'claim', 'progress', 'submit', 'pass', 'fail',
                    'accept', 'reject'):
            cmd.add_argument('version', type=int)
        if name == 'progress':
            # 结构化进度（XT-204）：note 可缺省，字段名与服务端 progress 一致；
            # 至少提供 note 或一项结构化内容，缺内容由服务端校验并报 400
            cmd.add_argument('note', nargs='?', default=None,
                             help='自由备注；未提供时须带至少一项结构化参数')
            cmd.add_argument('--done', help='已完成事项')
            cmd.add_argument('--next', help='下一步计划')
            cmd.add_argument('--blocked', help='阻塞说明（开启或更新当前开放阻塞）')
            cmd.add_argument('--unblock', action='store_true',
                             help='显式解除当前开放中的阻塞；省略 --blocked 与 --unblock 时保留已有阻塞')
            cmd.add_argument('--eta', help='预期完成日期，格式 YYYY-MM-DD')
            cmd.add_argument('--risk', help='风险说明')
        elif name in ('withdraw', 'claim', 'submit', 'pass', 'fail', 'accept', 'reject'):
            cmd.add_argument('note')
        if name == 'accept':
            cmd.add_argument('--complete-requirement', type=int, help='单项合并验收，传执行需求版本')
        if name == 'submit':
            cmd.add_argument('--revision', required=True)
            cmd.add_argument('--tests', required=True)
            cmd.add_argument('--evidence', help='证据说明，可含文本与附件引用')
        if name in ('pass', 'fail', 'accept', 'reject'):
            cmd.add_argument('--submission', type=int,
                             help='审核对象提交编号，缺省取最新一轮')

    # XT-403：按身份读取工作台/我的工作/待我审核，以及跨宿主恢复任务
    commands.add_parser('workbench',
                        help='按本人身份读取工作台摘要（指标、我的工作、待审批/阻塞优先事项与交付中需求）')
    resume_cmd = commands.add_parser('resume',
                                     help='跨宿主恢复任务上下文（唯一匹配返回冻结基线/阻塞/打回缺口/下一步；多候选先区分）')
    resume_cmd.add_argument('query', nargs='?', default='',
                            help='任务编号（如 12 或 T-12）或标题/项目关键词；缺省查找本人当前进行中任务')

    # 草稿：不带子命令时仍列本人未派发草稿（旧用法）；edit/delete 对应
    # POST /api/drafts/{id} 与 DELETE /api/drafts/{id}，仅作者、仅未派发草稿
    drafts = commands.add_parser('drafts', help='草稿：列本人未派发草稿；edit 生成新版本，delete 删除')
    draft_sub = drafts.add_subparsers(dest='draft_action')
    draft_edit = draft_sub.add_parser('edit', help='编辑草稿生成新版本（仅作者、仅 draft 阶段）')
    draft_edit.add_argument('id', type=int)
    draft_edit.add_argument('--file', default='-', metavar='PATH',
                            help='新版字段 JSON 文件；- 表示从 stdin 读取（缺省）')
    draft_delete = draft_sub.add_parser('delete', help='删除草稿（仅作者、仅 draft 阶段）')
    draft_delete.add_argument('id', type=int)

    tokens = commands.add_parser('tokens', help='个人令牌（签发需已登录成员凭据）')
    sub = tokens.add_subparsers(dest='sub', required=True)
    issue = sub.add_parser('issue', help='签发个人令牌，明文只在本次响应出现一次')
    issue.add_argument('--purpose', help='用途标记，如 cli、agent')
    issue.add_argument('--expires-in', type=int, help='有效期秒数（60 秒至 30 天）')
    sub.add_parser('list', help='查看本人令牌（仅掩码前缀与状态）')
    revoke = sub.add_parser('revoke', help='撤销令牌，撤销立即生效')
    revoke.add_argument('id', type=int)

    dep = commands.add_parser('depend', help='TL 设置前置任务')
    dep.add_argument('id', type=int)
    dep.add_argument('version', type=int)
    dep.add_argument('upstream', type=int)
    requirements = commands.add_parser('requirements', help='需求创建、版本与发布')
    sub = requirements.add_subparsers(dest='sub', required=True)
    show = sub.add_parser('get', help='读取执行范围和验收记录')
    show.add_argument('id', type=int)
    complete = sub.add_parser('complete', help='TL 整体验收')
    complete.add_argument('id', type=int)
    complete.add_argument('version', type=int)
    complete.add_argument('scope', help='从需求详情读取的 delivery.scope')
    complete.add_argument('note')
    complete.add_argument('--accept-baselines', action='store_true', help='已核对并确认沿用不同执行版本')
    sub.add_parser('create', help='记录需求，stdin JSON 至少 goal')
    version = sub.add_parser('version', help='编辑当前版本生成新版本，旧版本只读保留')
    version.add_argument('id', type=int)
    publish = sub.add_parser('publish', help='派发并冻结当前版本号进任务快照')
    publish.add_argument('id', type=int)
    publish.add_argument('--deliverable',
                         help='交付项 ID（字符串）；同需求版本可按交付项拆成多个任务')
    publish.add_argument('--request-key',
                         help='请求幂等键；同键同内容重放原结果，同键不同内容返回 409；缺省不发送')
    rdel = sub.add_parser('delete', help='删除需求（仅 TL/admin；已认领任务需 --confirm 二次确认）')
    rdel.add_argument('id', type=int)
    rdel.add_argument('--confirm', action='store_true',
                      help='存在已认领/进行中/已完成任务时二次确认强制删除并通知开发')
    rdel.add_argument('--reason', help='删除原因（可选，随通知发给受影响开发）')

    batches = commands.add_parser('batches', help='批量派发（TL）')
    sub = batches.add_subparsers(dest='sub', required=True)
    create = sub.add_parser('create',
                            help='批量建单，stdin JSON 含 items 数组（1–100 项，每项可含 deliverable）')
    create.add_argument('--preview', help='已确认预览的摘要，须与原批次键配套')
    preview = sub.add_parser('preview', help='解析负责人、基线和验收内容，不写入')
    preview.add_argument('--batch-key')
    create.add_argument('--batch-key',
                        help='批量幂等键，语义等同请求幂等键 request_key；'
                             '缺省自动生成并打印，重试必须复用同一键')
    create.add_argument('--request-key',
                        help='请求幂等键别名，语义等同 --batch-key；'
                             '与 --batch-key 同时提供时必须一致')

    # 工期申请（XT-203）：申请只落申请记录不改任务（version 不变），
    # 仅 TL 审批通过才写回 days/due 并 version+1；字段名与服务端 schema 一致
    schedule = commands.add_parser('schedule', help='工期申请：申请、审批、驳回、撤回与查看')
    sub = schedule.add_subparsers(dest='sub', required=True)
    for name, help_text in [('apply', '负责人申请改期'), ('direct', 'TL 直接调整排期')]:
        apply_cmd = sub.add_parser(name, help=help_text)
        apply_cmd.add_argument('id', type=int)
        apply_cmd.add_argument('version', type=int)
        apply_cmd.add_argument('reason')
        apply_cmd.add_argument('--days', type=int, help='新估时天数，上限由服务端校验')
        apply_cmd.add_argument('--due', help='新截止日，格式 YYYY-MM-DD')
    for name, text in (('approve', 'TL 审批通过，须指定 --request 申请编号，写回 days/due 且 version+1'),
                       ('reject', 'TL 驳回指定 --request 申请，保留原日期')):
        cmd = sub.add_parser(name, help=text)
        cmd.add_argument('id', type=int)
        cmd.add_argument('version', type=int)
        cmd.add_argument('note', nargs='?', default=None)
        cmd.add_argument('--request', type=int, required=True,
                         help='要审批的工期申请编号（必填，防止误批撤回重提后的新申请）')
    cancel = sub.add_parser('cancel', help='申请人撤回待审批的申请')
    cancel.add_argument('id', type=int)
    cancel.add_argument('version', type=int)
    cancel.add_argument('--request', type=int,
                        help='要撤回的工期申请编号（可选）')
    listing = sub.add_parser('list', help='查看任务的工期申请记录（含前后值快照）')
    listing.add_argument('id', type=int)

    # 技术方案评审（XT-205 + XT-402）：提交、批准与退回都只改方案状态，任务 version 不变；评审须绑定 --request 方案编号
    design = commands.add_parser('design', help='技术方案评审：提交、批准、退回与查看')
    sub = design.add_subparsers(dest='sub', required=True)
    submit_cmd = sub.add_parser('submit', help='任务负责人在开发中提交技术方案')
    submit_cmd.add_argument('id', type=int)
    submit_cmd.add_argument('version', type=int)
    submit_cmd.add_argument('content')
    submit_cmd.add_argument('--requirement-version', type=int,
                            help='关联需求版本，缺省取任务快照引用的版本')
    submit_cmd.add_argument('--attachment', help='附件引用')
    for name, text in (('approve', 'TL 批准指定 --request 方案，只改方案状态'),
                       ('reject', 'TL 退回指定 --request 方案，任务保持开发中')):
        cmd = sub.add_parser(name, help=text)
        cmd.add_argument('id', type=int)
        cmd.add_argument('version', type=int)
        cmd.add_argument('note', nargs='?', default=None)
        cmd.add_argument('--request', type=int, required=True,
                         help='要评审的技术方案编号（必填，防止误批重提后的新方案）')
    listing = sub.add_parser('list', help='查看任务的技术方案记录（含 stale 过期标记）')
    listing.add_argument('id', type=int)

    # TL 日报（XT-305）：报告本体纯实时计算零写入；仅 --send 落一条通知
    #（按组织、日期、接收人幂等），因此不带 --send 按读取处理
    report = commands.add_parser('report', help='TL 日报（仅 TL）')
    sub = report.add_subparsers(dest='sub', required=True)
    daily = sub.add_parser('daily', help='按组织时区自然日汇总状态变化、阻塞、临期、延期、未更新与待审')
    daily.add_argument('--date', help='报告日，格式 YYYY-MM-DD，缺省为组织时区的昨日')
    daily.add_argument('--tz-offset', type=int, help='时区分钟偏移，缺省 480（UTC+8）')
    daily.add_argument('--send', action='store_true',
                       help='同时落一条待发送通知，按组织、日期、接收人幂等去重')
    daily.add_argument('--recipient', help='通知接收人，缺省本人；仅在 --send 时有效')

    # 项目治理：列表、查看、新建、编辑（改名/换人）、更新项目信息与删除（仅 TL/admin 可写）
    projects = commands.add_parser('projects', help='项目：列表、查看、新建、编辑、更新信息与删除')
    sub = projects.add_subparsers(dest='sub', required=True)
    sub.add_parser('list', help='列出本组织项目（含项目信息）')
    show = sub.add_parser('show', help='查看单个项目，按项目 ID 或名称')
    show.add_argument('project')
    pcreate = sub.add_parser('create', help='新建项目（仅 TL/admin）')
    pcreate.add_argument('name', help='项目名称（组织内唯一）')
    pcreate.add_argument('--owner', help='默认负责人成员 ID（可选）')
    pcreate.add_argument('--info', help='项目信息正文（可选）')
    pedit = sub.add_parser('edit', help='修改项目名称或默认负责人（仅 TL/admin）')
    pedit.add_argument('project', help='项目 ID 或名称')
    pedit.add_argument('--name', help='新项目名称')
    pedit.add_argument('--owner', help='新默认负责人成员 ID')
    pdel = sub.add_parser('delete', help='删除项目（仅 TL/admin；存在未完成任务时拒绝）')
    pdel.add_argument('project', help='项目 ID 或名称')
    update = sub.add_parser('update', help='更新项目信息，正文从 stdin 读取（纯文本）')
    update.add_argument('project', help='项目 ID 或名称')
    update.add_argument('version', type=int, help='当前 info_version（先 show 读取）')

    # 任务转接（交接）：TL/admin 发起直接生效；开发者发起须 TL/admin 审批
    transfer = commands.add_parser('transfer', help='任务转接（换开发）：发起/申请、审批、驳回、撤回与查看')
    sub = transfer.add_subparsers(dest='sub', required=True)
    tr_apply = sub.add_parser('apply', help='TL/admin 直接转接，或当前开发提交转接申请')
    tr_apply.add_argument('id', type=int)
    tr_apply.add_argument('version', type=int)
    tr_apply.add_argument('to_assignee', help='目标开发成员 ID')
    tr_apply.add_argument('reason', help='转接原因')
    for name, text in (('approve', 'TL/admin 批准指定 --request 转接申请并变更任务执行人'),
                       ('reject', 'TL/admin 驳回指定 --request 转接申请')):
        cmd = sub.add_parser(name, help=text)
        cmd.add_argument('id', type=int)
        cmd.add_argument('version', type=int)
        cmd.add_argument('note', nargs='?', default=None)
        cmd.add_argument('--request', type=int, required=True,
                         help='要审批的转接申请编号（必填，防止误批替换后的新申请）')
    tr_cancel = sub.add_parser('cancel', help='申请人撤回待审批的转接申请')
    tr_cancel.add_argument('id', type=int)
    tr_cancel.add_argument('version', type=int)
    tr_cancel.add_argument('--request', type=int,
                           help='要撤回的转接申请编号（可选）')
    tr_list = sub.add_parser('list', help='查看任务的转接申请记录')
    tr_list.add_argument('id', type=int)

    # 任务移动项目（XT-408）：仅 TL/admin，直接生效，不改负责人与排期
    move = commands.add_parser('move', help='移动任务所属项目（仅 TL/admin，直接生效，不改负责人与排期）')
    move.add_argument('id', type=int)
    move.add_argument('version', type=int, help='任务当前版本')
    move.add_argument('project', help='目标项目 ID 或名称（须已存在，不会自动新建）')
    move.add_argument('--reason', default=None, help='移动原因（可选）')

    # 外部通知渠道绑定（平台无关，如 telegram）
    channels = commands.add_parser('channels', help='外部通知渠道：查看已挂载插件与绑定地址')
    sub = channels.add_subparsers(dest='sub', required=True)
    sub.add_parser('list', help='列出已注册外部渠道及当前绑定')
    cbind = sub.add_parser('bind', help='绑定个人或组织默认外部通知地址')
    cbind.add_argument('channel', help='渠道标识，如 telegram')
    cbind.add_argument('address', help='目标地址（如 Telegram Chat ID）')
    cbind.add_argument('--org', action='store_true', help='绑定为组织默认群组地址（仅 TL/admin）')
    cbind.add_argument('--member', help='为指定成员绑定（仅 TL/admin）')
    cunbind = sub.add_parser('unbind', help='解绑个人或组织默认外部通知地址')
    cunbind.add_argument('channel', help='渠道标识，如 telegram')
    cunbind.add_argument('--org', action='store_true', help='解绑组织默认群组地址（仅 TL/admin）')
    cunbind.add_argument('--member', help='为指定成员解绑（仅 TL/admin）')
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
                raw = response.read()
                if not raw.strip():
                    # DELETE 等成功响应可无正文（如 204），不视为解析失败
                    return {}
                return json.loads(raw)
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
                   'action': args.action + (
                       (' ' + (getattr(args, 'sub', None) or getattr(args, 'draft_action', None)))
                       if (getattr(args, 'sub', None) or getattr(args, 'draft_action', None))
                       else ''),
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

    # 带请求幂等键的写操作：生成键（正文/参数已有则复用）后发送；瞬时不可达
    # 时用同一键重放一次，服务端按幂等返回原结果，避免超时重试产生重复任务
    def idempotent_write(method, path, body, readback_path, extra=None):
        body = dict(body or {})
        key = body.get('request_key') or (time.strftime('%Y-%m-%d-%H%M%S')
                                          + '-' + uuid.uuid4().hex[:8])
        body['request_key'] = key
        try:
            return call(method, path, body)
        except Unreachable as exc:
            try:
                result = call(method, path, body)
                print('首次请求未收到回执，已用同一 request_key 幂等重放成功',
                      file=sys.stderr)
                return result
            except Unreachable:
                payload = {
                    'unconfirmed': True,
                    'readback': None,
                    'request_key': key,
                    'hint': '请求超时或连接中断，且用同一 request_key 重放仍未收到回执。'
                            '请稍后手动回读确认；如需重试，请复用同一 request_key：'
                            f'{key}',
                }
                try:
                    payload['readback'] = readback(readback_path)
                except SystemExit:
                    payload['readback'] = None
                payload.update(extra or {})
                print(json.dumps(payload, ensure_ascii=False, indent=2))
                print('结果未确认：两次请求均未收到服务端回执', file=sys.stderr)
                raise SystemExit(3)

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

    def file_object(path):
        """按 --file 读取字段 JSON；- 表示 stdin，缺省与 stdin 行为一致。"""
        if path in (None, '-'):
            return stdin_object()
        try:
            with open(path, encoding='utf-8') as handle:
                obj = json.load(handle)
        except OSError as exc:
            parser.error(f'无法读取 {path}：{exc}')
        except ValueError:
            parser.error(f'{path} 不是合法 JSON')
        if not isinstance(obj, dict):
            parser.error(f'{path} 必须包含 JSON 对象')
        return obj

    def emit(result):
        print(json.dumps(result, ensure_ascii=False, indent=2))

    action = args.action
    if action == 'list':
        emit(call('GET', '/api/tasks/summary' if args.summary else '/api/tasks'))
    elif action == 'workbench':
        emit(call('GET', '/api/workbench'))
    elif action == 'resume':
        q = (args.query or '').strip()
        path = '/api/tasks/resume/' + urllib.parse.quote(q, safe='') if q else '/api/tasks/resume'
        emit(call('GET', path))
    elif action == 'drafts':
        if args.draft_action is None:
            emit(call('GET', '/api/drafts'))
        elif args.draft_action == 'edit':
            ident = str(check_id(args.id))
            emit(write('POST', f'/api/drafts/{ident}', file_object(args.file),
                       f'/api/drafts/{ident}',
                       {'hint': '请求超时或连接中断；编辑可能已生成新版本。'
                                '请核对回读的草稿版本与字段，已生效则勿重复提交；'
                                '编辑仅限作者且草稿未派发，已派发返回 409'}))
        else:
            ident = str(check_id(args.id))
            emit(write('DELETE', f'/api/drafts/{ident}', None, '/api/drafts',
                       {'hint': '请求超时或连接中断；删除可能已生效。'
                                '请核对回读草稿列表中是否仍有该编号，'
                                '已不存在则勿重复删除；仅作者可删除未派发草稿'}))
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
        emit(idempotent_write('POST', f'/api/drafts/{ident}/assign', stdin_object(),
                              f'/api/drafts/{ident}',
                              {'hint': '请求超时或连接中断；已用同一 request_key 重放仍未确认。'
                                       '请核对回读中 show-draft 的 task 字段，已派发则勿再次派发'}))
    elif action == 'create':
        emit(idempotent_write('POST', '/api/tasks', stdin_object(), '/api/tasks',
                              {'hint': '请求超时或连接中断；直接派发已带 request_key 幂等，'
                                       '请比对回读任务列表确认；如需重试请复用同一 request_key'}))
    elif action in ('withdraw', 'claim', 'progress'):
        ident = str(check_id(args.id))
        body = dict(version=args.version)
        if action == 'progress':
            # 结构化进度（XT-204 + XT-402 S06）：只携带实际提供的字段；
            # 未传 --blocked 与 --unblock 时保留任务当前开放阻塞，传 --unblock 显式解除
            if args.blocked is not None and args.unblock:
                parser.error('不能同时提供 --blocked 与 --unblock')
            for key in ('note', 'done', 'next', 'blocked', 'eta', 'risk'):
                value = getattr(args, key)
                if value is not None:
                    body[key] = value
            if args.unblock:
                body['unblock'] = True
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
    elif action in ('pass', 'fail', 'accept', 'reject'):
        # 初审（pass/fail）与最终验收（accept/reject）都由服务端判定权限：
        # 本客户端不猜测调用者身份，也没有角色参数；无权时服务端直接 403
        ident = str(check_id(args.id))
        body = dict(version=args.version, note=args.note)
        if action == 'accept' and args.complete_requirement is not None:
            body['complete_requirement'] = args.complete_requirement
        if args.submission is not None:
            if args.submission < 1:
                parser.error('提交编号必须为正整数')
            body['submission'] = args.submission
        emit(write('POST', f'/api/tasks/{ident}/{action}', body, f'/api/tasks/{ident}',
                   {'expected_version': args.version + 1}))
    elif action == 'schedule':
        ident = str(check_id(args.id))
        view_path = f'/api/tasks/{ident}'
        if args.sub == 'list':
            row = call('GET', view_path)
            if not isinstance(row, dict) or not isinstance(row.get('schedule_requests'), list):
                raise SystemExit('服务端未返回 schedule_requests，请确认服务端已支持工期申请')
            emit({'id': row.get('id'), 'version': row.get('version'),
                  'schedule_requests': row['schedule_requests']})
        elif args.sub in ('apply', 'direct'):
            if args.days is None and args.due is None:
                parser.error('请至少提供 --days 新估时或 --due 新截止日之一')
            body = dict(version=args.version, reason=args.reason)
            for key in ('days', 'due'):
                if getattr(args, key) is not None:
                    body[key] = getattr(args, key)
            if args.sub == 'direct':
                emit(write('POST', view_path + '/schedule/direct', body, view_path,
                           {'expected_version': args.version + 1}))
                return
            # 申请不改任务：version 不变，不能靠 version 判断是否已生效
            emit(write('POST', view_path + '/schedule', body, view_path,
                       {'hint': '请求超时或连接中断；申请可能已创建（任务 version 不变）。'
                                '请核对回读 schedule_requests 中是否已有本人 pending 申请，'
                                '已存在则勿重复提交（重复提交返回 409）'}))
        else:
            body = dict(version=args.version)
            req_id = getattr(args, 'request', None)
            if req_id is not None:
                if req_id < 1:
                    parser.error('申请编号 --request 必须为正整数')
                body['request'] = req_id
            if getattr(args, 'note', None) is not None:
                body['note'] = args.note
            req_hint = f'id={req_id} ' if req_id is not None else ''
            if args.sub == 'approve':
                extra = {'expected_version': args.version + 1,
                         'hint': '请求超时或连接中断；审批可能已生效。请核对回读 version 是否为 '
                                 f'expected_version 且 schedule_requests 中 {req_hint}该申请 status=approved'
                                 '（history 含 kind=schedule）；已生效则勿重复审批'}
            elif args.sub == 'reject':
                extra = {'hint': '请求超时或连接中断；驳回可能已生效（任务 version 不变）。'
                                 f'请核对回读 schedule_requests 中 {req_hint}该申请 status 是否为 rejected'
                                 '（history 含 kind=schedule_reject）；已生效则勿重复操作'}
            else:
                extra = {'hint': '请求超时或连接中断；撤回可能已生效（任务 version 不变）。'
                                 f'请核对回读 schedule_requests 中 {req_hint}该申请 status 是否为 cancelled'
                                 '（history 含 kind=schedule_cancel）；已撤回则勿重复操作'}
            emit(write('POST', view_path + '/schedule/' + args.sub, body, view_path, extra))
    elif action == 'design':
        ident = str(check_id(args.id))
        view_path = f'/api/tasks/{ident}'
        if args.sub == 'list':
            row = call('GET', view_path)
            if not isinstance(row, dict) or not isinstance(row.get('design_reviews'), list):
                raise SystemExit('服务端未返回 design_reviews，请确认服务端已支持技术方案评审')
            emit({'id': row.get('id'), 'version': row.get('version'),
                  'design_reviews': row['design_reviews']})
        elif args.sub == 'submit':
            body = dict(version=args.version, content=args.content)
            if args.requirement_version is not None:
                body['requirement_version'] = args.requirement_version
            if args.attachment:
                body['attachment'] = args.attachment
            emit(write('POST', view_path + '/design', body, view_path,
                       {'hint': '请求超时或连接中断；方案可能已提交（任务 version 不变）。'
                                '请核对回读 design_reviews 中是否已有本人 pending 方案，'
                                '已存在则勿重复提交（重复提交返回 409）'}))
        else:
            if args.request < 1:
                parser.error('方案编号 --request 必须为正整数')
            body = dict(version=args.version, request=args.request)
            if args.note is not None:
                body['note'] = args.note
            emit(write('POST', view_path + '/design/' + args.sub, body, view_path,
                       {'hint': '请求超时或连接中断；评审可能已生效（任务 version 不变）。'
                                f'请核对回读 design_reviews 中 id={args.request} 的 status 是否为 '
                                + ('approved' if args.sub == 'approve' else 'rejected')
                                + '（history 含 kind=design_' + args.sub + '）；'
                                '已生效则勿重复评审'}))
    elif action == 'report':
        if args.recipient is not None and not args.send:
            parser.error('--recipient 仅在 --send 时生效：请同时提供 --send 或去掉 --recipient')
        body = {}
        for key in ('date', 'tz_offset', 'recipient'):
            if getattr(args, key) is not None:
                body[key] = getattr(args, key)
        if not args.send:
            # 不带 --send 时报告纯实时计算、零写入：按读取处理，失败可直接重试
            emit(call('POST', '/api/reports/daily', body))
        else:
            body['send'] = True
            emit(write('POST', '/api/reports/daily', body, '/api/notifications',
                       {'hint': '请求超时或连接中断；日报通知可能已落库。请在回读 notifications 中'
                                '查找 event_kind=daily_report、recipient 与 payload.date 匹配的记录，'
                                '已有则勿重复发送；按相同参数重发是安全的：服务端按组织、日期与'
                                '接收人幂等去重，不会重复落通知（报告本体每次实时计算）'}))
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
    elif action == 'depend':
        path = f'/api/tasks/{check_id(args.id)}'
        emit(write('POST', path + '/dependencies',
                   dict(version=args.version, upstream=check_id(args.upstream)), path,
                   {'hint': '请核对任务依赖'}))
    elif action == 'requirements':
        if args.sub == 'get':
            emit(call('GET', f'/api/requirements/{check_id(args.id)}'))
        elif args.sub == 'complete':
            path = f'/api/requirements/{check_id(args.id)}'
            emit(write('POST', path + '/complete',
                       dict(version=args.version, scope=args.scope, note=args.note,
                            accept_baselines=args.accept_baselines), path,
                       {'hint': '请核对 acceptance_record，勿重复签字'}))
        elif args.sub == 'create':
            emit(write('POST', '/api/requirements', stdin_object(),
                       '/api/requirements',
                       {'hint': '需求创建无幂等键，请比对回读列表确认是否已创建，'
                                '确认未创建才可重发，避免重复需求'}))
        elif args.sub == 'delete':
            ident = str(check_id(args.id))
            body = {}
            if args.confirm:
                body['confirm'] = True
            if args.reason:
                body['reason'] = args.reason
            emit(write('DELETE', f'/api/requirements/{ident}', body,
                       '/api/requirements',
                       {'hint': '请求超时或连接中断；请核对回读需求列表确认是否已删除'}))
        else:
            ident = str(check_id(args.id))
            if args.sub == 'publish':
                # 服务端把 request_key 视为独立信封字段（不进入任务 spec），
                # deliverable 是任务字段；两者都只在显式提供时加入请求体。
                # 既有的 publish 仍要求从 stdin 传入字段（可传 {}）；只带新参数
                # 且 stdin 是终端时不读取，避免交互式调用被 stdin 阻塞。
                has_flag = bool(args.deliverable or args.request_key)
                if has_flag and sys.stdin.isatty():
                    body = {}
                else:
                    body = stdin_object(required=not has_flag) or {}
                key = {k: body.pop(k) for k in ('request_key',) if k in body}
                if args.deliverable:
                    body['deliverable'] = args.deliverable
                if args.request_key:
                    body['request_key'] = args.request_key
                elif key.get('request_key'):
                    # stdin 未带 --request-key 时保留其中的键（旧客户端风格）
                    body['request_key'] = key['request_key']
                hint = ('请核对回读中的版本历史与引用任务，确认本次发布是否已生效，'
                        '确认未生效才可重发；携带 request_key 时同键同内容重放原结果，'
                        '同键不同内容返回 409；未携带时按需求版本 + 交付项去重，'
                        '重复派发返回 409')
            else:
                body = stdin_object()
                hint = ('请核对回读中的版本历史，确认本次编辑是否已生成新版本，'
                        '确认未生效才可重发')
            emit(write('POST',
                       f'/api/requirements/{ident}/'
                       + {'version': 'versions'}.get(args.sub, args.sub),
                       body, f'/api/requirements/{ident}', {'hint': hint}))
    elif action == 'batches':
        body = stdin_object()
        items = body.get('items')
        if not isinstance(items, list):
            parser.error('请在 stdin JSON 提供 items 数组')
        if not 1 <= len(items) <= 100:
            parser.error('items 需为 1–100 项')
        if args.sub == 'preview':
            key = args.batch_key or body.get('batch_key') or uuid.uuid4().hex
            emit(call('POST', '/api/batches/preview', {'items': items, 'batch_key': key}))
            return
        if args.preview:
            body['preview'] = args.preview
        # batch_key 与 request_key 语义等同（批量沿用 batch_key）。两个参数
        # 同时给出且不一致时明确报错，避免把不同批次误当重试；仅正文含键
        # 时保持旧优先级（正文 batch_key 优先于正文 request_key）。
        if args.batch_key and args.request_key and args.batch_key != args.request_key:
            parser.error('--batch-key 与 --request-key 必须一致')
        key = (args.batch_key or args.request_key
               or body.get('batch_key') or body.get('request_key'))
        generated = not key
        if generated:
            key = time.strftime('%Y-%m-%d') + '-' + uuid.uuid4().hex[:8]
        payload = dict(body)
        payload.pop('request_key', None)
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
    elif action == 'projects':
        def find(rows, key):
            for row in rows if isinstance(rows, list) else []:
                if row.get('id') == key or row.get('name') == key:
                    return row
            raise SystemExit(f'未找到项目：{key}（可用 projects list 查看）')

        if args.sub == 'list':
            emit(call('GET', '/api/projects'))
        elif args.sub == 'show':
            emit(find(call('GET', '/api/projects'), args.project))
        elif args.sub == 'create':
            body = {'name': args.name}
            if args.owner:
                body['owner'] = args.owner
            if args.info:
                body['info'] = args.info
            emit(write('POST', '/api/projects/create', body, '/api/projects',
                       {'hint': '请求超时或连接中断；请核对回读项目列表确认是否已创建'}))
        elif args.sub == 'edit':
            if not args.name and not args.owner:
                parser.error('请至少提供 --name 或 --owner 之一')
            row = find(call('GET', '/api/projects'), args.project)
            body = {'id': row['id']}
            if args.name:
                body['name'] = args.name
            if args.owner:
                body['owner'] = args.owner
            emit(write('POST', '/api/projects', body, '/api/projects',
                       {'hint': '请求超时或连接中断；请核对回读项目列表确认修改是否已生效'}))
        elif args.sub == 'delete':
            row = find(call('GET', '/api/projects'), args.project)
            emit(write('POST', '/api/projects/delete', {'id': row['id']},
                       '/api/projects',
                       {'hint': '请求超时或连接中断；请核对回读项目列表确认是否已删除'}))
        else:
            if args.version < 0:
                parser.error('info_version 不能为负数')
            text = sys.stdin.read()
            if not text.strip():
                parser.error('请从标准输入传入项目信息正文')
            row = find(call('GET', '/api/projects'), args.project)
            emit(write('POST', '/api/projects',
                       {'id': row['id'], 'info': text.strip(),
                        'info_version': args.version},
                       '/api/projects',
                       {'expected_info_version': args.version + 1,
                        'hint': '请求超时或连接中断；请核对回读中该项目的 info_version '
                                '是否已变为 expected_info_version 且 info 为本次内容，'
                                '已生效则勿重复提交'}))
    elif action == 'transfer':
        ident = str(check_id(args.id))
        view_path = f'/api/tasks/{ident}'
        if args.sub == 'list':
            row = call('GET', view_path)
            emit({'id': row.get('id'), 'version': row.get('version'),
                  'transfer_requests': row.get('transfer_requests', [])})
        elif args.sub == 'apply':
            body = dict(version=args.version, to_assignee=args.to_assignee,
                        reason=args.reason)
            emit(write('POST', view_path + '/transfer', body, view_path,
                       {'hint': '请求超时或连接中断；TL/admin 发起可能已直接生效（version+1），'
                                '开发发起可能已落 pending 申请，请先回读确认再决定是否重试'}))
        else:
            body = dict(version=args.version)
            req_id = getattr(args, 'request', None)
            if req_id is not None:
                if req_id < 1:
                    parser.error('转接申请编号 --request 必须为正整数')
                body['request'] = req_id
            if getattr(args, 'note', None) is not None:
                body['note'] = args.note
            req_hint = f'（id={req_id}）' if req_id is not None else ''
            emit(write('POST', f'{view_path}/transfer/{args.sub}', body, view_path,
                       {'hint': f'请求超时或连接中断；请回读 transfer_requests{req_hint} 与任务 assignee/version 确认状态'}))
    elif action == 'move':
        ident = str(check_id(args.id))
        view_path = f'/api/tasks/{ident}'
        body = dict(version=args.version, project=args.project)
        if args.reason is not None:
            body['reason'] = args.reason
        emit(write('POST', view_path + '/move', body, view_path,
                   {'hint': '请求超时或连接中断；请回读任务 spec.project/projectId 与 version 确认是否已移动'}))
    elif action == 'channels':
        if args.sub == 'list':
            emit(call('GET', '/api/channels'))
        else:
            scope = 'org' if args.org else 'member'
            body = {'scope': scope, 'channel': args.channel,
                    'address': args.address if args.sub == 'bind' else None}
            if args.member:
                body['member'] = args.member
            emit(write('POST', '/api/channels/bindings', body, '/api/channels',
                       {'hint': '请求超时或连接中断；请回读 /api/channels 确认绑定状态'}))
    else:  # pragma: no cover - argparse 已限定子命令
        parser.error(f'未知命令 {action}')


if __name__ == '__main__':
    try:
        main()
    except Unreachable as exc:
        # 只剩读取类命令会走到这里；写操作的未确认路径已单独处理
        raise SystemExit(f'请求未送达（{exc}）：请检查网络与 XTEAM_BASE_URL。'
                         '读取操作可安全重试')
