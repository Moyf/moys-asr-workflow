# 测试读取 UTF-8 文件的复核

基线为 `2.0dev@9f334e6c`。Windows 上直接运行 Python 测试时，默认编码可能是 CP936。文稿、录音报告、逐字对齐工程和轨道 JSON 均按 UTF-8 保存，测试用系统默认编码读回会在行为断言前失败。

独立复核了四个测试文件的 13 个读取点、对应写入端与 25 份轨道 JSON。每处只增加显式编码，输入、期望值及断言保持一致。复核通过。

在 Windows Python 3.11 上对照两种模式。关闭 UTF-8 模式且默认编码为 CP936 时，原版 9 个测试方法产生 22 条错误记录（含子用例），修复后 58 项全部通过。开启 UTF-8 模式时两版均通过 58 项。候选两次运行的用例 ID 一致，均无跳过。

复测时将下列命令中的 `-X utf8=0` 改为 `-X utf8=1` 再运行一次。可用 `locale.getpreferredencoding(False)` 确认当前解释器实际使用的编码。

```sh
python -X utf8=0 scripts/run_tests.py --required tests/test_script_timestamp_alignment.py tests/test_script_recording_workflow.py tests/test_track_golden.py tests/test_track_access.py
```
