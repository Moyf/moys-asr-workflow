"""Read a GitHub PR tracker and write local draft files; never publish."""

import argparse
import hashlib
import html
import json
import re
import subprocess
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import mkdtemp

FIELDS = ('number,title,state,baseRefName,headRefOid,isDraft,mergeable,'
          'mergeStateStatus,reviewDecision,statusCheckRollup,mergedAt,mergeCommit')
LIMIT = 1000
BEGIN = '<!-- pr-tracker:begin -->'
END = '<!-- pr-tracker:end -->'
MANUAL_LAYOUT = '<!-- pr-tracker:manual-layout -->'
META = re.compile(r'^<!-- pr-tracker:v1 (.+) -->(?=\r?$)', re.M)
LEGACY = re.compile(r'^(?:### (?:\[)?#|\|\s*(?:\[)?#)([1-9]\d*)\b', re.M)
ARCHIVE = re.compile(r'^## (?:📦 )?已合并 PR 归档\s*$', re.M)
ARCHIVED_PR = re.compile(r'^#### (?:\[)?#([1-9]\d*)\b', re.M)
GATES = ('Change acceptance', 'Ruff check')
ADVISORY = ('Advisory Windows', 'Targeted auxiliary tests', 'Auxiliary inspection')


def gh(*args):
    result = subprocess.run(
        ['gh', *args], check=True, capture_output=True, encoding='utf-8', timeout=60,
    )
    return json.loads(result.stdout)


def instant(value):
    if re.fullmatch(r'\d{4}-\d{2}-\d{2}', value):
        value += 'T00:00:00+00:00'
    parsed = datetime.fromisoformat(value)
    if parsed.tzinfo is None:
        raise ValueError('日期时间须带时区，例如 2026-11-23T08:00:00+08:00')
    return parsed.astimezone(timezone.utc)


def target(repo, issue):
    if not re.fullmatch(r'[A-Za-z0-9-]+/[A-Za-z0-9_.-]+', repo) or repo.split('/')[1] in ('.', '..'):
        raise ValueError('--repo 须为 OWNER/REPO')
    match = re.fullmatch(r'https://github\.com/([^/]+/[^/]+)/issues/([1-9]\d*)/?', issue, re.I)
    if match:
        if match[1].casefold() != repo.casefold():
            raise ValueError('Issue URL 与 --repo 不属于同一仓库')
        return int(match[2])
    if not re.fullmatch(r'[1-9]\d*', issue):
        raise ValueError('--issue 须为正整数或 GitHub Issue URL')
    return int(issue)


def baseline(body, repo, issue):
    if BEGIN not in body and END not in body and not META.search(body):
        return {str(n): None for n in LEGACY.findall(body)}, None, None
    if body.count(BEGIN) != 1 or body.count(END) != 1:
        raise ValueError('正文的 pr-tracker 区块不完整或重复')
    start, end = body.index(BEGIN), body.index(END) + len(END)
    matches = META.findall(body[start:end])
    if len(matches) != 1 or len(META.findall(body)) != 1:
        raise ValueError('正文缺少唯一的 pr-tracker 基线')
    data = json.loads(matches[0])
    if (data['repo'].casefold(), data['issue']) != (repo.casefold(), issue):
        raise ValueError('正文基线属于另一个 Issue；不要复制旧 Issue 的机器区块')
    opened = data['open']
    if not isinstance(opened, dict) or any(
        not re.fullmatch(r'[1-9]\d*', n) or not isinstance(s, dict) for n, s in opened.items()
    ):
        raise ValueError('正文的开放 PR 基线格式错误')
    return opened, instant(data['at']), (start, end)


def api(repo, path, *options):
    return gh('api', '--hostname', 'github.com', '--method', 'GET', f'repos/{repo}/{path}', *options)


def listed(repo, state, *options):
    results = gh('pr', 'list', '--repo', f'github.com/{repo}', '--state', state,
                 '--limit', str(LIMIT), '--json', FIELDS, *options)
    if len(results) >= LIMIT:
        raise ValueError(f'{state} PR 查询达到上限，拒绝生成不完整预览')
    return {str(pr['number']): pr for pr in results}


def collect(repo, old, since):
    opened = listed(repo, 'open')
    if any(pr['state'] != 'OPEN' for pr in opened.values()):
        raise ValueError('采集过程中开放列表发生变化，请重跑')
    missing = sorted(old.keys() - opened.keys(), key=int)

    def lookup(number):
        return gh('pr', 'view', number, '--repo', f'github.com/{repo}', '--json', FIELDS)

    with ThreadPoolExecutor(max_workers=4) as pool:
        moved = dict(zip(missing, pool.map(lookup, missing), strict=True))
    if any(pr['state'] not in ('CLOSED', 'MERGED') for pr in moved.values()):
        raise ValueError('采集过程中有 PR 重开或状态未确定，请重跑')
    merged = {n: pr for n, pr in moved.items() if pr['state'] == 'MERGED'}
    if since is not None:
        for n, pr in listed(repo, 'merged', '--search', f'merged:>={since.date()}').items():
            if pr['state'] != 'MERGED' or not pr['mergedAt']:
                raise ValueError(f'近期合并查询返回不一致：PR {n}，请重跑')
            if instant(pr['mergedAt']) >= since:
                if n in opened or (n in moved and moved[n]['state'] != 'MERGED'):
                    raise ValueError(f'采集过程中 PR {n} 状态发生变化，请重跑')
                merged[n] = pr
    return opened, moved, merged


