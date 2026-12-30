"""Small, conservative test ownership map. New tests default to the common gate."""
from __future__ import annotations

import os

PYTHON_PACKS = ("common", "media", "long-media", "tools", "manual")
WINDOWS_FFMPEG_TESTS = (
    "tests.test_alignment_ffmpeg_worker.AlignmentFfmpegWorkerTests.test_worker_does_not_treat_scripts_as_executables",
    "tests.test_ffmpeg.FfmpegResolverTests.test_windows_python_module_does_not_shadow_path_executables",
    "tests.test_ffmpeg.FfmpegResolverTests.test_windows_scripts_are_not_accepted_as_ffmpeg_executables",
)
WINDOWS_RUNTIME_SKIP_REASONS = {
    "test_window_frame.WindowFrameTests.test_top_border_and_resize_targets": "Windows non-client frame",
    "test_jev_eval.JevEvalTests.test_dpapi_storage_is_provider_scoped": "Windows DPAPI required",
    "test_jev_eval.JevEvalTests.test_local_key_use_requires_matching_provider_session_and_success": "Windows DPAPI required",
    "test_editor_webview.EditorWebviewTests.test_blank_editor_uses_windowed_python_and_no_console_fallback":
        "Windows console handling",
    "test_runtime_pathwin.Win32RealApiSmokeTests.test_existing_temp_dir_converts_and_points_to_same_dir":
        "真实 Windows API 冒烟",
    "test_editor_recovery_drafts.RecoveryDraftTests.test_new_directory_does_not_inherit_read_access_from_its_parent":
        "Windows inherited DACLs",
    **dict.fromkeys((
        "test_runtime_winsecurity.WindowsSecurityIntegrationTests.test_atomic_private_creation_and_reuse",
        "test_runtime_winsecurity.WindowsSecurityIntegrationTests.test_existing_world_writable_root_is_not_adopted_or_repaired",
        "test_runtime_winsecurity.WindowsSecurityIntegrationTests.test_inherit_only_write_grants_cannot_make_child_executables_public",
        "test_runtime_winsecurity.WindowsSecurityIntegrationTests.test_token_identity_is_independent_of_environment",
    ), "Actual Windows token and ACL APIs"),
}
WINDOWS_PROTOCOL_SKIP_REASONS = {
    **dict.fromkeys((
        "test_protocol_uri.EditorProtocolInboxTests.test_cold_start_keeps_project_in_inbox_until_consumed",
        "test_protocol_uri.EditorProtocolInboxTests.test_shell_file_opens_directly_then_reuses_only_the_desktop_inbox",
        "test_protocol_uri.EditorProtocolInboxTests.test_cold_start_does_not_publish_a_lease_before_browser_opens",
        "test_protocol_uri.EditorProtocolInboxTests.test_warm_start_reuses_inbox_and_preserves_pending_request",
        "test_protocol_uri.EditorProtocolInboxTests.test_editor_exit_waits_until_dispatch_releases_the_lock",
        "test_protocol_uri.EditorProtocolInboxTests.test_dispatch_removes_its_orphaned_inbox",
        "test_protocol_uri.EditorProtocolInboxTests.test_peek_reclaims_an_expired_request_without_retiring_the_editor",
        "test_protocol_uri.EditorProtocolInboxTests.test_normal_editor_registration_waits_past_the_dispatch_deadline",
        "test_protocol_uri.EditorProtocolInboxTests.test_dispatch_retries_cold_start_if_editor_exits_during_publish",
    ), "Windows file locks"),
    "test_local_editor_server.LocalEditorServerTests.test_protocol_link_requires_same_origin_token_and_pending_request":
        "Windows protocol paths and file locks",
}
MEDIA_MODULES = {"test_ffprobe_failure_integration", "test_gap_removed_audio_export", "test_gap_removed_video_compatibility",
                 "test_media_cache", "test_quapeaks_generation",
                 "test_thumbnail_jobs_integration", "test_thumbnail_server"}
MEDIA_CLASSES = {
    ("test_audio_loudness", "RealLoudnessTests"),
    ("test_burn_video_export", "BurnVideoPrecisionTests"),
    ("test_fcp7_png", "RenderTests"),
    ("test_media_keyframes", "RealKeyframeInspectorTests"),
    ("test_gap_removed_embedded_subtitles", "EmbeddedSubtitleTimelineTests"),
    ("test_gap_removed_video_timeline", "RealVideoTimelineTests"),
}
TOOL_MODULES = {"test_docs_check", "test_release_notes", "test_release_site", "test_release_publication", "test_run_check", "test_run_tests_runner",
                "test_verification_checklist", "test_verification_checklist_build", "test_verify_sha256_script", "test_macos_icon",
                "test_packaging_contract", "test_test_workflow", "test_browser_results"}
