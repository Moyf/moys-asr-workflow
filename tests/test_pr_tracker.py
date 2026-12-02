import importlib.util
import json
import unittest
from pathlib import Path
from unittest.mock import patch

SCRIPT = Path(__file__).resolve().parents[1] / '.agents/skills/pr-tracker/scripts/preview.py'
SPEC = importlib.util.spec_from_file_location('pr_tracker_preview', SCRIPT)
tracker = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(tracker)


def pr(n, *, state='OPEN', merged_at=None):
    return {
        'number': n, 'title': '标题 | @maintainer <!--', 'state': state,
        'baseRefName': 'main', 'headRefOid': 'a' * 40, 'isDraft': False,
        'mergeable': 'UNKNOWN', 'mergeStateStatus': 'UNKNOWN', 'reviewDecision': '',
        'statusCheckRollup': [], 'mergedAt': merged_at,
        'mergeCommit': {'oid': 'b' * 40} if merged_at else None,
    }


class PRTrackerTests(unittest.TestCase):
    def test_target_number_or_url_requires_matching_repo(self):
        self.assertEqual(tracker.target('Moyf/example', '17'), 17)
        self.assertEqual(tracker.target('Moyf/example', 'https://github.com/moyf/example/issues/93'), 93)
        for bad in ('0', 'https://github.com/other/example/issues/17',
                    'https://github.com/moyf/example/pull/17'):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                tracker.target('Moyf/example', bad)

    def test_legacy_only_reads_open_headings_and_table_rows(self):
        old, at, span = tracker.baseline(
            '### #17 正在跟进\n| [#23](link) | rows |\n#### #41 旧项\n请检查 #93。', 'x/y', 55,
        )
        self.assertEqual(old, {'17': None, '23': None})
        self.assertIsNone(at)
        self.assertIsNone(span)

    def test_managed_block_preserves_notes_and_cannot_transfer_to_other_issue(self):
        old_pr = pr(17)
        old_pr['statusCheckRollup'] = [{'name': 'weird --> test', 'conclusion': 'FAILURE'}]
        data = {'repo': 'x/y', 'issue': 55, 'at': '2026-11-23T00:00:00+00:00',
                'open': {'17': tracker.state(old_pr)}}
        body = tracker.issue_draft('', None, data, {'17': old_pr}, None)
        self.assertEqual(tracker.META.search(body)[0].count('-->'), 1)
        self.assertIn(r'标题 \| &#64;maintainer &lt;\!--', body)
        body = '维护者前言\n' + body + '\n人工风险说明，不由脚本重写\n'
        baseline, _, span = tracker.baseline(body, 'X/Y', 55)
        self.assertEqual(baseline, data['open'])
        with self.assertRaises(ValueError):
            tracker.baseline(body, 'x/y', 56)
        metadata = json.loads(tracker.META.search(body)[1])
        metadata['open'] = {}
        refreshed = tracker.issue_draft(body, span, metadata, {}, None)
        self.assertTrue(refreshed.startswith('维护者前言\n'))
        self.assertTrue(refreshed.endswith('\n人工风险说明，不由脚本重写\n'))
        self.assertNotIn('/pull/17', refreshed)

    def test_reports_same_head_conflict_and_ci_changes(self):
        old = tracker.state(pr(17))
        current = old | {'冲突': 'CONFLICTING', 'CI': [
            ['Change acceptance', 'SUCCESS'], ['Ruff check', 'IN_PROGRESS'],
            ['Advisory Windows x64', 'FAILURE'],
        ]}
        report = tracker.change_report({'17': old}, {'17': current}, {}, [])
        self.assertIn('冲突、CI', report)
        self.assertIn('UNKNOWN → CONFLICTING', report)
        self.assertIn(r'Ruff check: IN\_PROGRESS', report)
        self.assertIn('Advisory Windows x64: FAILURE', report)
        self.assertNotIn('变化字段：head', report)

    def test_manual_layout_refreshes_metadata_without_flattening_visible_sections(self):
        data = {'repo': 'x/y', 'issue': 55, 'at': '2026-11-23T00:00:00+00:00', 'open': {}}
        layout = '## 一、面向 1.x\n\n✅ 就绪\n\n## 二、面向 2.0\n\n🚧 草稿\n'
        body = '\n'.join((tracker.BEGIN, tracker.MANUAL_LAYOUT, tracker.metadata_line(data), layout, tracker.END))
        _, _, span = tracker.baseline(body, 'x/y', 55)
        pr17 = pr(17)
        updated = data | {'open': {'17': tracker.state(pr17)}}
        result = tracker.issue_draft(body, span, updated, {'17': pr17}, None)
        self.assertEqual(result, body.replace(tracker.metadata_line(data), tracker.metadata_line(updated)))
        self.assertEqual(tracker.baseline(result, 'x/y', 55)[0], updated['open'])

    def test_manual_layout_refresh_preserves_crlf_from_github(self):
        data = {'repo': 'x/y', 'issue': 55, 'at': '2026-11-23T00:00:00+00:00', 'open': {}}
        body = '\r\n'.join((tracker.BEGIN, tracker.MANUAL_LAYOUT, tracker.metadata_line(data),
                            '维护者的表格', tracker.END))
        _, _, span = tracker.baseline(body, 'x/y', 55)
        updated = data | {'at': '2026-11-24T00:00:00+00:00'}
        result = tracker.issue_draft(body, span, updated, {}, None)
        self.assertEqual(result, body.replace(tracker.metadata_line(data), tracker.metadata_line(updated)))

    def test_check_mapping_keeps_duplicate_results_and_unknown_status(self):
        p = pr(17)
        p['statusCheckRollup'] = [
            {'name': 'Change acceptance', 'conclusion': 'SUCCESS'},
            {'name': 'Change acceptance', 'conclusion': 'FAILURE'},
            {'name': 'Advisory Windows x64', 'conclusion': 'SKIPPED'},
            {'context': 'license/cla', 'state': 'PENDING'},
        ]
        text = tracker.ci_text(tracker.checks(p))
        self.assertIn('Change acceptance: FAILURE/SUCCESS', text)
        self.assertIn('Ruff check: 缺报', text)
        self.assertIn('Advisory Windows x64: SKIPPED', text)
        self.assertIn('license/cla: PENDING', text)

    def test_collect_distinguishes_close_and_short_lived_merge_and_queries_read_only(self):
        when = '2026-11-23T10:00:00Z'

        def gh(*args):
            if args[:2] == ('pr', 'view'):
                return {'2': pr(2, state='CLOSED'), '3': pr(3, state='MERGED', merged_at=when)}[args[2]]
            self.assertEqual(args[:2], ('pr', 'list'))
            if args[args.index('--state') + 1] == 'open':
                return [pr(1)]
            self.assertIn('merged:>=2026-11-23', args)
            return [pr(3, state='MERGED', merged_at=when), pr(4, state='MERGED', merged_at=when),
                    pr(5, state='MERGED', merged_at='2026-11-23T08:00:00Z')]

        with patch.object(tracker, 'gh', side_effect=gh):
            opened, moved, merged = tracker.collect(
                'x/y', {'2': None, '3': None}, tracker.instant('2026-11-23T09:00:00Z'),
            )
        self.assertEqual(set(opened), {'1'})
        self.assertEqual(set(moved), {'2', '3'})
        self.assertEqual(set(merged), {'3', '4'})
        changes = tracker.change_report({'2': None, '3': None}, {'1': {}}, moved, [3, 4])
        self.assertIn('#2：已关闭，未合并', changes)
        self.assertIn('#3：已合并', changes)

    def test_inconsistent_or_truncated_collection_refuses_draft(self):
        with patch.object(tracker, 'gh', side_effect=[[], pr(1)]), self.assertRaises(ValueError):
            tracker.collect('x/y', {'1': None}, None)
        with patch.object(tracker, 'LIMIT', 1), patch.object(tracker, 'gh', return_value=[pr(1)]):
            with self.assertRaises(ValueError):
                tracker.listed('x/y', 'open')

    def test_backfill_overlaps_previous_snapshot_and_respects_explicit_since(self):
        previous = tracker.instant('2026-11-24T07:00:00+08:00')
        overlap = tracker.instant('2026-11-22T23:00:00Z')
        self.assertEqual(tracker.merge_since(None, previous), overlap)
        self.assertEqual(tracker.merge_since(previous, None), previous)
        self.assertIsNone(tracker.merge_since(None, None))

    def test_archive_deduplicates_headings_not_mentions_and_preserves_history(self):
        history = '## 📦 已合并 PR 归档\n\n#### #3 旧条目\n见之后的 #4。\n'
        merged = {str(n): pr(n, state='MERGED', merged_at='2026-11-23T10:00:00Z') for n in (3, 4)}
        body, additions = tracker.archive_draft(history, merged, 'x/y')
        self.assertTrue(body.startswith(history))
        self.assertEqual(additions, [4])
        self.assertEqual(body.count('#### #3 '), 1)
        self.assertIn('https://github.com/x/y/pull/4', body)
        self.assertEqual(tracker.archive_draft(body, merged, 'x/y'), (body, []))

    def test_api_reads_only_and_paginates_all_comments(self):
        with patch.object(tracker, 'gh', return_value=[]) as mocked:
            tracker.api('x/y', 'issues/55/comments?per_page=100', '--paginate', '--slurp')
        mocked.assert_called_once_with(
            'api', '--hostname', 'github.com', '--method', 'GET',
            'repos/x/y/issues/55/comments?per_page=100', '--paginate', '--slurp',
        )
