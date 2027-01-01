"""独立工具与 Launcher 共享同一个 AI 请求及校验模块。"""

import sys

from maw.terms import ai_filter

sys.modules[__name__] = ai_filter
