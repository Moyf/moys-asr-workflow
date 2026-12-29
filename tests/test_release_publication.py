from __future__ import annotations

import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from scripts.publish_release import publish
from scripts.verify_release_site import verify
from io import BytesIO
from tests.compact_assertions import CompactContainerAssertions


class ReleasePublicationTests(CompactContainerAssertions, unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.notes = self.root / 'notes.md'
        self.notes.write_text('Release notes', encoding='utf-8')
        self.names = ['MAW-Windows-x64-v2.0.0.zip', 'MAW-lite-Windows-x64-v2.0.0.zip']
        for name in self.names:
            (self.root / name).write_bytes(b'package')
        self.assets = [dict(name=name, size=7, state='uploaded') for name in self.names]

    def test_draft_upload_verification_precedes_publication(self):
        found = json.dumps([dict(tag_name='v2.0.0', draft=True, prerelease=False, assets=self.assets)])
        published = json.dumps([dict(tag_name='v2.0.0', draft=False, prerelease=False, assets=self.assets)])
        with patch('scripts.publish_release.gh', side_effect=['[]', '', '', found, '', published]) as gh:
            publish('v2.0.0', self.notes, self.root)
        calls = [call.args for call in gh.call_args_list]
        self.assertEqual(calls[0][:2], ('api', 'repos/Moyf/moys-asr-workflow/releases?per_page=100&page=1'))
        self.assertIn('--draft', calls[1])
        self.assertIn('--verify-tag', calls[1])
        self.assertEqual(calls[2][:2], ('release', 'upload'))
        self.assertEqual(calls[3][0], 'api')
        self.assertIn('--draft=false', calls[4])
        self.assertNotIn('--latest', calls[4])

    def test_existing_draft_rerun_edits_instead_of_creating(self):
        draft = json.dumps([dict(tag_name='v2.0.0', draft=True, prerelease=False, assets=[])])
        published = json.dumps([dict(tag_name='v2.0.0', draft=False, prerelease=False, assets=self.assets)])
        with patch('scripts.publish_release.gh', side_effect=[draft, '', '', published, '', published]) as gh:
            publish('v2.0.0', self.notes, self.root)
        calls = [call.args for call in gh.call_args_list]
        self.assertNotIn('--draft', calls[1])
        self.assertNotIn('--verify-tag', calls[1])
        self.assertIn('release', calls[1][:2])

    def test_bad_upload_leaves_draft_unpublished(self):
        bad_assets = [dict(self.assets[0], size=1), self.assets[1]]
        found = json.dumps([dict(tag_name='v2.0.0', draft=True, prerelease=False, assets=bad_assets)])
        with patch('scripts.publish_release.gh', side_effect=['[]', '', '', found]) as gh:
            with self.assertRaisesRegex(ValueError, 'did not verify'):
                publish('v2.0.0', self.notes, self.root)
        self.assertFalse(any('--draft=false' in call.args for call in gh.call_args_list))

    def test_missing_required_package_never_contacts_github(self):
        (self.root / self.names[0]).write_bytes(b'')
        with patch('scripts.publish_release.gh') as gh:
            with self.assertRaisesRegex(ValueError, 'missing or empty'):
                publish('v2.0.0', self.notes, self.root)
        gh.assert_not_called()

    def test_existing_release_rerun_does_not_withdraw_it(self):
        existing = json.dumps([dict(tag_name='v2.0.0', draft=False, prerelease=False, assets=[])])
        uploaded = json.dumps([dict(tag_name='v2.0.0', draft=False, prerelease=False, assets=self.assets)])
        published = json.dumps([dict(tag_name='v2.0.0', draft=False, prerelease=False, assets=self.assets)])
        with patch('scripts.publish_release.gh', side_effect=[existing, '', '', uploaded, '', published]) as gh:
            publish('v2.0.0', self.notes, self.root)
        calls = [call.args for call in gh.call_args_list]
        self.assertNotIn('--draft', calls[1])
        self.assertNotIn('--verify-tag', calls[1])

    def test_refresh_is_explicit_and_serialized(self):
        root = Path(__file__).resolve().parents[1]
        release = (root / '.github/workflows/release.yml').read_text(encoding='utf-8')
        pages = (root / '.github/workflows/deploy-editor-pages.yml').read_text(encoding='utf-8')
        self.assertIn('uses: ./.github/workflows/deploy-editor-pages.yml', release)
        refresh = release.split('  refresh-website:', 1)[1]
        self.assertIn('needs: publish', refresh)
        self.assertIn("!cancelled() && needs.publish.result == 'success' && startsWith(github.ref, 'refs/tags/v')", refresh)
        self.assertIn("(!contains(github.ref_name, '-') || contains(github.ref_name, '-beta.'))", refresh)
        self.assertIn('expected_tag: ${{ github.ref_name }}', refresh)
        self.assertIn('workflow_call:', pages)
        self.assertIn('cancel-in-progress: false', pages)
        self.assertIn('ref: main', pages)
        self.assertIn('--expected-tag "$EXPECTED_TAG"', pages)
        # A retry of a superseded beta verifies the latest complete build in the deployed artifact.
        verify = pages.split("id: verify_site", 1)[1].split("python scripts/run_check.py", 1)[0]
        self.assertIn('if [[ "$EXPECTED_TAG" == *-beta.* ]]', verify)
        self.assertIn("website/public/releases/index.json", verify)
        self.assertIn("['beta_channel']['latest']['version']", verify)
        self.assertNotIn("replace vVERSION with the published stable tag", pages)

    def test_pages_uses_legacy_editor_only_on_a_one_x_checkout_without_the_policy_script(self):
        root = Path(__file__).resolve().parents[1]
        pages = (root / '.github/workflows/deploy-editor-pages.yml').read_text(encoding='utf-8')
        step = pages.split('- name: Add portable editor page', 1)[1].split('- name:', 1)[0]
        primary, fallback = step.split('elif ', 1)
        self.assertIn('if [[ -f scripts/prepare_editor_pages.py ]]', primary)
        self.assertIn('uv run --no-sync python scripts/prepare_editor_pages.py --output website/dist', primary)
        legacy, unsupported = fallback.split('else\n', 1)
        self.assertIn('tomllib', legacy)
        self.assertIn('["project"]["version"].startswith("1.")', legacy)
        self.assertIn('uv run --no-sync python edit.py --blank -o website/dist/editor/index.html', legacy)
        self.assertIn('touch website/dist/.nojekyll', legacy)
        self.assertIn('exit 1', unsupported)

    def test_deployed_verifier_has_bounded_wait_and_recovery_evidence(self):
        root = Path(__file__).resolve().parents[1]
        pages = (root / '.github/workflows/deploy-editor-pages.yml').read_text(encoding='utf-8')
        self.assertIn('id: verify_site', pages)
        self.assertIn('python scripts/run_check.py --timeout 360 -- python scripts/verify_release_site.py', pages)
        self.assertIn('--timeout 300 --retry-interval 10', pages)
        self.assertIn("if: failure() && steps.verify_site.outcome == 'failure'", pages)
        self.assertIn('GITHUB_STEP_SUMMARY', pages)
        self.assertIn('Website pending synchronization', pages)
        self.assertIn("github.workflow == 'Release MAW GUI' && startsWith(github.ref, 'refs/tags/v') && inputs.expected_tag == github.ref_name", pages)
        self.assertIn('gh workflow run deploy-editor-pages.yml --ref main -f expected_tag=', pages)
        self.assertIn('actions/upload-artifact@', pages)
        self.assertIn("steps.verify_site.outcome == 'success' || steps.verify_site.outcome == 'failure'", pages)
        self.assertIn('include-hidden-files: true', pages)
        self.assertIn('.artifacts/checks/**/output.log', pages)
        self.assertIn('.artifacts/checks/**/result.json', pages)
        release = (root / '.github/workflows/release.yml').read_text(encoding='utf-8')
        self.assertIn('name: Release MAW GUI', release)
        self.assertIn("needs.publish.result == 'success'", release)
        self.assertIn('expected_tag: ${{ github.ref_name }}', release)

    def test_deployed_verification_rejects_stale_index_and_checks_notes(self):
        index = dict(schema_version=1, latest_stable='2.0.0', releases=[dict(version='2.0.0')])
        with patch('scripts.verify_release_site.urlopen', return_value=BytesIO(json.dumps(index).encode())):
            with self.assertRaisesRegex(ValueError, 'caught up'):
                verify('https://example.test', 'v2.0.1')
        notes = dict(schema_version=1, version='2.0.0', body_markdown='Update')
        from unittest.mock import MagicMock
        response = MagicMock()
        response.__enter__.return_value.status = 200
        with patch('scripts.verify_release_site.urlopen', side_effect=[BytesIO(json.dumps(index).encode()),
                                                                       BytesIO(json.dumps(index).encode()),
                                                                       BytesIO(json.dumps(notes).encode()),
                                                                       BytesIO(json.dumps(notes).encode()), response, response]):
            verify('https://example.test/project', 'v2.0.0')


if __name__ == '__main__':
    unittest.main()
