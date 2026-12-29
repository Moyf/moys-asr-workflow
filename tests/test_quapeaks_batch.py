"""批量读取只接收选中的原始层。旧包、缺包和扩展故障均可退回 Python。"""

import math
import struct
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

from maw import quapeaks as q


class BatchReadTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.media = Path(temp.name).resolve() / "sample.wav"
        self.media.write_bytes(b"media")
        self.cache = self.media.with_suffix(".wav.quapeaks")
        self.wave = struct.pack("<8h", 0, -32768, 16384, -1, 32767, 0, 0, -16384)
        self.levels = struct.pack("<6f", 0.5, 0.25, math.nan, math.inf, 0, 1)
        self.write_cache()

    def write_cache(self, magic=b"QPK1"):
        st = self.media.stat()
        header = struct.pack("<4sBBiII", magic, 2, 4, 16000, int(st.st_mtime), st.st_size)
        table = struct.pack("<8i", 53, 2, 160, 1, q.DIV_LOUDNESS, 1, q.DIV_LOUDNESS, 3)
        wave = self.wave + bytes(8)
        if magic == b"RPKM":  # 每声道只存一个 i16
            wave = struct.pack("<6h", 123, 456, 789, 1011, 0, 0)
        self.cache.write_bytes(header + table + wave + bytes(8) + self.levels)

    def read(self, kernel):
        with patch.dict(sys.modules, quapeaks=kernel):
            return q.load_waveform_payload(self.media), q.load_loudness_stats(self.media)

    def test_batch_matches_python_and_only_receives_finest_layers(self):
        for magic in (b"QPK1", b"RPKN"):
            with self.subTest(magic=magic):
                self.write_cache(magic)
                expected = self.read(None)
                self.assertTrue(all(expected))
                kernel = Mock()
                kernel.wave_peak_bytes.return_value = struct.pack("4b", -127, 64, -64, 127)
                kernel.loudness_stats.return_value = (2, 1, 0.75, math.sqrt(0.625), 1)
                with (
                    patch.object(q.ReapeaksFile, "_read_wave", side_effect=AssertionError),
                    patch.object(q, "_wave_peak_bytes", side_effect=AssertionError),
                    patch.object(q.ReapeaksFile, "_read_loudness", side_effect=AssertionError),
                    patch.object(q, "_loudness_bin_values", side_effect=AssertionError),
                ):
                    self.assertEqual(self.read(kernel), expected)
                kernel.wave_peak_bytes.assert_called_once_with(self.wave, 2)
                kernel.loudness_stats.assert_called_once_with(self.levels, 2)

    def test_installed_package_matches_python(self):
        try:
            import quapeaks
        except ImportError:
            self.skipTest("未安装可选扩展")
        for magic in (b"QPK1", b"RPKN"):
            self.write_cache(magic)
            expected = self.read(None)
            # 若安装了新版，禁用 Python 解码与聚合以排除静默回退。
            if hasattr(quapeaks, "wave_peak_bytes") and hasattr(quapeaks, "loudness_stats"):
                with (
                    patch.object(q.ReapeaksFile, "_read_wave", side_effect=AssertionError),
                    patch.object(q, "_wave_peak_bytes", side_effect=AssertionError),
                    patch.object(q.ReapeaksFile, "_read_loudness", side_effect=AssertionError),
                    patch.object(q, "_loudness_bin_values", side_effect=AssertionError),
                ):
                    self.assertEqual(self.read(quapeaks), expected)
            else:
                self.assertEqual(self.read(quapeaks), expected)

    def test_unavailable_or_broken_reader(self):
        expected = self.read(None)
        failed = Mock()
        failed.wave_peak_bytes.side_effect = ValueError
        failed.loudness_stats.side_effect = RuntimeError
        invalid = Mock()
        invalid.wave_peak_bytes.return_value = b""
        invalid.loudness_stats.return_value = (2, 1, math.nan, 0, 1)
        for kernel in (SimpleNamespace(), failed, invalid):
            self.assertEqual(self.read(kernel), expected)
        failed.wave_peak_bytes.assert_called_once()
        failed.loudness_stats.assert_called_once()

    def test_legacy_and_invalid_cache_do_not_enter_extension(self):
        kernel = Mock()
        for magic in (b"RPKM", b"RPKL"):
            self.write_cache(magic)
            self.assertTrue(all(self.read(kernel)))
            self.assertEqual(self.read(kernel), self.read(None))
        self.write_cache()
        self.cache.write_bytes(self.cache.read_bytes()[:-1])
        self.assertEqual(self.read(kernel), (None, None))
        self.write_cache()
        self.media.write_bytes(b"different size")
        self.assertEqual(self.read(kernel), (None, None))
        self.assertEqual(kernel.mock_calls, [])