def checks(pr):
    return sorted([
        [c.get('name') or c.get('context') or '未命名检查',
         c.get('conclusion') or c.get('state') or c.get('status') or 'UNKNOWN']
        for c in pr['statusCheckRollup']
    ])


def state(pr):
    return {
        '目标': pr['baseRefName'], 'head': pr['headRefOid'], '草稿': pr['isDraft'],
        '冲突': pr['mergeable'], '合并状态': pr['mergeStateStatus'],
        '评审状态': pr['reviewDecision'], 'CI': checks(pr),
    }


def cell(text):
    # Remote titles and check names are data, not Markdown or instructions.
    return re.sub(
        r'([\\`*_\[\]~#|!])', r'\\\1',
        html.escape(' '.join(str(text).split()), quote=False),
    ).replace('@', '&#64;')


def ci_text(items):
    sections = []
    for name in GATES:
        values = [result for key, result in items if key == name]
        sections.append(f'{name}: {"/".join(values) if values else "缺报"}')
    advisory = [f'{name}: {result}' for name, result in items if name.startswith(ADVISORY)]
    other = [f'{name}: {result}' for name, result in items
             if name not in GATES and not name.startswith(ADVISORY)
             and result not in {'SUCCESS', 'SKIPPED', 'NEUTRAL'}]
    return '；'.join(sections + advisory + other)


def metadata_line(data):
    metadata = json.dumps(data, ensure_ascii=False, separators=(',', ':')).replace('-', r'\u002d')
    return f'<!-- pr-tracker:v1 {metadata} -->'


def issue_draft(body, span, data, opened, archive_url):
    if span:
        start, end = span
        block = body[start:end]
        if MANUAL_LAYOUT in block.splitlines():
            block = META.sub(lambda _: metadata_line(data), block)
            return body[:start] + block + body[end:]
    lines = [BEGIN, metadata_line(data), '## 当前开放 PR', '',
             f"快照：{data['at']}；共 {len(opened)} 条。下表是远端状态，不是合并批准。"]
    if archive_url:
        lines.append(f'[已合并归档]({archive_url})')
    lines += ['', '| PR | 目标 | head | 状态 | CI |', '| --- | --- | --- | --- | --- |']
    for n, pr in sorted(opened.items(), key=lambda item: (item[1]['baseRefName'], int(item[0]))):
        s = data['open'][n]
        disposition = ', '.join(filter(None, ('Draft' if s['草稿'] else '', s['冲突'],
                                               s['合并状态'], s['评审状态'])))
        url = f"https://github.com/{data['repo']}/pull/{n}"
        lines.append(f"| [#{n}]({url}) {cell(pr['title'])} | {cell(s['目标'])} | "
                     f"`{s['head'][:8]}` | {cell(disposition)} | {cell(ci_text(s['CI']))} |")
    lines.append(END)
    block = '\n'.join(lines)
    if span:
        start, end = span
        return body[:start] + block + body[end:]
    return ('> 本 Issue 跟踪开放 PR。已合并归档和按日更新见评论区。\n\n'
            + block + '\n\n## 合并建议（维护者核对）\n')


def archive_draft(body, merged, repo):
    base = body if body is not None else '## 📦 已合并 PR 归档\n'
    archived = set(ARCHIVED_PR.findall(base))
    additions = sorted((p for n, p in merged.items() if n not in archived),
                       key=lambda p: (p['mergedAt'], p['number']))
    if not additions:
        return base, []
    batch = ['\n\n### 滚动补录\n'] if '### 滚动补录' not in base.splitlines() else ['\n']
    for p in additions:
        n = p['number']
        commit = (p.get('mergeCommit') or {}).get('oid')
        if not p['mergedAt'] or not commit:
            raise ValueError(f'PR {n} 缺合并时间或提交，先点验再归档')
        url = f'https://github.com/{repo}/pull/{n}'
        batch.append(f'\n#### #{n} {cell(p["title"])}\n\n'
                     f'- [查看 PR]({url}) · {cell(p["baseRefName"])} · {p["mergedAt"]} · 合并提交 `{commit[:8]}`\n')
    return base.rstrip('\n') + ''.join(batch), [p['number'] for p in additions]