MEDIA_METHODS = {
    "test_streaming_extraction_and_cache_match", "test_low_rate_multichannel_keeps_opposite_and_one_sided_audio",
    "test_mono_stays_identical_and_third_channel_is_included", "test_mopeaks_generation_does_not_need_native_quapeaks",
    "test_embed_waveform_adds_valid_payload_without_writing_cache",
    "test_real_audio_pipeline_writes_loadable_artifacts_without_asr",
    "test_real_soniox_cli_output_routes_mocked_provider_result_to_identity_palette",
    "test_low_volume_and_nfd_input_align_without_silence_gate",
    "test_real_preflight_never_loads_model_or_writes_artifacts",
    "test_ass_frame_render_uses_real_libass_when_available",
    "test_automatic_collision_frames_match_fresh_scalar_native_and_guard",
    "test_green_screen_frame_uses_playhead_time_with_real_libass",
    "test_srt_filter_with_special_font_name_parses_in_real_ffmpeg",
    "test_real_ffmpeg_cancel_removes_output_without_changing_source",
    "test_real_stream_copy_mp4_mkv_ts_multitrack_and_nonzero_origin",
    "test_final_generation_uses_selected_audio_track",
    "test_full_pipeline_preserves_extra_gap_and_original_text",
    "test_internal_repetition_joins_only_kept_audio_and_rejects_cross_join_tokens",
    "test_long_source_offsets_nfd_and_later_line_failure_are_transactional",
    "test_retained_extra_inside_joined_script_envelope_refuses_finalization",
    "test_source_items_fill_keeps_asr_text_and_publishes_only_complete_output",
    "test_source_items_fill_uses_selected_audio_track_and_original_offsets",
}

def python_pack(test_id: str) -> str:
    parts = test_id.split(".")
    module = next((part for part in parts if part.startswith("test_")), "")
    method = parts[-1]
    if module in TOOL_MODULES:
        return "tools"
    if method == "test_real_mosp_keeps_only_real_take_boundaries":
        return "manual"
    if "LongMediaGeneratedFixtureTests" in parts or method == "test_eleven_minute_real_audio_preserves_acoustic_offsets":
        return "long-media"
    if any(owner == module and name in parts for owner, name in MEDIA_CLASSES):
        return "media"
    if module == "test_thumbnails" and "ThumbnailIntegrationTests" in parts:
        return "media"
    if module in MEDIA_MODULES or (module == "test_reapeaks_fixture" and "GeneratedFixtureTests" in parts):
        return "media"
    if method in MEDIA_METHODS or (module == "test_reapeaks" and method.startswith("test_generate_for_media_")):
        return "media"
    return "common"


def allowed_platform_skip(test_id: str, reason: str) -> bool:
    """Only exact platform guards are exempt; missing capabilities still fail."""
    identity = test_id.removeprefix("tests.")
    if os.name == "nt":
        return (identity == "test_gui_web.GuiWebBridgeTests.test_open_existing_path_uses_external_opener_for_file_and_folder"
                and reason == "Non-Windows paths use the external opener"
                or identity in {"test_process_tree_posix.RealPosixGroupTests.test_exited_root_live_child_is_reclaimed",
                                "test_process_tree_posix.RealPosixGroupTests.test_exited_root_sigterm_ignoring_child_is_reclaimed"}
                and reason == "POSIX process groups require a POSIX host")
    return ((identity, reason) in WINDOWS_RUNTIME_SKIP_REASONS.items()
            or (identity, reason) in WINDOWS_PROTOCOL_SKIP_REASONS.items()
            or identity in {name.removeprefix("tests.") for name in WINDOWS_FFMPEG_TESTS} and reason == "Windows PATHEXT resolution"
            or identity == "test_gui_web.GuiWebBridgeTests.test_open_output_folder_uses_startfile_on_windows"
            and reason == "os.startfile 仅 Windows 可用；os.name 补丁会让 pathlib 选择 WindowsPath"
            or identity == "test_packaging_contract.PackagingContractTests.test_windows_zip_preserves_non_ascii_filenames_for_standard_extractors"
            and reason == "Windows archive build"
            or identity == "test_local_log.DefaultLogDirectoryTests.test_uses_localappdata_namespace"
            and reason == "LOCALAPPDATA 变量仅为 Windows 语义"
            or identity == "test_term_extract_fixture_paths.FixturePathTests.test_real_short_path_fixture_reaches_publication_failure_injections"
            and reason == "Windows 8.3 paths only")
