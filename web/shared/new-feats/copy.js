const strings = {
  zh: {
    title: '新功能', all: '全部新功能', browse: '浏览卡片', close: '关闭',
    previous: '上一张', next: '下一张', optOut: '不再自动显示',
    editorAuto: '自动显示编辑器新功能', launcherAuto: '自动显示启动器新功能',
    editor: '编辑器', launcher: '启动器', latest: '上次查看', unread: '未读',
    archiveHint: '随时回来看，也可以在这里开启或关闭自动提示。',
    empty: '当前环境没有可浏览的新功能。', unavailable: '当前无法定位该功能，可以返回列表继续浏览。',
    saveError: '未能保存新功能偏好。', readError: '无法读取新功能偏好。仍可手动浏览。',
    editorOptedOut: '已关闭自动显示。可在「全局设置 → 关于 → 新功能」恢复。',
    launcherOptedOut: '已关闭自动显示。可从启动器顶部的「新功能」恢复。',
    since: '功能首次可用：', demo: '操作示意', settings: '全局设置', about: '关于',
    exportOption: '导出去空隙版本', exportPreview: '导出预览',
    keepGaps: '未勾选 · 保留空隙', skipGaps: '已勾选 · 去除空隙',
    demoCue: '字幕', withPath: '有路径 → 完整路径', withoutPath: '无路径 → 文件名',
    editorHub: ['新功能，从这里找', '现在没空？随时从「全局设置 → 关于 → 新功能」回来，也可以在这里恢复自动显示。', '浏览新功能'],
    launcherHub: ['新功能，从这里找', '从启动器顶部的「新功能」浏览本端的新功能。暂时不想看？可以关闭自动显示，之后随时回来开启。', '浏览新功能'],
    gaps: ['勾一次，按去空隙版本导出', '在编辑器右上角勾选「导出去空隙版本」，再照常选择导出方式。双语合并字幕和绿幕视频也支持。', '定位导出选项'],
    paths: ['点文件名，复制工程或媒体路径', '点击编辑器右上角的工程名或媒体名，复制完整路径。浏览器拿不到完整路径时，会复制文件名。', '定位文件名'],
  },
  en: {
    title: 'What’s New', all: 'All new features', browse: 'Browse cards', close: 'Close',
    previous: 'Previous', next: 'Next', optOut: 'Stop showing automatically',
    editorAuto: 'Show new editor features automatically', launcherAuto: 'Show new launcher features automatically',
    editor: 'Editor', launcher: 'Launcher', latest: 'Last viewed', unread: 'Unread',
    archiveHint: 'Come back anytime, and turn automatic tips on or off here.',
    empty: 'No new features are available in this context.', unavailable: 'This feature isn’t available here right now. You can still return to the list.',
    saveError: 'Couldn’t save What’s New preferences.', readError: 'Couldn’t load What’s New preferences. You can still browse manually.',
    editorOptedOut: 'Automatic tips are off. Restore them in Global Settings → About → What’s New.',
    launcherOptedOut: 'Automatic tips are off. Restore them from What’s New at the top of the Launcher.',
    since: 'First available in ', demo: 'Illustration', settings: 'Global Settings', about: 'About',
    exportOption: 'Export gap-removed version', exportPreview: 'Export preview',
    keepGaps: 'Unchecked · Keep gaps', skipGaps: 'Checked · Remove gaps',
    demoCue: 'Cue', withPath: 'Path available → Full path', withoutPath: 'No path available → File name',
    editorHub: ['Discover what’s new', 'Come back anytime from Global Settings → About → What’s New. You can turn automatic tips back on there.', 'Browse features'],
    launcherHub: ['Discover what’s new', 'Browse Launcher features from What’s New at the top of the window. You can turn automatic tips off and switch them back on anytime.', 'Browse features'],
    gaps: ['Remove gaps across exports', 'Turn on the gap-removal option in the toolbar, then choose an export format. Merged bilingual subtitles and green-screen video support it too.', 'Show export option'],
    paths: ['Click a file name to copy its path', 'Click the project or media name in the editor toolbar to copy its full path, or just the file name if the browser cannot access the path.', 'Show file name'],
  },
};

export function newFeatureStrings(language) {
  return language === 'en' ? strings.en : strings.zh;
}