def change_report(old, current, moved, additions):
    lines = ['# PR 状态变化', '']
    for n in sorted(old.keys() | current.keys(), key=int):
        if n in moved:
            status = '已合并' if moved[n]['state'] == 'MERGED' else '已关闭，未合并'
            lines.append(f'- #{n}：{status}。')
        elif n not in old:
            lines.append(f'- #{n}：进入开放列表。')
        elif old[n] is None:
            lines.append(f'- #{n}：旧正文无结构化基线，仅确认仍开放，不猜测状态变化。')
        elif changes := [k for k, value in current[n].items() if old[n].get(k) != value]:
            lines.append(f'- #{n}：变化字段：{"、".join(changes)}。')
            for key in changes:
                before = old[n].get(key)
                after = current[n][key]
                if key == 'CI':
                    before, after = ci_text(before or []), ci_text(after)
                    if before == after:
                        lines.append('  - 其他检查明细有变化，见 `snapshot.json` 和上次基线。')
                        continue
                lines.append(f'  - {key}：{cell(before)} → {cell(after)}')
    if len(lines) == 2:
        lines.append('- 未检测到开放 PR 状态变化。')
    lines += ['', '## 待追加归档', '',
              '、'.join(f'#{n}' for n in additions) if additions else '无；不要更新归档评论。']
    return '\n'.join(lines) + '\n'


def digest(text):
    return hashlib.sha256(text.encode('utf-8')).hexdigest()


def merge_since(override, previous):
    if override is not None:
        return override
    # Search indexing can lag; overlap refresh windows and dedupe by PR number.
    return previous - timedelta(days=1) if previous is not None else None


def preview(repo, issue, override_since):
    at = datetime.now(timezone.utc).replace(microsecond=0)
    item = api(repo, f'issues/{issue}')
    if item.get('pull_request') or item['state'] != 'open':
        raise ValueError('跟踪入口必须是开放的 Issue，不能是 PR 或已关闭 Issue')
    body = item['body'] or ''
    old, last_at, span = baseline(body, repo, issue)
    since = merge_since(override_since, last_at)
    if any(t is not None and t > at for t in (override_since, last_at)):
        raise ValueError('查询起点不能在未来')
    pages = api(repo, f'issues/{issue}/comments?per_page=100', '--paginate', '--slurp')
    archives = [c for page in pages for c in page if ARCHIVE.search(c['body'] or '')]
    if len(archives) > 1:
        raise ValueError('发现多个归档评论，请先明确唯一的活动归档（旧评论可改成历史归档标题）')
    archive = archives[0] if archives else None
    archive_before = archive['body'] if archive else None
    opened, moved, merged = collect(repo, old, since)
    data = {'repo': repo, 'issue': issue, 'at': at.isoformat(),
            'open': {n: state(pr) for n, pr in opened.items()}}
    proposed_issue = issue_draft(body, span, data, opened, archive['html_url'] if archive else None)
    proposed_archive, additions = archive_draft(archive_before, merged, repo)
    changes = change_report(old, data['open'], moved, additions)
    manual_layout = span and MANUAL_LAYOUT in body[span[0]:span[1]].splitlines()
    if manual_layout:
        changes += ('\n正文采用人工布局：`issue.md` 保留旧可见内容，只刷新隐藏基线。'
                    '发布前使用 `open-prs.md` 更新分区、计数、状态与折叠详情。\n')
    if span is None:
        changes += '\n首次预览：发布前对照 `issue-before.md`，迁移仍有效的人工结论。\n'
    if since is None:
        changes += '\n未查询近期合并：只核对旧开放列表中不再开放的 PR。需要补录时用 `--since`。\n'
    if max(len(proposed_issue), len(proposed_archive)) > 60_000:
        changes += '\n正文或归档接近 GitHub 长度限制；请先人工分期，不直接发布。\n'
    data.update({
        'issue_url': item['html_url'], 'issue_body_sha256': digest(body),
        'archive_id': archive['id'] if archive else None,
        'archive_body_sha256': digest(archive_before) if archive else None,
        'merge_search_since': since.isoformat() if since else None,
        'archive_additions': additions,
        'checks': {n: pr['statusCheckRollup'] for n, pr in opened.items()},
    })
    parent = Path('.artifacts/pr-tracker')
    parent.mkdir(parents=True, exist_ok=True)
    out = Path(mkdtemp(prefix=f'issue-{issue}-', dir=parent))
    for name, text in {
        'issue-before.md': body, 'issue.md': proposed_issue, 'archive.md': proposed_archive,
        'changes.md': changes, 'snapshot.json': json.dumps(data, ensure_ascii=False, indent=2) + '\n',
    }.items():
        (out / name).write_text(text, encoding='utf-8', newline='\n')
    if manual_layout:
        facts = issue_draft('', None, data, opened, archive['html_url'] if archive else None)
        (out / 'open-prs.md').write_text(facts, encoding='utf-8', newline='\n')
    print(f'{item["html_url"]}: {len(opened)} open, {len(additions)} to archive; preview only\n{out}')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repo', required=True, help='GitHub OWNER/REPO')
    parser.add_argument('--issue', required=True, help='tracker issue number or URL in that repo')
    parser.add_argument('--since', type=instant, help='merge backfill start (ISO date UTC or timestamp with offset)')
    args = parser.parse_args()
    try:
        preview(args.repo, target(args.repo, args.issue), args.since)
    except subprocess.CalledProcessError as error:
        parser.exit(1, f'GitHub 读取失败：{error.stderr.strip()}\n')
    except (OSError, subprocess.TimeoutExpired, ValueError, TypeError, KeyError) as error:
        parser.exit(1, f'无法生成预览：{error}\n')


if __name__ == '__main__':
    main()
