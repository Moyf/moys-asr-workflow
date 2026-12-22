// 模块级 i18n 门面：消费方 import { MAWE_I18N }；initEditorI18n() 填充一次。
import { AsrEditorUtils } from './editor-utils.js';

export let MAWE_I18N;

export function initEditorI18n() {
  const global = window;
  const STORAGE_KEY = 'mawe.language';
  const ZH = 'zh';
  const EN = 'en';
  const GENERATED_LANGUAGE = typeof __UI_LANGUAGE_JSON__ === 'undefined' ? null : __UI_LANGUAGE_JSON__;

  // The editor keeps one source template. Exact UI strings are translated at
  // the DOM boundary; project content is excluded from traversal below.
  const EN_TEXT = {
    '按词剪切': 'Cut words',
    '查找填充词或自定义词语': 'Find filler words or custom phrases',
    '仅处理勾选的词': 'Only checked words are cut',
    '查找后，可逐处定位、试听，再选择要剪切的词。': 'Find matches, then seek or listen before choosing what to cut.',
    '未找到匹配的词语。': 'No matching words were found.',
    '使用填充词预设': 'Use filler-word preset',
    '自定义词语（用逗号分隔）': 'Custom words or phrases (comma-separated)',
    '例如：这个，怎么说': 'Example: you know, I mean',
    '查找候选': 'Find matches',
    '文字剪切候选': 'Word cut matches',
    '为选中词创建空隙': 'Create gaps for checked words',
    '仅清除文字剪切': 'Clear word cuts only',
    '创建文字剪切空隙': 'Create word cut gaps',
    '清除文字剪切空隙': 'Clear word cut gaps',
    'HTML 字幕模式': 'HTML subtitle mode',
    'HTML 字幕样式': 'HTML subtitle style',
    '编辑 HTML 字幕样式': 'Edit HTML subtitle style',
    '套用预设': 'Apply preset',
    '选择预设': 'Select a preset',
    '半透明底板': 'Translucent panel',
    '左侧标题卡': 'Left title card',
    '透明文字': 'Text only',
    '系统默认': 'System default',
    '字号（1080p）': 'Font size (1080p)',
    '文本对齐': 'Text alignment',
    '左对齐': 'Left',
    '居中': 'Center',
    '右对齐': 'Right',
    '粗体': 'Bold',
    '水平中心（%）': 'Center X (%)',
    '底边位置（%）': 'Bottom edge (%)',
    '字幕框宽度（%）': 'Box width (%)',
    '背景圆角（1080p）': 'Corner radius (1080p)',
    '背景不透明度（%）': 'Background opacity (%)',
    '导入背景图': 'Import background image',
    '移除背景图': 'Remove background image',
    '导出当前字幕 PNG': 'Export current subtitle PNG',
    '背景图缺失或损坏，请重新导入或移除背景图。': 'Background image missing or damaged. Import it again or remove it.',
    '请选择 12 MB 以内的 PNG、JPEG 或 WebP 图片。': 'Choose a PNG, JPEG or WebP image under 12 MB.',
    '背景图过大，请选用较小的图片。': 'Choose a smaller background image.',
    '无法生成 HTML 字幕 PNG': 'Could not create an HTML subtitle PNG',
    '正在生成 HTML 字幕图层…': 'Rendering HTML subtitle layers…',
    'HTML 字幕仅支持整段源视频烧录': 'HTML subtitles can be burned into the full source video only',
    'HTML 字幕画布尺寸超出范围': 'HTML subtitle canvas size is out of range',
    '请等待视频画面加载后重试': 'Wait for the video to load, then retry',
    'HTML 字幕图层数量超出范围': 'Too many HTML subtitle layers',
    'HTML 字幕图层缓存超过 2 GB': 'HTML subtitle layer cache exceeded 2 GB',
    'HTML 字幕图层传输超时，请重新导出': 'HTML subtitle layer upload timed out. Retry the export.',
    'MAW 工程链接': 'MAW project link',
    '尚未打开工程，请先打开工程后重新点击链接': 'No project is open. Open a project and click the link again.',
    '是否打开链接中的工程？': 'Open the project from this link?',
    '当前工程有未保存的修改。请先保存，再打开链接中的工程。': 'Save the current changes before opening the linked project.',
    '保存后打开': 'Save and open',
    '未切换工程。请保存当前修改后重试，或取消链接。': 'Project unchanged. Save your edits and retry, or cancel.',
    '另一个工程操作尚未完成，请稍后重试。': 'Another project operation is in progress. Try again when it finishes.',
    '正在打开链接中的工程…': 'Opening the linked project…',
    '仍有未保存的修改。请先另存当前工程，再刷新页面。': 'There are unsaved changes. Save a copy of the current project before reloading.',
    '媒体无法读取，未跳转到链接时间': 'Unable to read the media or seek to the linked time.',
    '当前工程没有可定位的时间轴': 'The current project has no timeline to seek.',
    '无法处理 MAW 链接': 'Unable to process the MAW link.',
    '无法打开 MAW 链接': 'Unable to open the MAW link.',
    '链接请求未获授权或工程无法读取。': 'The link request is unauthorized or the project cannot be read.',
    'MAW 链接已处理或过期，请重新点击链接。': 'The MAW link was handled or expired. Click the link again.',
    '链接目标不是可打开的 .mosp 工程。': 'The link does not point to a readable .mosp project.',
    '无法打开链接中的 .mosp 工程，请检查文件是否有效、可读取。': 'Unable to open the linked .mosp project. Check that it is valid and readable.',
    '工程在打开期间已保存，请重新打开。': 'The project was saved while opening. Open it again.',
    'MAW 链接的工程切换结果无法确认。': 'The project switch for the MAW link could not be confirmed.',
    '无法确认工程是否已切换。当前页面已保留，请先另存当前工程，再刷新页面。': 'Could not confirm the project switch. Save a copy of this project before refreshing.',
    '导出去空隙版本': 'Export gap-removed version',
    '去空隙媒体与数据 ▾': 'Gap-removed media & data ▾',
    '仅在至少一个空隙已标记为移除时可用；切换只改变导出时间线，不会修改工程或媒体。': 'Available when at least one gap is marked for removal. The switch changes only the export timeline, never the project or media.',
    '导出当前去空隙时间线专有的重组媒体与保留区域数据': 'Export reconstructed media and kept-region data specific to the current gap-removed timeline',
    'Resolve JSON（仅原始时间线）': 'Resolve JSON (original timeline only)',
    'Resolve JSON 仅支持原始时间线': 'Resolve JSON supports only the original timeline',
    '导出遵循工具栏的「导出去空隙版本」开关；关闭时为完整时间线，开启时为压缩时间线。': 'Export follows the toolbar Export gap-removed version switch: full timeline when off, compressed timeline when on.',
    '导出遵循工具栏的「导出去空隙版本」开关；关闭时为完整时间线，开启时为压缩时间线；服务器只打包当前工程媒体文件。': 'Export follows the toolbar Export gap-removed version switch: full timeline when off, compressed timeline when on. The server packages only the current project media file.',
    '导出时间线由工具栏的「导出去空隙版本」统一控制；该开关不会修改工程或媒体。': 'The toolbar Export gap-removed version switch controls the export timeline; it never changes the project or media.',
    '导出时间线由工具栏的「导出去空隙版本」统一控制；启用后会将字幕和字词映射到压缩后的时间线。': 'The toolbar Export gap-removed version switch controls the export timeline; when enabled, subtitles and words are mapped to the compressed timeline.',
    "已自定义": "Customized",
    "导航与选择": "Navigation and selection",
    "时间微调": "Timing adjustments",
    "字幕编辑": "Subtitle editing",
    "主副字幕": "Main and secondary subtitles",
    "颜色与表情包": "Colors and stickers",
    "工程保存": "Project saving",
    "过滤操作名称或快捷键…": "Filter actions or shortcuts…",
    "过滤快捷键": "Filter shortcuts",
    "按键检索": "Search by key",
    "清空过滤": "Clear filter",
    "没有匹配的快捷键": "No matching shortcuts",
    "已按当前绑定过滤": "Filtered by current binding",
    "按下要检索的快捷键，Esc 取消": "Press a shortcut to search; Esc cancels",
    "快捷键": "Keyboard shortcuts",
    "点击按键按钮，再按下新的单键或组合键；Esc 取消录入。更改立即保存到当前浏览器。": "Click a key button, then press a new key or combination. Esc cancels recording. Changes are saved in this browser immediately.",
    "文本输入、弹窗确认 / 取消及鼠标修饰键保持原有行为。浏览器或系统保留的组合键可能无法使用。": "Text input, dialog confirmation / cancellation and mouse modifiers keep their existing behavior. Browser or system shortcuts may be unavailable.",
    "恢复全部默认快捷键": "Reset all shortcuts",
    '示例工程不会保存，请使用另存为保留修改': 'The sample project is temporary. Use Save as to keep your changes.',
    '准备示例媒体超时，请重试': 'Timed out preparing the sample media. Please try again.',
    '示例媒体保存失败': 'Could not save the sample media.',
    "帮助中的按键示例为默认快捷键。": "The examples in Help show the default shortcuts.",
    "查看 / 自定义当前快捷键": "View / customize current shortcuts",
    "清除": "Clear",
    "默认：": "Default: ",
    "请按键…": "Press a key…",
    "请按下新快捷键，Esc 取消": "Press a new shortcut; Esc cancels",
    "快捷键已保存": "Shortcut saved",
    "快捷键已保存。按键可能被系统或浏览器截获；保存成功不代表一定能收到按键。": "Shortcut saved. The system or browser may intercept it, so saving does not guarantee the key event will reach the editor.",
    "快捷键已保存。按键可能被系统或浏览器截获，也可能刷新页面；保存成功不代表一定能收到按键。": "Shortcut saved. The system or browser may intercept it, and it may reload the page. Saving does not guarantee the key event will reach the editor.",
    "可能刷新页面": "May reload the page",
    "该按键不可用": "This key is unavailable",
    "快捷键保留给复制、粘贴和剪切": "Shortcut reserved for copy, paste, and cut",
    "方向键保留给原有方向键操作": "Arrow keys are reserved for their original arrow-key actions",
    "文本输入、弹窗确认 / 取消及鼠标修饰键保持原有行为。快捷键可能被系统或浏览器截获，设置成功不代表一定能收到；刷新键可能刷新页面。": "Text input, modal confirmation / cancellation, and mouse modifiers keep their existing behavior. The system or browser may intercept shortcuts, so saving does not guarantee they will reach the editor; refresh keys may reload the page.",
    "已恢复默认快捷键": "Default shortcuts restored",
    "快捷键冲突：": "Shortcut conflict: ",
    "「{chord}」已被「{actions}」占用。解除冲突的绑定，改派给「{target}」？": "{chord} is assigned to {actions}. Remove the conflicting binding and assign it to {target}?",
    "解除并分配": "Unbind and assign",
    "将实际解除：{bindings}。": "Bindings to remove: {bindings}.",
    "快捷键设置已在其他地方变更。请重新打开编辑器后再试。": "Shortcut settings changed elsewhere. Reopen the editor before trying again.",
    "固定快捷键 M（切换标记编辑）": "Fixed shortcut M (toggle marker editing)",
    "固定快捷键 Q（切换字词时间码）": "Fixed shortcut Q (toggle word timing)",
    "裸 Enter 固定用于激活字幕编辑区": "Unmodified Enter is reserved for activating the subtitle editor",
    "固定快捷键 C（字词选区合并）": "Fixed shortcut C (merge selected words)",
    "固定快捷键 Shift+C（字词选区合并）": "Fixed shortcut Shift+C (merge selected words)",
    "固定快捷键 F（字词选区试听）": "Fixed shortcut F (audition selected words)",
    "键盘快捷键的 Alt 派生组合冲突，无法保留原修饰键语义：": "This Alt-modified shortcut conflicts, so the original modifier behavior cannot be preserved: ",
    "已忽略无效的已保存快捷键设置：{label}（{chord}）：{reason}{detail}；其余有效自定义快捷键已保留。": "Ignored invalid saved shortcut: {label} ({chord}): {reason}{detail}. Other valid custom shortcuts were kept.",
    "保存格式无效": "the saved format is invalid",
    "拆分快捷键派生组合发生冲突，无法区分三种拆分操作：": "Derived split shortcuts collide, so the three split operations cannot be distinguished: ",
    "已取消录入": "Recording cancelled",
    "无法保存快捷键，请检查浏览器存储权限": "Unable to save shortcuts. Check browser storage permissions.",
    "播放 / 暂停": "Play / pause",
    "倒放 / 降低速度": "Reverse / decrease speed",
    "停止 / 重置速度": "Stop / reset speed",
    "正放 / 提高速度": "Forward / increase speed",
    "上一条字幕（横向）": "Previous subtitle (horizontal)",
    "下一条字幕（横向）": "Next subtitle (horizontal)",
    "上一条字幕（纵向）": "Previous subtitle (vertical)",
    "下一条字幕（纵向）": "Next subtitle (vertical)",
    "切换到上方字幕轨": "Switch to the subtitle track above",
    "切换到下方字幕轨": "Switch to the subtitle track below",
    "跳转到开头": "Jump to start",
    "跳转到结尾": "Jump to end",
    "合并前一条字幕": "Merge previous subtitle",
    "合并后一条字幕": "Merge next subtitle",
    "拆分字幕": "Split subtitle",
    "合并选中字幕": "Merge selected subtitles",
    "激活字幕编辑区": "Focus subtitle editor",
    "跳到字幕起点": "Jump to cue start",
    "跳到字幕终点": "Jump to cue end",
    "起点定位到时间基准": "Set start to timing reference",
    "终点定位到时间基准": "Set end to timing reference",
    "绑定主副字幕": "Bind main and secondary subtitles",
    "解绑副字幕": "Unbind secondary subtitle",
    "对齐副字幕时间": "Align secondary subtitle timing",
    "删除选中字幕": "Delete selected subtitles",
    "工程另存为": "Save project as",
    "向前跳转 / 移动字幕": "Earlier seek / move subtitle",
    "向前贴合边界": "Earlier snap to boundary",
    "向前微调起点": "Earlier adjust start",
    "向前微调终点": "Earlier adjust end",
    "向前移动（反转联动）": "Earlier move (invert linking)",
    "向前微调起点（反转联动）": "Earlier adjust start (invert linking)",
    "向前微调终点（反转联动）": "Earlier adjust end (invert linking)",
    "向后跳转 / 移动字幕": "Later seek / move subtitle",
    "向后贴合边界": "Later snap to boundary",
    "向后微调起点": "Later adjust start",
    "向后微调终点": "Later adjust end",
    "向后移动（反转联动）": "Later move (invert linking)",
    "向后微调起点（反转联动）": "Later adjust start (invert linking)",
    "向后微调终点（反转联动）": "Later adjust end (invert linking)",
    "追加选择：上一条字幕（横向）": "Extend selection: Previous subtitle (horizontal)",
    "追加选择：下一条字幕（横向）": "Extend selection: Next subtitle (horizontal)",
    "追加选择：上一条字幕（纵向）": "Extend selection: Previous subtitle (vertical)",
    "追加选择：下一条字幕（纵向）": "Extend selection: Next subtitle (vertical)",
    "分配颜色 1": "Assign color 1",
    "分配颜色 2": "Assign color 2",
    "分配颜色 3": "Assign color 3",
    "分配颜色 4": "Assign color 4",
    "分配颜色 5": "Assign color 5",
    "分配颜色 6": "Assign color 6",
    "分配颜色 7": "Assign color 7",
    "分配颜色 8": "Assign color 8",
    "分配颜色 9": "Assign color 9",
    '查看建议': 'Review suggestions',
    'AI 建议': 'AI suggestions',
    '稍后查看': 'Review later',
    '检查并编辑建议，再应用勾选的字幕。关闭窗口会保留建议。': 'Review and edit suggestions, then apply the selected cues. Closing this window keeps the suggestions.',
    '全选可应用的建议': 'Select all applicable suggestions',
    '丢弃全部': 'Discard all',
    '应用勾选': 'Apply selected',
    '已合并字幕 · AI 润色建议': 'Cues merged · AI polish suggestions',
    '工程或媒体已切换': 'The project or media changed',
    '原字幕已修改或删除': 'The source cue was edited or deleted',
    '副字幕轨已切换': 'The secondary subtitle track changed',
    '副字幕绑定不适合自动替换': 'The secondary subtitle binding cannot be replaced automatically',
    '副字幕或绑定已修改': 'The secondary subtitle or binding changed',
    '模型未返回有效结果': 'The model returned no valid result',
    '结果修改了原文或格式不符': 'The result changed the original text or has an invalid format',
    '没有变化': 'No changes',
    '字幕时间或字词已修改': 'The subtitle timing or words changed',
    '拆分断点不可用': 'The split point cannot be used',
    'AI 翻译为英文副字幕': 'AI translation to English secondary subtitles',
    'AI 翻译为中文副字幕': 'AI translation to Chinese secondary subtitles',
    'AI 按提示词翻译为副字幕': 'AI translation to secondary subtitles with a custom prompt',
    '副字幕时间范围已占用': 'The secondary subtitle time range is occupied',
    '此绑定暂不能联动拆分': 'This binding cannot currently be split together',
    '需逐条联动拆分': 'Split linked cues one at a time',
    '字幕已修改，请重新查看 AI 建议': 'The subtitle changed; review the AI suggestion again',
    '查看全部': 'View all',
    '只看有变化': 'Changes only',
    '副字幕说话人已按主字幕统一': 'Secondary subtitle speakers now match the main subtitles',
    '不同说话人的字幕不能合并，请先统一归属': 'Subtitles with different speakers cannot be merged; assign them to the same speaker first.',
    '副字幕候选之间存在未参与合并的字幕，请调整选择或绑定后再合并': 'Secondary merge candidates have a retained subtitle between them; adjust the selection or binding first.',
    '字幕轨道状态': 'Subtitle track status',
    '主字幕轨始终启用': 'The main subtitle track is always enabled',
    '关闭轨道会同时停止预览和导出，字幕数据会保留。': 'Disabling a track stops preview and export while keeping its subtitle data.',
    '工程字体检查': 'Project font check',
    '重新检查': 'Check again',
    '暂时继续': 'Continue for now',
    '正在检查…': 'Checking…',
    '暂时无法检查本机字体。请检查本地编辑器服务后重试；当前字体可能回退。': 'Unable to check local fonts. Check the local editor service and try again; fonts may fall back.',
    '便携模式无法检查本机字体。请在本地编辑器服务中打开工程后重查；当前字体可能回退。': 'Portable mode cannot check local fonts. Open the project in the local editor service to check; fonts may fall back.',
    '发现旧字体名。确认替换后请检查字幕效果；不符合预期时可以撤销：': 'Older font names were found. Check the subtitle appearance after replacing them; you can undo the change:',
    '确认并替换旧名称': 'Confirm and replace old names',
    '本机未匹配到以下工程字体。继续编辑时，预览或渲染可能回退到其他字体：': 'These project fonts were not found locally. Previews or renders may use fallback fonts:',
    '安装字体后可重新检查；也可以将这些名称统一替换为一个本机字体。': 'Install the fonts and check again, or replace all missing names with a local font.',
    '替换为本机字体': 'Replace with a local font',
    '输入本机字体名称': 'Enter a local font name',
    '统一替换缺失字体': 'Replace missing fonts',
    '请选择已匹配的本机字体。': 'Choose a matching local font.',
    '替换工程字体': 'Replace project fonts',
    '图片尺寸与源画面的宽高比不同，字幕的位置和布局可能发生变化。': 'The image and source aspect ratios differ; subtitle position and layout may change.',
    '图片字幕 XML 已保存': 'Image subtitle XML saved',
    '自定义图片尺寸需要 1–8192 之间的整数宽高': 'Custom image width and height must be integers from 1 to 8192',
    '图片字幕帧校验失败': 'Subtitle image frame validation failed',
    '不支持的字幕图片格式': 'Unsupported subtitle image format',
    '快捷编辑': 'Quick edit',
    '快捷编辑弹窗': 'Quick edit popup',
    '字词时间码编辑': 'Editing word timings',
    '显示与选择': 'Display and selection',
    '编辑字词': 'Edit words',
    '快捷编辑拆分后自动聚焦后半句': 'Focus the second subtitle after splitting in quick edit',
    '合并后自动打开快捷编辑': 'Automatically open quick edit after merging subtitles',
    '关闭后，合并不会弹窗；仍可双击波形上的字幕块进行快捷编辑。': 'When off, merging does not open a popup. Double-click a subtitle block on the waveform to open quick edit manually.',
    '在': 'In',
    '工程设置 → 字幕样式': 'Project settings → Subtitle style',
    '开启 ASS 字幕模式，点击「管理 ASS 样式」。': 'enable ASS subtitle mode, then open Manage ASS styles.',
    '工程设置 → 双语字幕': 'Project settings → Bilingual subtitles',
    '工程设置 → 字幕轨道': 'Project settings → Subtitle tracks',
    '也可在': 'You can also use',
    '中切换字词时间码。': 'to toggle word timings.',
    '中切换标记轨道。': 'to toggle the marker track.',
    '按': 'Press',
    '或点击波形「标记编辑」启用标记轨道，再点击「标记与区段」打开管理窗。可创建单点标记或有起止时间的区段，填写名称、备注和颜色。': 'or click Marker editing on the waveform to enable the marker track, then click Markers and regions to open the manager. Create point markers or timed regions with names, notes and colors.',
    '开启副轨，导入副字幕并检查匹配预览；也可在副轨空白处右键创建。重新导入会替换副轨。': 'enable the extension track. Import subtitles and review the matching preview, or right-click an empty extension lane to create a cue. Reimporting replaces the extension track.',
    '双击波形中的字幕块或字词块，就地编辑文字。新建字幕、选中字幕后按': 'Double-click a waveform subtitle or word block to edit its text. The popup also opens after creating a subtitle, pressing',
    '，或在叠加字幕右键菜单中选择「编辑文本」，也可打开弹窗。': 'on a selected subtitle, or choosing Edit text from an overlay subtitle context menu.',
    '启用字词时间码时，同样可以双击字词显示弹窗。使用': 'When word timings are enabled, double-click a word to open the popup. Press',
    '保存；字词时间仍通过拖动调整。': 'to save; drag to adjust word timing.',
    '图片尺寸': 'Image size',
    '跟随工程尺寸': 'Use project size',
    '图片宽度': 'Image width',
    '图片高度': 'Image height',
    '图片宽高须为 1–8192 的整数，且总像素不超过 33554432': 'Image dimensions must be integers from 1 to 8192, with at most 33554432 pixels in total',
    '双击波形中的字幕块或字词块，就地编辑文字。新建字幕、选中字幕后按 Enter，或在叠加字幕右键菜单中选择「编辑文本」，也可打开弹窗。': 'Double-click a waveform subtitle or word block to edit its text. The popup also opens after creating a subtitle, pressing Enter on a selected subtitle, or choosing Edit text from an overlay subtitle context menu.',
    '字词弹窗使用 Enter 保存；字词时间仍通过拖动调整。': 'Press Enter to save a word. Drag its block or edges to adjust timing.',
    '显示与编辑': 'Display and editing',
    '全局设置 → 拆分合并': 'Global settings → Split & merge',
    '在光标处拆分字幕，拆分后继续编辑后半句': 'Split at the cursor and continue editing the second subtitle',
    '在光标处拆分字幕，默认继续编辑后半句': 'Split at the cursor and, by default, continue editing the second subtitle',
    '光标在句首或句尾时，拆分键改为保存并关闭。': 'At the start or end of a subtitle, the split key saves and closes the editor.',
    '句首按': 'At the start, press',
    '向前合并；句尾按': 'to merge with the previous subtitle. At the end, press',
    '向后合并。': 'to merge with the next subtitle.',
    '中设置拆分、保存按键及拆分后是否继续编辑。': 'to configure split and save shortcuts and whether to continue editing after a split.',
    '保存并关闭': 'Save and close',
    '切换同轨的下一句 / 上一句；编辑字词时切换同句字词': 'Switch to the next / previous subtitle on this track, or between words in the same subtitle',
    '或点击弹窗外部，关闭并保留修改': 'or click outside to close and keep changes',
    '可在': 'In',
    '中设置字幕拆分和保存按键。': 'you can configure the split and save shortcuts.',
    '切换主字幕字词时间码；也可点击波形工具栏的「字词」。': 'toggles main subtitle word timings; you can also click Words in the waveform toolbar.',
    '点击选中字词；按住': 'Click a word to select it. Hold',
    '点击多选，按住': 'and click to select multiple words; hold',
    '点击范围选择。拖动字词块移动时间，拖动边缘调整起止时间。': 'and click to select a range. Drag a word block to move it, or drag its edges to adjust timing.',
    '双击字词块可在快捷编辑弹窗修改文字；': 'Double-click a word block to edit its text in the quick edit popup;',
    '在同句字词之间切换。修改文字不会移动时间。': 'switches between words in the same subtitle. Editing text does not change timing.',
    '合并同句内连续选中的字词；': 'merges consecutive selected words in the same subtitle;',
    '取消拖动；': 'cancels a drag;',
    '试听选中的字幕或字词。': 'previews the selected subtitle or word.',
    '自动匹配并绑定主副字幕；': 'automatically matches and binds the main and secondary subtitles;',
    '解绑当前副字幕；': 'unbinds the current secondary subtitle;',
    '将选中的副字幕时长对齐到绑定的主字幕。自动匹配依据时间，需人工检查；时间联动在工程设置中调整。': 'aligns the selected secondary subtitle to its bound main subtitle. Check automatic matches; configure timing synchronization in project settings.',
    '通用快捷键见「快捷操作」。双击字幕块打开快捷编辑弹窗；新建字幕后也会打开弹窗。': 'See Quick actions for general shortcuts. Double-click a subtitle block to open quick edit; the popup also opens after creating a subtitle.',
    '字幕形式': 'Subtitle format',
    'FCP 7 XML（PR / VEGAS）': 'FCP 7 XML (PR / VEGAS)',
    'Premiere 原生文字': 'Premiere native text',
    '透明 PNG 图片字幕（FCP7XML，可用于 PR / VEGAS）': 'Transparent PNG image subtitles (FCP7XML, for Premiere / VEGAS)',
    '透明 WebP 图片字幕（目标软件需支持 WebP）': 'Transparent WebP image subtitles (requires WebP support in the target application)',
    '输出范围': 'Export scope',
    '仅字幕': 'Subtitles only',
    '字幕与源媒体': 'Subtitles and source media',
    'PNG 字幕 · FCP 7 XML': 'PNG subtitles · FCP 7 XML',
    'WebP 字幕 · FCP 7 XML': 'WebP subtitles · FCP 7 XML',
    'VEGAS 兼容 XML：': 'VEGAS compatible XML: ',
    '将 ASS 字幕渲染为透明 PNG 图片，连同多轨 XML 导出到工程旁的独立目录。': 'Render ASS subtitles as transparent PNG images and export them with multitrack XML to a separate folder beside the project.',
    '将 ASS 字幕渲染为无损透明 WebP 图片，连同多轨 XML 导出到工程旁的独立目录。目标软件需支持 WebP。': 'Render ASS subtitles as lossless transparent WebP images and export them with multitrack XML to a separate folder beside the project. The target editor must support WebP.',
    'FCP 7 XML 可用于 PR / VEGAS 等剪辑软件；原生文字模式面向 Premiere。': 'FCP 7 XML works in Premiere, VEGAS, and other editors; native text mode targets Premiere.',
    '动态部分输出序列帧，静止部分保持单张 PNG 图片；字幕与 XML 保存在工程旁的新目录。源媒体使用引用，图片模式不包含贴图。': 'Animated sections use image frames; static sections hold one PNG. Images and XML are saved beside the project. Source media is referenced; this mode excludes stickers.',
    '动态部分输出序列帧，静止部分保持单张无损 WebP；字幕与 XML 保存在工程旁的新目录。源媒体使用引用，目标软件需支持 WebP，图片模式不包含贴图。': 'Animated sections use image frames; static sections hold one lossless WebP. Images and XML are saved beside the project. Source media is referenced; the target editor must support WebP. This mode excludes stickers.',
    '正在停止图片字幕导出…': 'Stopping image subtitle export…',
    '图片字幕导出已停止': 'Image subtitle export stopped',
    '正在停止并清理图片字幕任务…': 'Stopping and cleaning up the image subtitle task…',
    '正在准备字幕图片…': 'Preparing subtitle images…',
    '正在保存 XML 与图片素材…': 'Saving XML and image assets…',
    '图片字幕 XML 已保存到工程旁的独立目录': 'Image subtitle XML saved in a separate folder beside the project',
    '请从本地编辑器服务导出图片字幕': 'Export image subtitles from the local editor server',
    '图片字幕请求失败': 'Image subtitle request failed',
    '所选轨道没有可导出的字幕': 'The selected tracks have no subtitles to export',
    '工程或媒体绑定已变更，已停止图片字幕导出': 'The project or media binding changed; image subtitle export stopped',
    '无法查询图片字幕任务': 'Unable to query the image subtitle task',
    '清理尚未完成': 'Cleanup has not finished',
    '工程音量': 'Project volume',
    '整体增益': 'Overall gain',
    '整体增益（dB）': 'Overall gain (dB)',
    '降低 1 dB': 'Decrease by 1 dB',
    '提高 1 dB': 'Increase by 1 dB',
    '参考响度': 'Reference loudness',
    '常见标准：-14 LUFS': 'Common standard: -14 LUFS',
    '播客：-16 LUFS': 'Podcast: -16 LUFS',
    '广播电视：-23 LUFS': 'Broadcast: -23 LUFS',
    '自定义参考响度（LUFS）': 'Custom reference loudness (LUFS)',
    '扩大增益范围': 'Extend gain range',
    '当前增益超出常规范围': 'Current gain is outside the standard range',
    '尚未测量': 'Not measured',
    '原始整段响度': 'Original integrated loudness',
    '调后预计响度': 'Estimated loudness after gain',
    '与参考差值': 'Difference from reference',
    '预计真实峰值': 'Estimated true peak',
    '匹配到参考响度': 'Match reference loudness',
    '重置增益': 'Reset gain',
    '测量响度': 'Measure loudness',
    '重新测量': 'Measure again',
    '监听音量': 'Listening volume',
    '音轨': 'Track',
    '预览音轨': 'Preview audio track',
    '正在核对原片内容': 'Verifying source media',
    '仅切换试听和波形，不更改识别、静音扫描或导出音轨': 'Playback and waveform only. Transcription, silence detection and export keep the project track.',
    '原始试听': 'Original audio',
    '正在准备预览音轨…': 'Preparing preview audio…',
    '无法切换预览音轨，已保留当前音轨': 'Could not switch preview audio. Kept the current track.',
    '响度匹配受峰值等参数影响，可能无法完全一致。': 'Peak levels and other limits may prevent an exact loudness match.',
    '仅调整固定增益，不压缩动态。调后响度为估计值。': 'Fixed gain only, without dynamic compression. Adjusted loudness is estimated.',
    '响度测量需要从启动器打开关联媒体的工程': 'Open a media-bound project through the launcher to measure loudness',
    '正在测量整段媒体…': 'Measuring the whole source…',
    '静音素材：无可用的整体响度': 'Silent source: integrated loudness is unavailable',
    '媒体没有音轨': 'The source has no audio track',
    '测量完成': 'Measurement complete',
    '响度测量失败': 'Loudness measurement failed',
    '响度测量失败，请重新测量': 'Loudness measurement failed; please try again',
    '媒体绑定已改变，请重新测量': 'The media binding changed; please measure again',
    '响度测量返回无效结果': 'Loudness measurement returned an invalid result',
    '预计峰值超过 -1 dBTP，可能削波；请降低增益。': 'Estimated peak exceeds -1 dBTP and may clip; reduce the gain.',
    '播放或操作增益滑块后启用增益预览。': 'Play the media or use the gain slider to enable gain preview.',
    '此媒体来源不支持增益预览，请从启动器打开或导入本地媒体': 'Gain preview is unavailable for this media source; open through the launcher or import local media',
    '当前浏览器不支持音量增益预览': 'This browser does not support gain preview',
    '请点击播放或音量滑块以启用增益预览': 'Click Play or the gain slider to enable gain preview',
    '增益预览未生效': 'Gain preview is not active',
    '无法准备字幕内容': 'Unable to prepare subtitles',
    "ASS 字幕样式": "ASS subtitle styles",
    "配置与使用": "Setup and use",
    "在「工程设置 → 字幕样式」开启 ASS 字幕模式，点击「管理 ASS 样式」。": "Enable ASS subtitle mode in Project settings → Subtitle style, then open Manage ASS styles.",
    "基础样式设置字体、颜色、描边和位置；输出方案关联样式并设置动画。选定「ASS 导出方案」，按需配置副字幕默认槽位，然后保存样式库。": "Base styles define fonts, colors, outlines and placement; output profiles select a style and animations. Choose an ASS export profile, set the extension subtitle slot if needed, and save the style library.",
    "ASS 保留手动换行，超宽文字按画布边距折行。选中主字幕可拖动定位、缩放；用「实际画面预览」核对字体与动画。": "ASS preserves manual line breaks and wraps oversized text within canvas margins. Select a main cue to position or scale it; use Actual frame preview to check fonts and animations.",
    "在「特殊文本格式」选择符号规则：双个符号、单双皆可或无（保留原文）。": "Choose a symbol rule in Special text formats: double symbols, single or double, or none (keep the original text).",
    "**强调**　++放大++　--缩小--　__下划线__　~~删除线~~　%%弱化%%　//斜体//　!!震动!!": "**emphasis**　++larger++　--smaller--　__underline__　~~strike~~　%%subdued%%　//italic//　!!shake!!",
    ">>文字<< 为整句淡入淡出，也可只加一端；!!文字!! 原地震动；{{文字}} 放大出现。句级标记始终放在最外侧，例如 >>++文字++<<；其他格式可从右键「高级操作 → 左右添加字符」插入。": "Use >>text<< for sentence fade-in and fade-out, or add just one end; !!text!! shakes in place; {{text}} pops in. Keep sentence-level markers outermost, for example >>++text++<<; insert other formats from right-click → Advanced operations → Wrap with characters.",
    "预览与交付": "Preview and delivery",
    "导出「ASS（带样式）」保留样式与动画；「烧录视频」把字幕固定到 MP4。关闭 ASS 模式时，按样式库指定的 SRT 烧录样式转换后烧录。": "Export ASS (styled) to retain styles and animations, or Burn video to embed subtitles in an MP4. With ASS mode off, burning converts the current SRT using the library’s assigned SRT burn style.",
    "工程设置随工程保存；样式库单独保存。本机编辑器与 Launcher 共用样式库，便携 HTML 使用浏览器副本。": "Project settings are saved with the project; save the style library separately. The local editor and Launcher share the library, while portable HTML uses a browser copy.",
    "启用与导入": "Enable and import",
    "在「工程设置 → 双语字幕」开启副轨，导入副字幕并检查匹配预览；也可在副轨空白处右键创建。重新导入会替换副轨。": "Enable the extension track in Project settings → Bilingual subtitles. Import subtitles and review the matching preview, or right-click an empty extension lane to create a cue. Reimporting replaces the extension track.",
    "按语言选择单词型或字符型拆分，并选择主轨、副轨或双列显示。关闭双语字幕只隐藏副轨，保留内容与绑定。": "Choose word or character splitting for each language, and main, extension or two-column display. Disabling bilingual subtitles hides the extension track but keeps its content and bindings.",
    "绑定与导出": "Bindings and export",
    "G 绑定，Shift+G 解绑，H 将副字幕时长对齐到绑定的主字幕。自动匹配依据时间，需人工检查；时间联动在工程设置中调整。": "G binds, Shift+G unbinds, and H aligns extension timing to its bound main cue. Automatic matching uses timing and needs review; configure timing linkage in Project settings.",
    "SRT（双语合并）合并主副文本；ASS 可分别设置主副样式。导出前检查显隐、位置和同步，保留工程以便继续编辑。": "SRT (bilingual merged) combines both texts; ASS supports separate main and extension styles. Check visibility, placement and sync before export, and retain the project for further editing.",
    "导出与烧录": "Export and burn",
    "选择格式": "Choose a format",
    "工程 .mosp：继续编辑；SRT：文字与时间码；ASS：样式与动画；OTIO / OTIOZ：交付时间线。烧录视频生成带字幕的 MP4。": "Project .mosp: continued editing; SRT: text and timing; ASS: styles and animations; OTIO / OTIOZ: timelines. Burn video produces an MP4 with embedded subtitles.",
    "「保存 / 另存为」管理工程写回位置；「导出工程」下载副本。源媒体需另行保留。": "Save / Save as manage the project’s write-back location; Export project downloads a copy. Keep the source media separately.",
    "通过 Launcher / 本机服务器打开工程并绑定媒体，点击「导出工程」右侧的「烧录视频」，选择新的 MP4 文件，等待生成后检查音画同步。": "Open the project through Launcher / the local server with bound media. Click Burn video to the right of Export project, choose a new MP4 file, and check audio/video sync after generation.",
    "开启 ASS 模式使用当前 ASS 方案；关闭时将当前 SRT 按样式库指定的 SRT 烧录样式转为 ASS。进度窗口可停止任务；更换工程或媒体后旧任务失效。": "ASS mode uses the current ASS profile; otherwise the current SRT is converted with the library’s assigned SRT burn style. Stop a task in its progress window; switching the project or media invalidates the old task.",
    "需要已绑定的视频源、支持 libass 的 FFmpeg、FFprobe 和浏览器文件保存选择器；便携页面或仅上传到浏览器的媒体不可用。烧录会重新编码。": "Requires a bound video source, FFmpeg with libass, FFprobe and a browser file save picker. Unavailable for portable pages or browser-only media. Burning re-encodes the video.",
    "纯音频可用「更多导出 → 生成绿幕视频」；在全局设置的「绿幕视频导出」中选择是否附带音轨。": "For audio projects, use More exports → Generate green-screen video. Choose whether to include audio under Green-screen video export in global settings.",
    "去空隙导出": "Gap-removed export",
    "「重组后视频」按安全切点流复制，可能保留额外画面，可导出匹配结果视频的 SRT。「重组后烧录视频」解码后精确裁剪，使用去空隙字幕的收缩时间轴。": "Rebuilt video copies streams at safe cut points and may retain extra footage; export its matching SRT when needed. Rebuilt subtitled video precisely cuts decoded media and uses the shortened subtitle timeline.",
    "创建与编辑": "Create and edit",
    "按 M 或点击波形「标记编辑」，打开「标记与区段」。可创建单点标记或有起止时间的区段，填写名称、备注和颜色。": "Press M or click Marker editing in the waveform, then open Markers and ranges. Create a point marker or a timed range with a name, note and color.",
    "点击列表，或双击 / 右键波形标记进行编辑，完成后点击「完成」。批量删除前检查筛选与选中范围；支持撤销。": "Click a list item, or double-click / right-click a waveform marker to edit, then click Done. Check filters and selection before batch deletion; undo is supported.",
    "AI 复核": "AI review",
    "根据 AI 标记试听并复核原媒体。待复核区段可启用或取消去空隙静音，作为独立来源保存。": "Listen to the original media and review AI markers. Pending review ranges can enable or disable gap-removal muting, saved as a separate source.",
    "确认标记、删除标记和修改空隙是不同操作；确认复核状态不会实际剪切媒体。导出前检查保留区间。": "Confirming a marker, deleting it and modifying gaps are separate operations. Confirming review status does not cut the media. Check the retained ranges before export.",
    "FFmpeg 将重新编码源视频并烧录当前字幕；长视频可能需要较长时间。": "FFmpeg will re-encode the source video with current subtitles; long videos may take a while.",
    "将当前字幕烧录进源视频；关闭 ASS 模式时使用样式库指定的 SRT 烧录样式，输出 MP4。": "Burn current subtitles into the source video as MP4; with ASS mode off, use the library’s assigned SRT burn style.",
    '主字幕 ASS 定位': 'Main ASS cue positioning',
    '逐句 ASS 定位': 'Per-cue ASS positioning',
    '重置定位': 'Reset position', '重置大小': 'Reset size', '倍率': 'Scale',
    'ASS 字幕缩放倍率': 'ASS subtitle scale multiplier',
    'ASS 锚点 X': 'ASS anchor X', 'ASS 锚点 Y': 'ASS anchor Y',
    '选择主字幕，选中后拖动 ASS 位置': 'Select the main cue, then drag its ASS position',
    '请输入有限坐标': 'Enter a finite coordinate',
    'PlayRes 坐标；方向键微调，Shift：10 像素；重置恢复全局排布': 'PlayRes coordinates; arrow keys adjust, Shift: 10 pixels; reset restores global layout',
    '调整主字幕大小（左上角）': 'Resize main subtitle (top left corner)',
    '调整主字幕大小（右上角）': 'Resize main subtitle (top right corner)',
    '调整主字幕大小（左下角）': 'Resize main subtitle (bottom left corner)',
    '调整主字幕大小（右下角）': 'Resize main subtitle (bottom right corner)',

    '导入 ▾': 'Import ▾',
    '视频缩略图': 'Video thumbnails',
    '在波形上方显示视频缩略图导航；本机 Server 绑定视频时可用': 'Show video thumbnail navigation above the waveform when video is bound to the local Server',
    '视频缩略图导航，点击或拖动定位': 'Video thumbnail navigation; click or drag to seek',
    '铺满画面带': 'Film strip',
    '关键帧标记': 'Keyframe marks',
    '隐藏画面带': 'Hidden',
    '显示关键帧标记': 'Showing keyframe marks',
    '实时生成补间': 'Generate in-between frames live',
    '悬浮显示完整字幕文本': 'Show full subtitle text on hover',
    '双语副字幕显示颜色': 'Show bilingual secondary subtitle colors',
    '铺满模式下为当前视图实时解码缺失的画面格；关闭后只读取并显示已有缓存画面。关键帧标记模式不参与实时解码': 'Decode missing frames live for the current film strip view; when disabled, show cached frames only. Keyframe marks do not decode in-between frames.',
    '打开全局设置的播放预览页': 'Open Playback & preview in Global settings',
    '字词码': 'Timed words',
    '自动适配高度': 'Auto-fit height',
    '自动适配每行长度': 'Auto-fit row length',
    '双语': 'Bilingual',
    '重叠': 'Overlap',
    '功能': 'Features',
    '字词': 'Words',
    "标记": "Marker",
    '启用字词时间码时使用的波形行高度': 'Waveform row height when timed words are enabled',
    '启用字词时间码时使用的波形每行长度': 'Waveform row length when timed words are enabled',
    '启用字词时间码时，仅在当前行高或每行长度小于预设值时增大；关闭后恢复原值。': 'Enabling timed words increases row height or length only when below these presets; disabling restores the previous values.',
    '双语字幕：显示副字幕轨；显示方式与行高在工程设置 → 双语字幕中配置': 'Bilingual subtitles: show the secondary track; configure display and row height in Project settings → Bilingual subtitles',
    '允许字幕重叠：开启后可在叠加轨创建与主字幕时间重叠的叠加字幕': 'Allow subtitle overlap: create overlay cues overlapping the main track',
    '切换 ASS 字幕模式': 'Toggle ASS subtitle mode',
    '淡紫': 'Lavender',
    '白': 'White',
    '显示备注': 'Show notes',
    '字词与标记': 'Words and markers',
    '启用表情包': 'Enable stickers',
    '关闭后不影响工程里已设置的表情包数据，重新开启即可恢复预览与分配。': 'Existing sticker data in the project is kept; re-enable to restore preview and assignment.',
    '烧录显示位置': 'Sticker burn-in placement',
    '表情包背景': 'Sticker background',
    '自定义表情包背景': 'Custom sticker background',
    '开启后预览与烧录在表情包图片的实际显示区域绘制所配底衬；关闭时保持默认表现': 'When enabled, previews and burned videos draw the configured backdrop over the sticker image area; disabled keeps the default look',
    '背景颜色': 'Background color',
    '底衬颜色': 'Backdrop color',
    '不透明度': 'Opacity',
    '底衬垫在表情包图片的 contain 显示矩形上，贴纸透明区域透出底衬颜色，预览与烧录一致；开启后舞台小窗的默认阴影与圆角一并取消。': 'The backdrop sits under the sticker’s contain-fit image rect, showing through transparent pixels; previews and burned videos match. When enabled, the stage window drops its default shadow and rounded corners.',
    '烧录视频时的表情包位置': 'Sticker placement for burned-in videos',
    '固定位置（预览层设定框）': 'Fixed position (preview layer box)',
    '字幕第一个字左侧': 'Left of the first subtitle character',
    '「字幕第一个字左侧」按 ASS 字幕的实际位置贴放，主字幕与叠加字幕轨都参与（同屏时贴主字幕左侧）；SRT 字幕、字幕重叠 / 句间空隙 / 特殊排版无法贴放时自动回退固定位置。同屏多张表情包时固定位置为居中叠放（预览是垂直堆叠）。预览层始终显示固定位置，最终以烧录结果为准。': '“Left of the first subtitle character” places stickers next to each ASS subtitle at its actual position; both the main and overlay subtitle tracks take part (the main track wins when both are on screen). SRT subtitles, overlapping cues, gaps, or unsupported layouts fall back to the fixed position. With multiple stickers on screen the fixed position stacks them centered (the preview stacks them vertically). The preview layer always shows the fixed position; the burned video is the source of truth.',
    '显示语言': 'Display language',
    '关闭覆盖时使用': 'Disabling the override uses the ',
    '，不把默认路径写入工程。': ' without writing that path into the project.',
    '打开全局设置的表情包页': 'Open the sticker page in Global settings',
    '名称配色在': 'Speaker name colors are adjusted in ',
    '说话人名称和显示色在管理区修改，随工程保存。普通分类色可在': 'Speaker names and display colors are edited in the manager and saved with the project. Category colors can be adjusted in ',
    '中调整；色板是本机偏好，随编辑器复用。': '; the palette is a personal preference reused across sessions.',
    '打开全局设置的调色板页': 'Open the palette page in Global settings',
    '工程颜色的呈现与说话人映射在': 'Project color presentation and speaker mappings are configured in ',
    '可以在': 'Configure the speaker mapping toggle and related options in ',
    '中配置说话人映射开关等。': '.',
    '调整主字幕时间…': 'Shift selected main subtitles…',
    '导入或导出工作区': 'Import or export workspaces',
    '导出 SRT 字幕': 'Export SRT subtitles',
    '导出 ASS 字幕': 'Export ASS subtitles',
    '导出纯文本 TXT': 'Export plain text (TXT)',
    '导出 FCP7 XML': 'Export FCP7 XML',
    '导出 Lottie': 'Export Lottie',
    '导出 OGraf': 'Export OGraf',
    '工程表情包': 'Project stickers',
    '快捷键设置': 'Keyboard shortcut settings',
    '保存与备份设置': 'Save and backup settings',
    '字幕导出设置': 'Subtitle export settings',
    '更多导出设置': 'More export settings',
    '全局表情包': 'Global stickers',
    '颜色与说话人': 'Colors and speakers',
    '中配置，随当前工程保存。': ' and are saved with the current project.',
    '打开工程设置的颜色与说话人页': 'Open the colors-and-speakers page in Project settings',
    '调色板': 'Palette', '视频预览': 'Video preview',
    '功能区': 'Functional areas',
    '波形区用于查看音频和调整时间，编辑区用于修改字幕，字幕列表用于浏览、筛选与选择字幕。': 'Use the waveform area to view audio and adjust timing, the editor to edit subtitles, and the subtitle list to browse, filter and select subtitles.',
    '也可点击各功能区右上角的 ⚙️ 按钮配置。': 'You can also configure each area with the ⚙️ button at its top right.',
    '波形区': 'Waveform area',
    '编辑区': 'Editing area',
    '工程设置': 'Project settings',
    '外部 Agent 只读配对': 'External agent read-only pairing',
    '接线试用：允许本机 Agent 读取此窗口的主轨、拓展轨及其选区，并发送只读探测，有效期 10 分钟。': 'Preview: allow a local agent to read the main and overlay tracks and their selection in this window, and send read-only probes, for up to 10 minutes.',
    '打开工程时，没选文件就取消会保留授权。进入工程加载后（即使失败或取消）、关闭或刷新时，本窗口会停发回执并请求撤销。': 'Canceling Open Project before choosing a file keeps access. Once loading begins (even if it fails or is canceled), or when this window closes or reloads, it stops replying and requests revocation.',
    '撤销与传输说明': 'About revocation and delivery',
    '撤销生效或租约到期后，服务端才拒绝原授权；撤销未确认时，已发出的请求仍可能被处理。服务端最多等待 5 秒接收有效交付确认，这不是端到端时限。撤销确认会等待服务端写入完成或失败，不代表客户端已读完；已交给传输的内容无法收回。': 'The server rejects the old grant once revocation takes effect or the lease expires. While revocation is unconfirmed, requests already sent can still be processed. The server waits up to 5 seconds for valid delivery confirmation, not for end-to-end delivery. Revocation confirmation waits for the server to finish writing or fail; the client may still be reading. Data already handed to the transport cannot be recalled.',
    '本机批准码': 'Local approval code',
    '允许读取每次请求指定的双语轨（即使隐藏或停用）': 'Allow the bilingual track named in each request, even if hidden or disabled',
    '授权此窗口': 'Authorize this window',
    '撤销授权': 'Revoke access',
    '重试撤销': 'Retry revocation',
    '配对凭据（仅提供给你信任的 Agent）': 'Pairing credential (share only with an agent you trust)',
    '正在配对。': 'Pairing…',
    '已授权只读访问。': 'Read-only access granted.',
    '已授权只读访问；每次指定的双语轨也可读取。': 'Read-only access granted, including the bilingual track when explicitly requested.',
    '已暂停本窗口回执，正在等待服务端确认撤销。': 'This window has paused replies. Waiting for the server to confirm revocation.',
    '服务端已确认撤销。': 'The server confirmed revocation.',
    '连接丢失或未收到确认。服务端撤销尚未确认；本窗口不会继续发送回执。': 'Connection lost or no acknowledgment received. Server revocation is unconfirmed; this window will not send further replies.',
    '已达配对窗口上限，请关闭或撤销其他配对后重试。': 'The paired window limit was reached. Close or revoke another pairing and try again.',
    '配对被拒绝，请检查本机批准码。': 'Pairing denied. Check the local approval code.',
    '连接丢失，未建立可用配对。请重试。': 'The connection was lost and no usable pairing was established. Try again.',
    '配对未完成；服务端已确认撤销。你可以重新配对。': 'Pairing did not complete; the server confirmed revocation. You can pair again.',
    '打开工程设置窗口': 'Open project settings',
    '关闭工程设置窗口': 'Close project settings',
    '工程设置分区': 'Project settings sections',
    '通用编辑': 'General editing',
    '高级编辑': 'Advanced editing',
    '选择': 'Select',
    '定位': 'Navigation',
    '拖动': 'Dragging',
    '边界拖动': 'Boundary dragging',
    '时间显示': 'Time display',
    '帧分隔符': 'Frame separator',
    '时间与语言': 'Time and language',
    '字幕轨道': 'Subtitle track',
    '自定义颜色': 'Custom color',
    '字幕导出': 'Subtitle export',
    'SRT 导出': 'SRT export',
    'OTIO 导出': 'OTIO Export',
    '更多导出': 'More exports',
    '关于': 'About',
    '开发者': 'Developer',
    '调整时间…': 'Adjust timing…',
    '调整字幕时间': 'Adjust subtitle timing',
    '对选中的字幕整体平移时间范围；正数后移，负数前移。越出媒体范围或挤占其它字幕时会整批拒绝。': 'Shift the selected cues together. Positive values move them later; negative values move them earlier. The whole operation is rejected if cues would leave the media or overlap other subtitles.',
    '偏移量（ms）': 'Offset (ms)',
    '应用版本': 'Application version',
    '编辑器性能诊断': 'Editor performance diagnostics',
    '开启后复现卡顿，再回来复制诊断。仅在当前页面暂存计时，关闭即清除，不会上传。': 'Enable this, reproduce the slowdown, then return to copy diagnostics. Timings are kept in this page, cleared when disabled, and never uploaded.',
    '性能诊断报告': 'Performance diagnostic report',
    '发布与文档': 'Releases and documentation',
    '新功能': 'What’s New',
    '更新日志': 'Release notes',
    '官网': 'Website',
    '临时通知': 'Temporary notifications',
    '打开官网 ↗': 'Open website ↗',
    '文档': 'Documentation',
    '打开发布页 ↗': 'Open release page ↗',
    '打开文档 ↗': 'Open documentation ↗',
    '视频教程': 'Video tutorials',
    '中文教程（Bilibili）': 'Chinese tutorial (Bilibili)',
    '观看视频 ↗': 'Watch video ↗',
    '项目与社区': 'Project and community',
    'GitHub 仓库': 'GitHub repository',
    '星标': 'Star',
    '⭐️ 一键加星': '⭐️ Add Star',
    '⭐️ 感谢你的星星！': '⭐️ Thanks!',
    '打开仓库 ↗': 'Open repository ↗',
    '加入社区 ↗': 'Join community ↗',
    '打开小店 ↗': 'Open shop ↗',
    '请我喝杯咖啡 ↗': 'Buy me a coffee ↗',
    '打开主页 ↗': 'Open profile ↗',
    'Follow ↗': 'Follow ↗',
    '来自 Moy 的用爱发电 ❤️': 'Made with love by Moy ❤️',
    'QQ 交流群': 'QQ group',
    '加入群聊 ↗': 'Join group ↗',
    '设静音': 'Set mute',
    '已静音': 'Muted',
    '部分静音': 'Partially muted',
    '取消原静音': 'Remove previous mute',
    '静音区段': 'Mute region',
    '取消静音': 'Unmute',
    '已移除': 'Removed',
    '已恢复': 'Restored',
    '恢复': 'Restore',
    '移除': 'Remove',
    '恢复此区段声音；字幕启用状态单独设置': 'Restore audio in this region; subtitle visibility is controlled separately',
    '移除此区段声音': 'Remove audio in this region',
    '已移除 AI 区段声音': 'Removed audio in the AI region',
    '已恢复 AI 区段声音': 'Restored audio in the AI region',
    '部分移除': 'Partially removed',
    '取消会仅撤销此 AI 复核项的静音来源': 'Cancel only removes the mute source for this AI review item',
    '此复核区段已被编辑；点击仅撤销旧范围的 AI 静音来源': 'This review region was edited; clicking removes only its previous AI mute range',
    '静音此 AI 复核项对应的媒体区段': 'Mute the media region linked to this AI review item',
    'AI 复核区段已移除': 'AI review region removed',
    'AI 复核区段已部分移除': 'AI review region partially removed',
    '已静音 AI 复核区段': 'Muted the AI review region',
    '已取消 AI 复核静音': 'Unmuted the AI review region',
    'B 站小店赞助': 'Bilibili shop',
    '作者 Bilibili 主页': 'Author’s Bilibili profile',
    '待补充': 'To be added',
    '默认文件夹': 'Default folder',
    '默认目录': 'Default directory',
    '全局默认目录': 'Global default directory',
    '工程目录': 'Project directory',
    '表情包目录': 'Sticker directory',
    '表情包功能': 'Sticker feature',
    '对齐到帧': 'Snap to frames',
    '当前工程的 FPS 和时间单位在': 'The current project’s FPS and time unit are configured in ',
    '你可以在': 'You can configure the subtitle language type in ',
    '中配置。': '.',
    '中配置字幕的语言类型。': '.',
    '消息提示': 'Notifications',
    '消息提示显示位置': 'Notification display position',
    '上方': 'Top center',
    '右上方': 'Top right',
    '右下方': 'Bottom right',
    '消息提示位置已更新': 'Notification position updated',
    '空隙': 'Gap',
    '空隙（未激活）': 'Gap (inactive)',
    "英文按词拆，中文按字拆。": "English splits by word; Chinese splits by character.",
    '显示字词时间码': 'Show word timings', '显示标记轨道': 'Show marker track',
    '预设符号': 'Preset symbols',
    '搜索命令': 'Search commands', '搜索命令…': 'Search commands…',
    '选中文字切换强调': 'Toggle emphasis on selected text',
    '选中文字切换斜体': 'Toggle italics on selected text',
    '选中文字切换弱化': 'Toggle muted style on selected text',
    '文字格式快捷键必须包含 Ctrl/Cmd': 'Formatting shortcuts must include Ctrl/Cmd',
    '命令面板': 'Command palette', '可用命令': 'Available commands',
    '未找到匹配的命令': 'No matching commands', '最近使用': 'Recent',
    '无法执行命令': 'Unable to run command',
    '文件与工程': 'Files & projects', '另存为': 'Save as',
    '后退': 'Step back', '前进': 'Step forward', '跳到开头': 'Jump to start', '跳到结尾': 'Jump to end',
    '视图与工具': 'View & tools', '多行波形': 'Multiline waveform', '单行波形': 'Single-line waveform',
    '重叠字幕': 'Overlapping subtitles', '标记编辑': 'Marker editing', '列表跟随播放': 'Follow playback in subtitle list',
    '选择工作区': 'Choose workspace', '工具面板': 'Tool panels', "标记与区段": "Markers and regions",
    '设置与帮助': 'Settings & help', '拆分与合并': 'Split & merge', "播放预览": "Playback & preview",
    '搜索设置…': 'Search settings…',
    '搜索设置（跨全局设置与工程设置）': 'Search settings (across global and project settings)',
    '设置搜索结果': 'Settings search results',
    '选择结果以跳转': 'Select a result to navigate',
    '未找到匹配的设置': 'No matching settings',
    '应用': 'Apply',
    '覆盖默认文件夹': 'Override the default folder',
    '外观与显示内容': 'Appearance and content',
    '工程设置中的覆盖目录优先；清空覆盖后恢复使用默认目录。': 'The project override takes priority; clearing it restores the default folder.',
    '便携编辑器保存目录配置；读取本地图片需要 Server 编辑器。': 'The portable editor saves directory settings; reading local images requires the Server editor.',
    '正在读取并验证表情包目录…': 'Reading and validating the sticker directory…',
    '目录配置已保存。': 'Directory settings saved.',
    '「高级编辑」中调节，默认 50ms': 'under “Advanced editing” in Global settings; the default is 50 ms',
    '开启预览说话人会默认勾选导出名称；之后可在此独立调整。': 'Enabling speaker preview also enables speaker export labels; this can be changed independently here.',
    '预览姓名和导出姓名分别控制；切换用途或色数不会改变这两个开关。': 'Preview and exported names have separate switches. Changing the marking purpose or palette size leaves both switches unchanged.',
    '打开波形区设置': 'Open waveform area settings',
    '打开编辑区设置': 'Open editing-area settings',
    "配置 OTIO 导出": "Configure OTIO exports",
    "OTIO 导出选项…": "OTIO export options…",
    "格式参数": "Format options",
    "ASS 导出沿用字幕样式与颜色配置。": "ASS exports use the subtitle style and color settings.",
    "配置字幕样式": "Configure subtitle styles",
    "配置颜色与说话人": "Configure colors and speakers",
    "这些选项同时用于原时间线和去空隙版本。": "These options apply to both source and gap-removed timelines.",
    "轨道、尺寸与帧率在各格式的导出确认窗中配置；打开后仍需确认才会导出。": "Choose tracks, dimensions, and frame rate in each format’s export dialog. Opening a dialog does not start exporting.",
    "Lottie 导出参数…": "Lottie export options…",
    "OGraf 导出参数…": "OGraf export options…",
    "FCP 7 XML 导出参数…": "FCP 7 XML export options…",
    "配置导出说话人名称": "Configure exported speaker names",
    "开启预览说话人会默认勾选导出名称；之后可在导出设置中独立调整。": "Enabling speaker names in preview also enables exported names by default. You can then change the export setting independently.",
    "选择与定位": "Selection and navigation",
    "波形拖动": "Waveform dragging",
    "按键微调": "Keyboard adjustments",
    "空隙修正": "Gap corrections",
    "预览": "Preview",
    "播放控制": "Playback controls",
    "跟随": "Following",
    "联动": "Linked editing",
    "字幕管理": "Subtitle management",
    "打开静音空隙工具窗": "Open silent-gap tools",
    "配置空隙跳过播放": "Configure gap skipping",
    "更多播放设置": "More playback settings",
    "字幕微调幅度用于编辑；播放跳转时长在": "Subtitle adjustments affect editing; the playback seek step is configured in",
    "中设置。": ".",
    "工具栏「跟随播放」可定位播放头并恢复跟随。": "Follow playback in the toolbar locates the playhead and resumes following.",
    "双语开启时，仅在当前行高小于预设值时增大；关闭后恢复原值。单轨行高在波形设置中配置。": "Enabling bilingual subtitles increases row height only when below this preset; disabling restores the previous value. Configure single-track height in waveform settings.",
    "单轨使用此行高；双语行高在双语字幕设置中配置。": "This row height applies to a single track; configure bilingual height in bilingual subtitle settings.",
    "区域设置": "Region settings",
    "打开": "Open",
    "调整波形外观、显示内容与空隙跳过播放。": "Adjust waveform appearance, visible content, and gap skipping.",
    "显示内容与按键行为": "Visible controls and key behavior",
    "筛选、显示列与自动滚动": "Filters, columns, and auto-scrolling",
    "配置主副轨显示、语言与联动。": "Configure main and secondary track display, languages, and linked editing.",
    "导入或导出布局；本机工作区可从工具栏保存。": "Import or export layouts; save local workspaces from the toolbar.",
    "工作区布局随工程保存；保存到本机工作区供其他工程复用，导入导出用于迁移布局。": "Layouts are saved with the project. Save a local workspace to reuse it across projects, or import and export layouts to transfer them.",
    "个人偏好：界面主题、强调色与语言在本机复用。": "Personal preference: theme, accent color, and language are reused on this device.",
    "个人偏好：选择、拖动和按键习惯在本机复用，不修改字幕内容。": "Personal preference: selection, dragging, and keyboard habits are reused on this device without changing subtitle content.",
    "个人偏好：预览开关与播放习惯在本机复用。": "Personal preference: preview toggles and playback habits are reused on this device.",
    "字幕字体、颜色和背景随当前工程保存；ASS 预览模式与特殊文本规则为个人偏好。": "Subtitle fonts, colors, and backgrounds are saved with the project. ASS preview mode and special text rules are personal preferences.",
    "颜色呈现与说话人映射随当前工程保存；自定义色板和导出名称选项为个人偏好。": "Color presentation and speaker mappings are saved with the project. The custom palette and export name options are personal preferences.",
    "时间单位与 FPS 随当前工程保存；帧吸附与时间码分隔符为个人偏好。": "Time unit and FPS are saved with the project. Frame snapping and the timecode separator are personal preferences.",
    "个人偏好：拆分与合并规则在本机复用；双语字幕语言类型随工程保存。": "Personal preference: split and merge rules are reused on this device. Bilingual subtitle language types are saved with the project.",
    "个人偏好：导出选项在本机复用；只影响输出结果，不修改原字幕。": "Personal preference: export options are reused on this device and affect output without changing source subtitles.",
    "个人偏好：保存与备份习惯在本机复用，可用性取决于当前工程绑定。": "Personal preference: save and backup habits are reused on this device. Availability depends on the current project binding.",
    "素材根目录按现有工程与本机打开方式使用；导出策略为个人偏好。": "The asset root follows the existing project and local opening workflow. Export strategy is a personal preference.",
    "临时显示：打开另一工程后关闭。": "Temporary view: disabled when another project is opened.",
    "当前工程：只控制播放跳过，导出选项另行设置。": "Current project: controls playback skipping only; export options are configured separately.",
    "打开波形设置": "Open waveform settings",
    "打开当前字幕设置": "Open current subtitle settings",
    "打开字幕列表设置": "Open subtitle list settings",
    "打开工作区配置设置": "Open workspace configuration",
    '字词时间码': 'Word timings',
    '外观': 'Appearance',
    '字词时间码：临时查看和调整主字幕已有的字词时间范围；快捷键 Q，也可在工程设置 → 字幕轨道中切换': 'Word timings: temporarily view and adjust existing main-subtitle timings; press Q or use Project settings → Subtitle tracks.',
    '标记编辑：快捷键 M；启用后显示「标记与区段」入口并允许编辑标记与区段': 'Marker editing: press M; when enabled, show Markers and regions and allow editing.',
    '临时查看和调整主字幕已有的字词时间范围；快捷键 Q，与波形工具栏 🔤 联动；打开另一工程后关闭': 'Temporarily view and adjust existing main-subtitle word timings; shortcut Q is linked to the waveform toolbar and is disabled when another project opens.',
    '启用标记编辑（快捷键 M）：显示「标记与区段」入口并允许编辑标记与区段': 'Enable marker editing (M): show Markers and regions and allow editing.',
    '在波形副轨空白处右键创建副字幕，或从下方「字幕管理」导入 SRT。': 'Right-click an empty area of the secondary waveform lane to create a subtitle, or import SRT from Subtitle management below.',
    '需要已开启双语字幕且主副轨都有字幕': 'Bilingual subtitles must be enabled, with subtitles on both the main and secondary tracks.',
    '选择 ASS 导出和预览中，颜色字幕的应用方式；「不生效」时所有颜色字幕使用统一样式': 'Choose how colored subtitles apply in ASS exports and previews; “No effect” uses one style for all colored subtitles.',
    '需要启用「颜色对应说话人」；勾选「': 'Enable “Map colors to speakers”; select “',
    '先分配说话人，并勾选「': 'Assign a speaker, then select “',
    '」。': '”.',
    '打开全局设置的自定义颜色页': 'Open the custom colors page in Global settings',
    '关闭后隐藏「预览表情包」开关，右键菜单不再提供分配表情包；工程内已有表情包数据保留': 'When disabled, hide the sticker preview toggle and remove sticker assignment from the context menu; existing project sticker data remains.',
    '波形来源：默认使用媒体旁 .ReaPeaks 的最细 wave 层（缺数据时自动回退内置缓存）；需要时可切回内置': 'Waveform source: use the finest wave layer from the media’s .ReaPeaks by default; fall back to the built-in cache if missing or switch to built-in as needed.',
    '临时查看和调整主字幕已有的字词时间范围；一个块可能包含多个共享时间的字词': 'Temporarily view and edit existing main subtitle word timings; one block may contain several words sharing a time range',
    '高级操作': 'Advanced actions',
    '字词拆成字幕…': 'Split words into subtitles…',
    '字词拆成字幕': 'Split words into subtitles',
    '确认转换': 'Confirm conversion',
    '此操作会使用字词时间码来生成拆碎后的字幕块，将完整的句子变成一个一个单词逐个显示。': 'This uses word timings to split each complete sentence into individual word subtitles shown one at a time.',
    '如果不满意可以撤销，或者多选字幕块后重新合并。': 'You can undo the result or select multiple subtitle blocks and merge them again.',
    '请确认你需要这个效果再使用。': 'Use this only if this is the result you need.',
    '调整字词起点': 'Adjust timed text start',
    '调整字词终点': 'Adjust timed text end',
    '拖动调整贴合字词边界（两侧一起移动）': 'Drag the shared timed text boundary',

    '开启「字词时间码」后，可以查看和调整主字幕的字词时间。Q 快速切换开关。': 'Enable Word timings to view and adjust the main subtitle word timings. Q toggles this mode.',
    '显示字词时间码时，可在右键菜单的「高级操作」中，将选中字幕的字词逐个转为独立字幕。': 'While word timings are shown, use Advanced actions in the context menu to convert the selected subtitle word blocks into separate subtitles.',
    '此操作会替换选中的整句结构，并解除相关副字幕绑定；副字幕内容与时间保留。字词范围可能更短，产生更多空隙。新增文字可能共用旧时间范围，没有重新对齐音频。每个块转为一条字幕，不按字数细分时间。可通过撤销恢复，不提供反向转换工具。': 'This replaces selected sentence structures and removes their secondary subtitle bindings, keeping secondary text and timing. Word ranges may be shorter and leave more gaps. Added text may share an old range and has not been realigned to audio. Each block becomes one subtitle; timing is not subdivided by character count. Undo is available; there is no reverse conversion tool.',
    '媒体标记': 'Media markers',
    '新区段': 'New region',
    '拖动调整区段起点': 'Drag to adjust region start',
    '拖动调整区段终点': 'Drag to adjust region end',
    '品红': 'Fuchsia', '天蓝': 'Sky blue', '可可': 'Cocoa',
    '把每条字幕的文本与时间作为标记写入时间线片段（备注标注为 MAW 字幕）': 'Write subtitle text and timing onto timeline clips (notes identify MAW subtitles)',
    "打开「标记与区段」管理窗：查看、筛选、编辑通用标记与区段（含 AI 复核项）": "Open markers and regions: view, filter and edit annotations, including AI review items",
    "关闭标记与区段工具窗": "Close markers and regions",
    "在播放头添加标记": "Add marker at playhead",
    "批量选择": "Batch select",
    "退出批量选择": "Exit batch selection",
    "全选": "Select all",
    "取消全选": "Deselect all",
    "批量删除": "Delete selected",
    "批量删除标记与区段": "Delete selected markers and regions",
    "仅选择当前筛选结果": "Select only the current filtered results",
    "选择此标记或区段": "Select this marker or region",
    "尚无标记；双击波形顶部标记轨道的空白处可添加标记，横向拖动可创建区段。": "No markers yet. Double-click empty space in the marker lane above the waveform to add a marker, or drag horizontally to create a region.",
    "按名称或备注搜索": "Search names or notes",
    "复核": "Review",
    "待复核": "Pending review",
    "已确认": "Confirmed",
    "普通标记": "No review status",
    "点击列表项定位试听 · Esc 关闭": "Click an item to seek and listen · Esc to close",
    "区段": "Region",
    "将工程标记一并写入": "Include project markers and regions",
    "把工程「标记与区段」（含名称与备注）作为标记写入时间线片段": "Write project markers and regions, including names and notes, onto timeline clips",
    "没有符合当前过滤条件的标记。": "No markers match the current filters.",
    "标记名称": "Marker name",
    "区段名称": "Region name",
    "自定义颜色（HEX）": "Custom color (HEX)",
    "可选备注": "Optional note",
    "起点 ms": "Start ms",
    "终点 ms": "End ms",
    "时长 ms": "Duration ms",
    "单点标记": "Point marker",
    "定位试听": "Seek and listen",
    "展开编辑此标记（名称 / 颜色 / 备注 / 时间 / 复核）": "Edit this marker: name, color, note, time and review status",
    "没有符合当前搜索 / 过滤条件的标记。": "No markers match the current search or filters.",
    "媒体尚未就绪，无法在播放头添加标记": "Media is not ready; cannot add a marker at the playhead",
    "备注": "Note",
    "类型": "Type",
    "全部": "All",
    "青": "Cyan",
    "橙": "Orange",
    "粉": "Pink",
    "灰": "Gray",
    "棕": "Brown",
    '跟随播放': 'Follow playback',
    '定位当前播放头并恢复字幕跟随；手动翻看后可再次点击': 'Locate the playhead and resume subtitle following; click again after browsing manually',
    '跟随中': 'Following',
    '恢复跟随': 'Resume following',
    '播放时列表会跟随当前字幕；手动翻看后会暂停跟随。': 'The list follows the current subtitle during playback; manual browsing pauses following.',
    '定位当前播放字幕并恢复跟随。': 'Locate the current subtitle and resume following.',
    '播放时列表会跟随当前字幕；手动翻看后可点击恢复跟随。': 'The list follows the current subtitle during playback; click Resume following after browsing manually.',
    '全部展开': 'Expand all',
    '全部收缩': 'Collapse all',
    '选择要对字幕批量执行的文本操作（若处理结尾为空，会保留空字幕行）。': 'Choose a text operation for these subtitles. Subtitle rows remain even if processing leaves them empty.',
    '当前范围：全部字幕': 'Current scope: all subtitles',
    '自动备份': 'Automatic backups',
    '打开备份文件夹': 'Open backup folder',
    '备份间隔': 'Backup interval (minutes)',
    '保留版本数': 'Versions to keep',
    '开启后定时备份，手动保存也创建带时间戳的版本；超出上限清理最早版本。备份位于工程对应的 _maw/备份（英文界面为 backups）。': 'Create scheduled and manual-save snapshots; remove the oldest versions above the limit. Backups are stored in the project’s _maw/backups folder.',
    '工程备份需要本地 Server 绑定工程；浏览器另存为的文件不支持目录备份。': 'Project backups require a project bound to the local server. Files selected with browser Save As do not support directory backups.',
    '撤销': 'Undo', '重做': 'Redo', '撤销失败': 'Could not undo',
    '新建工程': 'New project', '创建一个空白工程': 'Create a blank project',
    '当前有未保存的改动，是否确定新建工程？将丢失未保存内容。': 'There are unsaved changes. Create a new project and discard them?',
    '打开工程': 'Open project',
    '最近工程': 'Recent projects', '自动打开上次工程': 'Automatically open last project',
    '服务器连接已断开': 'Server connection lost',
    '请在 Launcher 中确认服务器状态；当前无法自动保存工程，请使用右上角「导出工程」下载当前工程，避免进度丢失。': 'Check the server status in Launcher. Auto-saving is currently unavailable; use “Export project” in the upper-right corner to download the current project and avoid losing your progress.',
    '导入媒体': 'Import media', '导入字幕': 'Import subtitles', '导入歌词': 'Import lyrics', '选择 .srt 字幕导入': 'Choose an .srt subtitle to import', '选择 .lrc 歌词导入': 'Choose an .lrc lyrics file to import', '保存工程': 'Save project', '另存为…': 'Save as…', '保存': 'Save', '保存成功！': 'Saved!', '保存失败': 'Save failed',
    'item 内容': 'Item content', '字幕内容': 'Subtitle content', '关闭提示': 'Dismiss notification',
    '拖入工程、媒体或 SRT/LRC 字幕开始编辑': 'Drop a project, media, or SRT/LRC subtitles to start editing',
    '拖入媒体后显示波形': 'Drop media to display its waveform',
    '拖入工程或 SRT/LRC 字幕后显示字幕列表': 'Drop a project or SRT/LRC subtitles to display subtitles',
    '松开以加载工程、媒体或 SRT/LRC 字幕': 'Drop to load a project, media, or SRT/LRC subtitles',
    '自动保存': 'Auto-save', '保存间隔': 'Auto-save interval', '秒': 'sec', '说话人': 'Speaker',
    '未分配': 'Unassigned', '未命名说话人': 'Unnamed speaker', '说话人：未分配': 'Speaker: Unassigned',
    '按说话人筛选': 'Filter by speaker', '清除说话人过滤': 'Clear speaker filter',
    '按颜色筛选': 'Filter by color', '分配说话人': 'Assign speaker', '清除说话人': 'Clear speaker',
    '选择此人在当前轨道的全部字幕': "Select this speaker's subtitles in this track",
    '分配说话人槽位': 'Assign speaker slot', '空槽': 'Empty slot', '中调整。': '.',
    '强调色': 'Accent Color', '自定义': 'Custom', '橙色': 'Orange', '品牌色（默认）': 'Brand (default)',
    '显示说话人名称': 'Show speaker names',
    '预览显示说话人': 'Show speakers in preview',
    '颜色对应说话人': 'Map colors to speakers',
    '分隔符': 'Separator',
    '导出带上说话人': 'Include speaker names in exports',
    '需要启用「将颜色映射为说话人」；勾选「': 'Enable “Map colors to speakers”; check “',
    '字幕预览中的说话人名称开启后会自动勾选；导出 SRT 时会附加对应名称及分隔符，只影响导出的 SRT，不会改动工程里的字幕文本。': 'This is checked automatically when speaker names are enabled in the subtitle preview; exported SRT includes the matching name and separator, while the project subtitle text remains unchanged.',
    '导出工作台': 'Export workbench',
    '导出字幕': 'Export subtitles', '导出字幕 ▾': 'Export subtitles ▾',
    '导出 SRT/ASS 字幕，或按颜色拆分导出': 'Export SRT/ASS subtitles or split by color',
    '导出完整字幕': 'Export full subtitles', '导出完整字幕（SRT）': 'Export full subtitles (SRT)',
    '导出完整字幕（SRT/ASS）或按颜色分别导出字幕': 'Export full subtitles (SRT/ASS) or separate files by color',
    '完整字幕（SRT）': 'Full subtitles (SRT)', '完整字幕（ASS）': 'Full subtitles (ASS)',
    '完整 SRT 字幕': 'Full SRT subtitles', 'ASS（带样式）': 'ASS (styled)',
    '导出副字幕': 'Export secondary subtitles', '导出当前副字幕轨（SRT）': 'Export the current secondary subtitle track (SRT)',
    '主字幕 SRT': 'Main subtitles SRT', '副字幕 SRT': 'Secondary subtitles SRT',
    '开启后显示副字幕轨，可手动添加或导入第二条字幕。': 'Show a secondary subtitle track when enabled; add subtitles manually or import a second file.',
    '副轨为空，可手动添加或导入': 'Secondary track is empty; add or import subtitles',
    '在波形副轨空白处右键创建副字幕，或从双语字幕设置导入 SRT。': 'Right-click an empty area of the secondary waveform lane to add a subtitle, or import SRT from bilingual subtitle settings.',
    '导入副字幕': 'Import secondary subtitles',
    '编辑器不支持导入 ASS/SSA 字幕。可在 Launcher 的「烧录字幕」中使用。': 'The editor does not support importing ASS/SSA subtitles. Use Burn subtitles in the Launcher.',
    '请选择 SRT 或 LRC 字幕文件。': 'Choose an SRT or LRC subtitle file.',
    '请选择 SRT、LRC、JSON 或 MOSP 文件。': 'Choose an SRT, LRC, JSON, or MOSP file.',
    '导入 SRT 到副轨；已有副字幕时可预览并确认替换': 'Import SRT into the secondary track; preview and confirm replacement of existing subtitles',
    'SRT（双语合并）': 'SRT (bilingual merge)',
    '按两轨实际时间合并；重叠时主字幕在上、副字幕在下': 'Combine both tracks at their actual times; overlapping main text appears above secondary text',
    '按颜色导出字幕': 'Export by color', '按颜色导出字幕（SRT）': 'Export by color (SRT)',
    'SRT（按颜色拆分）': 'SRT (split by color)',
    '导出纯文本（TXT）': 'Export plain text (TXT)',
    '导出工程': 'Export project', '去空隙导出 ▾': 'Export gap-removed ▾',
    '字幕 SRT': 'Subtitle SRT', '时间线 OTIO': 'Timeline OTIO', '时间线 OTIOZ': 'Timeline OTIOZ bundle',
    '表情包 OTIO': 'Sticker OTIO', '表情包 OTIOZ': 'Sticker OTIOZ bundle',
    '同时导出 SRT': 'Also export SRT',
    '导出时间线 OTIO 的同时保存对应的 SRT 字幕文件': 'Save the matching SRT subtitle file alongside the timeline OTIO export',
    '时间线带上表情包': 'Include stickers on the timeline',
    '把表情包作为一条叠加的视频轨道合并进同一个 OTIO 工程，无需再单独导出表情包 OTIO': 'Merge stickers into the same OTIO project as an overlay video track; no separate sticker OTIO export needed',
    '将字幕写为标记': 'Write subtitles as markers',
    '把每条字幕的文本与时间作为标记写入时间线片段': 'Write each subtitle text and timing as markers on the timeline clips',
    'OpenTimeline': 'OpenTimeline', 'OpenTimelineIO': 'OpenTimelineIO', 'OTIO': 'OTIO', '数据': 'Data', '数据文件': 'Data files',
    '彩蛋': 'Easter eggs', '动态图形': 'Dynamic graphics',
    '导出时间线模式': 'Export timeline mode', '去空隙时间线': 'Gap-removed timeline', '原始时间线': 'Source timeline',
    '导出帧率': 'Export frame rate', '写入原生字幕文本对象': 'Write native subtitle text objects',
    '导出 FCP 7 XML': 'Export FCP 7 XML', '导出 XML + 图片': 'Export XML + images',
    '导出形式': 'Export format', 'FCP7XML 工程（PR 可用）': 'FCP7XML project (for PR)',
    'FCP 7 XML 工程和字幕导出': 'Export FCP 7 XML project and subtitles',
    '已保存 {count} 张字幕图片与对应工程 XML 文件': 'Saved {count} subtitle images and the corresponding XML project files',
    '点击打开导出文件夹：': 'Click to open the export folder: ', '无法打开导出文件夹': 'Could not open the export folder',
    '去空隙时间线将字幕和字词时间映射到压缩后的时间线。': 'The gap-removed timeline maps subtitle and word timing to the compressed timeline.',
    '图片尺寸不能超过 33554432 像素': 'Image size cannot exceed 33554432 pixels',
    '自定义图片尺寸需要 16–8192 之间的整数宽高': 'Custom image size needs integer width and height between 16 and 8192',
    '导出 FCP 7 XML 工程文件，供 Premiere、Vegas 等剪辑软件使用。': 'Export an FCP 7 XML project for Premiere, Vegas, and other editing applications.',
    '字幕图片生成进度': 'Subtitle image generation progress',
    '自定义…': 'Custom…', '宽度': 'Width', '高度': 'Height',
    '自定义合成尺寸需要 16–7680 之间的整数宽高': 'Custom canvas size needs integer width and height between 16 and 7680',
    '导出副字幕轨': 'Export secondary subtitle track', '主轨字幕': 'Main-track subtitles',
    '主轨与副轨字幕': 'Main and secondary subtitles', '导出文件名': 'Export filename',
    '导出字幕轨': 'Export subtitle tracks', '叠加轨字幕': 'Overlay-track subtitles',
    '全部字幕轨（各占一轨）': 'All subtitle tracks (one per track)',
    '叠加字幕': 'Overlay subtitles', '允许字幕重叠': 'Allow overlapping subtitles',
    '开启后可在叠加轨创建与主字幕时间重叠的叠加字幕；叠加轨不会与双语字幕建立绑定关系': 'Allow creating overlay subtitles that overlap the main-subtitle timeline; the overlay track does not bind to bilingual subtitles',
    '正在加载工程…': 'Loading project…',
    '🎨 管理 ASS 样式': '🎨 Manage ASS styles', '管理 ASS 样式': 'Manage ASS styles', '打开 ASS 样式库': 'Open the ASS style library',
    'ASS 颜色字幕样式': 'ASS color subtitle style',
    '选择 ASS 导出和预览中，颜色字幕的应用方式；「无影响」时所有颜色字幕使用统一样式': 'Choose how colored subtitles apply in ASS export and preview; with “none”, all colored subtitles use a uniform style',
    '开启后可自定义五种字幕颜色；关闭时使用内置色值': 'Enable to customize the five subtitle colors; built-in colors are used when off',
    '带有颜色的字幕对象会使用对应颜色覆盖掉字幕颜色或描边颜色，取决于': 'Colored subtitle objects override the subtitle or outline color with their assigned color, depending on',
    '中的设置。': 'the setting in',
    '将「字幕样式」中的预览字体应用到 ASS 字体': 'Apply the preview font from subtitle styles to the ASS font',
    '去除间隙': 'Remove gaps',
    '勾选后将字幕和字词时间映射到去除静音空隙后的压缩时间线。': 'Map caption and word timing to the compressed timeline after removing silent gaps.',
    '选择引用原始表情包素材；选择便携模式时，服务器会将素材复制到工程同目录。': 'Reference the original sticker files, or have the server copy them beside the project in portable mode.',
    'Lottie 动态字幕': 'Lottie dynamic captions',
    '导出逐字高亮动态字幕 .lottie（需要以 server-editor 打开并绑定工程文件）': 'Export word-highlight dynamic captions as .lottie (requires server-editor with a bound project file)',
    'OGraf 动态字幕': 'OGraf dynamic captions',
    '导出符合 OGraf 规范的动态字幕包（需要以 server-editor 打开并绑定工程文件）': 'Export an OGraf-compliant dynamic-caption package (requires server-editor with a bound project file)',
    '导出单个 .lottie 文件，可直接拖入 DaVinci Resolve 21 的 Media Pool 或时间线。当前版本使用逐字/逐词高亮，并沿用 MAW 的字幕预览字体、颜色和位置。': 'Export one .lottie file that can be dragged into DaVinci Resolve 21 Media Pool or the timeline. This version uses character/word highlighting and follows the MAW subtitle preview font, color, and position.',
    '副字幕轨': 'Secondary subtitles', '合成尺寸': 'Composition size',
    '1920 × 1080（横屏）': '1920 × 1080 (landscape)', '1080 × 1920（竖屏）': '1080 × 1920 (portrait)',
    '3840 × 2160（4K 横屏）': '3840 × 2160 (4K landscape)',
    '文字渲染': 'Text rendering',
    '文本模式（依赖系统字体）': 'Text mode (requires a system font)',
    '矢量模式（内置字形，文件更大）': 'Vector mode (bundled glyphs, larger file)',
    '文本模式只记录字体名；矢量模式会把当前字幕实际用到的字形轮廓内置到包里，适合中文和未安装相同字体的机器。': 'Text mode records only the font name; vector mode bundles the outlines used by the current captions and is suitable for Chinese or machines without the same font installed.',
    '导出 .lottie': 'Export .lottie',
    '导出符合 OGraf 规范的 .ograf.zip；解压后保持 .ograf.json 与 .mjs 同目录，再把 .ograf.json 拖入 DaVinci Resolve 21。字幕由 Canvas Web Component 渲染。': 'Export an OGraf-compliant .ograf.zip; after extracting, keep the .ograf.json and .mjs together, then drag the .ograf.json into DaVinci Resolve 21. Captions are rendered by a Canvas Web Component.',
    '这是包含两个文件的压缩包，不是可单独使用的 JSON；解压后不要分离或改名。Canvas 使用 Resolve 所在机器的系统字体回退链，适合验证中文显示。': 'This is a two-file archive, not a standalone JSON; do not separate or rename the files after extracting. Canvas uses the system font fallback chain on the Resolve machine, which is useful for checking Chinese text.',
    '导出 .ograf.zip': 'Export .ograf.zip',
    '服务器打包模式不可用：请以 server-editor 打开并绑定工程文件后再导出动态字幕': 'Server packaging is unavailable: open the project via server-editor and bind a project file before exporting dynamic captions',
    '当前模式不可用：动态字幕 .lottie 导出需要以 server-editor 打开并绑定工程文件': 'Unavailable here: dynamic-caption .lottie export requires server-editor with a bound project file',
    '当前副字幕轨没有可导出的字幕': 'The current secondary subtitle track has no exportable subtitles',
    '当前主轨没有可导出的字幕': 'The main subtitle track has no exportable subtitles',
    '正在生成动态字幕 .lottie…': 'Generating dynamic-caption .lottie…',
    '动态字幕 .lottie 已生成': 'Dynamic-caption .lottie generated',
    '动态字幕 .lottie 导出失败': 'Dynamic-caption .lottie export failed',
    '当前模式不可用：OGraf 动态字幕导出需要以 server-editor 打开并绑定工程文件': 'Unavailable here: OGraf dynamic-caption export requires server-editor with a bound project file',
    '正在生成动态字幕 .ograf.zip…': 'Generating dynamic-caption .ograf.zip…',
    '动态字幕 .ograf.zip 已生成；请先解压': 'Dynamic-caption .ograf.zip generated; extract it first',
    '动态字幕 .ograf.zip 导出失败': 'Dynamic-caption .ograf.zip export failed',
    '导出媒体路径缺失': 'Export media path is missing', '导出媒体时长缺失': 'Export media duration is missing',
    '导出文件名无效': 'Export filename is invalid', '导出警告': 'Export warning',
    'FCP 7 XML 可用于 PR / VEGAS 等剪辑软件；原生文字模式面向 Premiere，图片模式需目标软件支持 WebP。': 'FCP 7 XML can be used with PR / VEGAS and other editors. Native text targets Premiere; image mode requires WebP support in the target editor.',
    '原生文本仅作为可选交接数据，不承诺样式或位置还原；SRT 可通过独立按钮导出。未写入原生文本时「导出字幕轨」不生效。': 'Native text is optional handoff data with no style or placement fidelity claim; export SRT with its separate button. Subtitle track choice has no effect unless native text is enabled.',
    '导出 XML': 'Export XML',
    'FCP 7 XML 已保存，SRT 保存已取消': 'FCP 7 XML was saved; SRT save was cancelled',
    '工程文件已更改': 'Project file changed',
    '无法确认保存结果': 'Could not confirm save',
    '本页改动仍保留，已暂停写回。请另存为新文件，或核对磁盘上的工程。': 'Your edits are still here. Saving to the original is paused. Save a copy or check the file on disk.',
    '另存副本…': 'Save a copy…',
    '已发起工程副本下载，请检查下载结果。': 'Project copy download started. Please check your downloads.',
    '请另存为新文件，已有文件未修改。': 'Choose a new filename. The existing file was not changed.',
    '工程已保存，但版本备份未完成。': 'Project saved, but the version backup did not finish.',
    '工程已保存，但未能更新最近工程。': 'Project saved, but recent projects could not be updated.',
    '磁盘空间不足，工程未保存。': 'Not enough disk space. The project was not saved.',
    '写入失败，工程未保存。': 'Write failed. The project was not saved.',
    '备份失败，未写入工程。': 'Backup failed. The project file was not changed.',
    '另一个工程保存操作正在进行，请稍后重试。': 'Another save is in progress. Try again shortly.',
    'FCP 7 XML 已保存，SRT 保存失败': 'FCP 7 XML was saved; SRT save failed',
    'FCP 7 XML 下载已发起，SRT 保存已取消': 'FCP 7 XML download was dispatched; SRT save was cancelled',
    'FCP 7 XML 下载已发起，SRT 保存失败': 'FCP 7 XML download was dispatched; SRT save failed',
    'FCP 7 XML 已保存': 'FCP 7 XML was saved',
    'FCP 7 XML 下载已发起': 'FCP 7 XML download was dispatched',
    'FCP 7 XML 保存已取消': 'FCP 7 XML save was cancelled',
    'FCP 7 XML 保存失败': 'FCP 7 XML save failed',
    'FCP 7 XML 导出失败': 'FCP 7 XML export failed',
    'FFconcat 文件': 'FFconcat file', '保留区域 JSON': 'Kept-regions JSON',
    '重组后视频': 'Reconstructed video',
    '重组后音频': 'Reconstructed audio',
    '视频包含无效的媒体起始时间，请检查源文件后重试': 'The video start time is invalid; check the source file and retry',
    '没有生成有效的视频文件，请检查源文件或保留区间后重试': 'No valid video file was generated; check the source or kept intervals and retry',
    '选择的音轨无效，请重新加载工程后再试': 'The selected audio track is invalid; reload the project and retry',
    '文件已保存，但无法确认临时文件已清理，请重试': 'The file was saved, but temporary file cleanup could not be confirmed; please retry',

    '工程或所选音轨已变更，请重新选择导出文件': 'The project or selected audio track changed; choose the export file again',
    '工程或媒体绑定已变更，请重新打开工程后导出': 'The project or source media changed; reopen the project before exporting',
    '媒体重组需要可用的 FFmpeg 和 FFprobe': 'Media reconstruction requires working FFmpeg and FFprobe tools',
    '媒体重组失败，请检查临时目录是否可用后重试': 'Media reconstruction failed; check that the temporary folder is writable and retry',
    '另一个媒体导出任务正在进行，请完成或停止后再试': 'Another media export is running; finish or stop it before retrying',
    '当前工程没有可重组的音频或视频，请先绑定源文件': 'No source audio or video is available; open the project with its source media first',
    '媒体重组已停止': 'Media reconstruction stopped',
    '无法读取视频信息，请检查源文件及媒体工具': 'Could not read the video; check the source file and media tools',
    '无法读取视频信息，源文件或导出结果可能损坏': 'Could not read the video; the source or exported file may be damaged',
    '无法读取媒体信息，请检查源文件后重试': 'Could not read the media; check the source file and retry',
    '媒体起始时间无效，请检查源文件后重试': 'The media start time is invalid; check the source file and retry',
    '视频重组超时': 'Video reconstruction timed out',
    '无法启动视频重组，请检查媒体工具': 'Could not start video reconstruction; check the media tools',
    '视频重组失败，请检查源文件或缩短保留区间后重试': 'Video reconstruction failed; check the source or shorten the kept intervals and retry',
    '导出的视频未通过校验，请检查源文件或更换保留区间后重试': 'The exported video could not be verified; check the source or change the kept intervals and retry',
    '导出结果的媒体流与源视频不一致，未保存结果；请避免过短的保留区间': 'The exported media streams differ from the source video, so the result was not saved; avoid very short kept intervals',
    '读取音频信息失败：媒体信息过大': 'Could not read audio information: the media information is too large',
    '无法关闭音频处理进程': 'Could not stop audio processing',
    '无法读取音频文件，请检查文件是否完整': 'Could not read the audio; check that the file is complete',
    '文件中没有可导出的音轨': 'The file has no audio track to export',
    '音频信息不完整，无法导出': 'Audio information is incomplete; the file cannot be exported',
    '此音频的采样格式暂不支持精确导出': 'This audio sample format does not support precise export yet',
    '请使用新的 WAV 文件名，避免覆盖已有文件': 'Choose a new WAV filename to preserve existing files',
    '重组后音频需要保存为 WAV 文件': 'Save reconstructed audio as a WAV file',
    '源音频文件不存在': 'The source audio file does not exist',
    '选择的音轨无效': 'The selected audio track is invalid',
    '没有需要保留的音频片段': 'There are no audio intervals to keep',
    '音频保留区间无效': 'The kept audio intervals are invalid',
    '音频保留区间需要使用整数毫秒': 'The kept audio intervals must use integer milliseconds',
    '音频保留区间无效或相互重叠': 'The kept audio intervals are invalid or overlap',
    '音频解码失败，请检查源文件是否完整': 'Audio decoding failed; check that the source file is complete',
    '源文件没有完整的音频样本': 'The source file has no complete audio samples',
    '保留区间超出了音频实际时长，请重新加载工程后再试': 'The kept intervals exceed the audio duration; reload the project and retry',
    '所选音轨时长与编辑器不一致，请重新加载工程后再试': 'The selected audio track duration differs from the editor timeline; reload the project and retry',
    '保留区间过短，没有可导出的音频样本': 'The kept intervals are too short to contain audio samples',
    '音频样本读取不完整，导出已停止': 'Audio samples could not be read completely; the export was stopped',
    '导出音频的样本数不正确': 'The exported audio sample count is incorrect',
    '导出音频的采样格式校验失败': 'The exported audio sample format could not be verified',
    '无法确认导出音频的准确时长': 'Could not verify the exact exported audio duration',
    '音频导出失败，请检查磁盘空间或源文件': 'Audio export failed; check available disk space and the source file',

    '按保留区域精确裁切音频，导出为 WAV。': 'Cut the kept audio intervals precisely and export as WAV.',
    '按保留区域重组视频；切点可能受关键帧影响。': 'Reconstruct the kept video intervals; cuts may be affected by keyframes.',
    '用 FFmpeg (libass) 将当前工程的 ASS 字幕烧录进源视频；输出 MP4，需已绑定源媒体。': 'Burns the current ASS subtitles into the source video with FFmpeg (libass); outputs MP4, bound source media required.',
    '按保留区域重新编码并烧录当前 ASS 字幕；重新编码使切点帧级精确，输出 MP4。': 'Re-encodes kept intervals and burns the current ASS subtitles; re-encoding makes cuts frame-accurate, outputs MP4.',
    '请从启动器打开关联源媒体的工程，再导出重组结果': 'Open a project with its source media from the launcher, then export the reconstructed media',
    '当前浏览器或媒体格式不支持重组后音频保存': 'This browser or media format does not support saving reconstructed audio',
    '无法打开音频保存位置选择器': 'Could not choose an audio save location',
    '保存目标不能与源音频同名': 'The output name must differ from the source audio name',
    '音频导出请使用 .wav 扩展名': 'Use the .wav extension for audio export',
    '工程或媒体绑定已变更，请重新发起视频导出': 'The project or source media changed; start the video export again',
    '工程或媒体绑定已变更，请重新发起音频导出': 'The project or source media changed; start the audio export again',
    '正在准备导出…': 'Preparing the export…',
    '正在停止导出…': 'Stopping the export…',
    '停止导出': 'Stop export',
    '导出状态异常，请重试': 'The export status is invalid; please retry',
    '导出已结束，但临时文件清理失败，请重试': 'The export has ended, but temporary files could not be removed; please retry',
    '无法确认导出已停止，请重试': 'Could not confirm the export has stopped; please retry',
    '请检查保存位置权限后重试': 'Check write access to the save location and retry',
    '媒体处理失败，请确认源文件可以正常播放后重试': 'Media processing failed; check that the source plays correctly and retry',
    '导出文件格式不符合预期，请重试': 'The exported file format is unexpected; please retry',
    '正在裁切并拼接音频…': 'Cutting and joining audio…',
    '正在读取源音频信息…': 'Reading the source audio…',
    '正在重组去空隙音频…': 'Reconstructing the gap-removed audio…',
    '正在下载并写入音频…': 'Downloading and saving the audio…',
    '音频导出已停止': 'Audio export stopped',
    '停止音频导出': 'Stop audio export',
    '当前浏览器不支持流式保存音频': 'This browser does not support streaming audio saves',
    '服务器返回的音频大小无效': 'The server returned an invalid audio file size',
    '服务器返回的音频长度超出预期': 'The server returned more audio data than expected',
    '音频传输不完整，未保存部分文件': 'The audio transfer was incomplete; the partial file was not saved',
    '去空隙音频已重组并保存': 'The gap-removed audio was reconstructed and saved',
    '重组后音频导出失败': 'Reconstructed audio export failed',

    '按保留区域重组源视频并保留可复制的媒体流；切点可能出现重复帧或时间戳边界': 'Reconstruct the source video from kept intervals and retain copyable media streams; cuts may contain duplicate frames or timestamp boundaries',
    '流复制保留兼容媒体流；切点可能出现重复帧或时间戳边界。': 'Stream copy retains compatible media streams; cuts may contain duplicate frames or timestamp boundaries.',
    '重组后视频需要在 server-editor 中打开已绑定的视频工程': 'Reconstructed video requires a video project opened and bound in server-editor',
    '当前浏览器或媒体格式不支持重组后视频保存': 'This browser or media format does not support saving a reconstructed video',
    '无法打开视频保存位置选择器': 'Could not open the video save-location picker',
    '保存目标不能与源视频同名': 'The output name must differ from the source video name',
    '保存文件扩展名需要与源视频一致': 'The output extension must match the source video',
    '正在重组去空隙视频…': 'Reconstructing the gap-removed video…',
    '正在准备视频任务…': 'Preparing the video task…',
    '正在读取源视频信息…': 'Reading source video information…',
    '正在验证重组结果…': 'Verifying the reconstructed video…',
    '正在下载并写入视频…': 'Downloading and writing the video…',
    '正在完成保存…': 'Finishing the save…',
    '正在停止视频任务…': 'Stopping the video task…',
    '视频导出已停止': 'Video export stopped',
    '停止视频导出': 'Stop video export',
    '视频任务状态无效': 'Invalid video task status',
    '无法确认视频任务已停止': 'Could not confirm the video task has stopped',
    '服务器返回的视频格式与源视频不一致': 'The server returned a video format that differs from the source',
    '当前浏览器不支持流式保存视频': 'This browser does not support streaming video saves',
    '服务器返回的视频大小无效': 'The server returned an invalid video size',
    '服务器返回的视频长度超出预期': 'The server returned more video data than expected',
    '视频传输不完整，未保存部分文件': 'The video transfer was incomplete; the partial file was not saved',
    '去空隙视频已重组并保存': 'The gap-removed video was reconstructed and saved',
    '计划删除': 'Planned removal',
    '实际可删': 'Safely removable',
    '仍保留': 'Still retained',
    '未知': 'Unknown',
    '计算中…': 'Calculating…',
    '{seconds} 秒': '{seconds} seconds',
    '未完全移除的空隙（{count} 段，内部 {internal} 段）': 'Partially or fully retained gaps ({count}; internal: {internal})',
    '未完全移除的空隙（{count} 段）': 'Partially or fully retained gaps ({count})',
    '空隙处理详情': 'Gap handling details',
    '开头空隙': 'Leading gap',
    '内部空隙': 'Internal gap',
    '结尾空隙': 'Trailing gap',
    '源区间：{start} — {end}': 'Source interval: {start} — {end}',
    '仍保留：{duration}': 'Still retained: {duration}',
    '此处为 CRA 切点，暂不用于安全切割': 'This CRA entry is not currently used as a safe cut point',
    '此处为开放 GOP 或恢复入口，尚未确认可安全拼接': 'This is an open GOP or recovery entry; safe concatenation has not been confirmed',
    '此处不是独立解码入口': 'This entry cannot be decoded independently',
    '当前编码尚未支持安全切点分析': 'Safe cut-point analysis is not yet supported for this codec',
    '当前封装尚未支持安全切点分析': 'Safe cut-point analysis is not yet supported for this container',
    '媒体包信息不足，无法确认安全切点': 'Packet information is insufficient to confirm a safe cut point',
    '读取媒体信息失败': 'Could not read media information',
    '无法确认视频数据单元边界': 'The video data unit boundaries could not be confirmed',
    '当前媒体包布局暂不支持安全切点分析': 'Safe cut-point analysis is not yet supported for this packet layout',
    '无法确认视频数据位置': 'The video data position could not be confirmed',
    '已达到分析预算，部分切点尚未确认': 'The analysis budget was reached; some cut points remain unconfirmed',
    '切点数据超出分析范围，未确认安全入口': 'The cut-point data exceeded the analysis limit; a safe entry was not confirmed',
    '显示与解码边界交叠，保留该区间': 'Display and decoding boundaries overlap; this interval was retained',
    '对齐安全关键帧后仍保留部分空隙': 'Alignment to safe keyframes retained part of the gap',
    '未找到可用的安全切点': 'No usable safe cut point was found',
    '未提供具体原因': 'No specific reason was provided',
    '暂未提供源区间详情': 'Source interval details are not available yet',
    '仅展示部分明细，计数包含全部空隙。': 'Only some details are shown; the counts include all gaps.',
    '未能安全移除空隙，未生成视频': 'No gaps could be removed safely; no video was generated',
    '保存匹配字幕（SRT）': 'Save matching subtitles (SRT)',
    '字幕保存失败，请重试': 'Could not save subtitles. Please try again.',
    '累积偏移时长：计算中…': 'Cumulative expansion: calculating…',
    '累积偏移时长：不可用': 'Cumulative expansion: unavailable',
    '累积偏移时长：{seconds} 秒': 'Cumulative expansion: {seconds} seconds',
    '安全关键帧扩展后未移除空隙，将保留完整媒体。': 'No gaps remain removable after expansion to safe keyframes. The complete media will be retained.',
    '关键帧扩展增加的保留时长；按合并后区间计算，实际文件可能有帧或音频包级差异。': 'Extra retained duration after merging keyframe-expanded intervals. The file may differ by individual frames or audio packets.',
    '重组后视频导出失败': 'Reconstructed video export failed',
    '烧录视频': 'Burn video',
    '烧录编码设置': 'Burn encoding settings',
    '画质 CRF': 'Quality CRF',
    '数值越大，画质越低、文件通常越小；不保证与原片同大小。': 'Higher values lower quality and usually produce smaller files. Output may still be larger than the source.',
    '编码预设': 'Encoder preset',
    '仅 CPU 编码使用；较慢的预设通常压缩得更好。': 'CPU encoding only. Slower presets usually compress better.',
    '音频码率': 'Audio bitrate',
    '每条音轨的码率；数值越高，音频通常越大。': 'Bitrate per audio track. Higher rates usually produce larger audio streams.',
    '保存为默认参数': 'Save as defaults',
    '已保存为默认参数': 'Saved as defaults',
    '无法保存默认参数': 'Could not save defaults',
    '选择保存位置…': 'Choose save location…',
    '生成绿幕视频': 'Generate green screen video',
    '绿幕视频导出': 'Green screen video export',
    '附带音轨': 'Include audio track',
    '正在生成绿幕字幕视频…': 'Generating green screen subtitle video…',
    '绿幕视频已保存': 'Green screen video saved',
    '默认导出静音绿幕视频；勾选后附带当前源媒体的音轨。输出 1080P，时长为最后字幕结束后半秒。': 'Exports a silent green screen video by default; enable to include the current source audio. Output is 1080P and ends half a second after the last subtitle.',
    '绿幕视频和附带音轨选项必须是布尔值': 'Green screen and include audio options must be booleans',
    '绿幕视频暂不支持去空隙区间': 'Green screen video does not support gap removal intervals',
    '重组后烧录视频': 'Burn reconstructed video',
    '请从启动器打开关联源媒体的工程，再烧录视频': 'Open a project with bound source media from the launcher before burning video',
    '当前浏览器或环境不支持烧录视频保存': 'This browser or environment does not support saving a burned video',
    '无法准备 ASS 字幕内容': 'Could not prepare ASS subtitle content',
    '请检查字幕样式后重试': 'Check the subtitle styles and retry',
    '工程或媒体绑定已变更，请重新发起视频烧录': 'The project or media binding changed; start the burn again',
    '烧录视频请使用 .mp4 扩展名': 'Burned video output requires the .mp4 extension',
    '视频烧录已停止': 'Video burn stopped',
    '正在停止烧录…': 'Stopping the burn…',
    '正在烧录字幕…': 'Burning subtitles…',
    '停止视频烧录': 'Stop video burn',
    '烧录视频已保存': 'The burned video was saved',
    '重组后烧录视频已保存': 'The reconstructed burn video was saved',
    '烧录视频导出失败': 'Burned video export failed',
    '正在准备字幕…': 'Preparing subtitles…',
    '正在准备视频滤镜…': 'Preparing video filters…',
    '上一次编码失败，正在换编码器重新烧录…': 'The previous encoder failed. Retrying with another encoder…',
    '烧录完成，正在下载并保存…': 'Burn complete. Downloading and saving…',
    '启动任务': 'Start job',
    '查询任务状态': 'Check job status',
    '读取源文件': 'Read source file',
    '准备字幕': 'Prepare subtitles',
    'ASS 自动堆叠无法可靠排布负字距；请将样式及变换的字距改为非负值后导出。': 'ASS auto-stacking cannot lay out negative letter spacing reliably. Set letter spacing to zero or higher in styles and transforms before exporting.',
    'ASS 自动堆叠不支持此方案的 3D 透视或自定义几何标签；请关闭这些变换后导出。': 'ASS auto-stacking does not support this profile’s 3D perspective or custom geometry tags. Disable those transforms before exporting.',
    'ASS 固定副字幕超出可用画面；请减少同时显示的文字或调小副字幕样式后重试。': 'Fixed secondary subtitles extend beyond the frame. Reduce the visible text or shrink the secondary subtitle style and retry.',
    'ASS 固定副字幕无法在画面中同时容纳；请减少重叠字幕或调小副字幕样式后重试。': 'Fixed secondary subtitles cannot all fit in the frame. Reduce overlapping subtitles or shrink the secondary subtitle style and retry.',
    'ASS 字幕组过大，缩放后字号低于可读范围；请减少同时显示的文字或调小样式后重试。': 'The ASS subtitle group is too large to fit at a readable size. Reduce the visible text or shrink the style and retry.',
    '准备视频滤镜': 'Prepare video filters',
    '烧录编码': 'Encode video',
    '选择保存位置': 'Choose save location',
    '下载视频': 'Download video',
    '写入文件': 'Write file',
    '准备导出': 'Prepare export',
    'HTTP 请求失败': 'HTTP request failed',
    '无法写入所选文件，请检查保存位置后重试': 'Could not write the selected file. Check the save location and retry',
    '没有可显示的错误摘要': 'No error summary is available',
    '无法创建烧录任务，请检查临时目录': 'Could not create the burn job. Check the temporary folder',
    '与本地服务的连接中断，无法确认保存结果，请先检查目标文件': 'The local connection was interrupted. Check the destination file before retrying; the save result is unknown',
    '磁盘空间或配额不足，请释放空间或换一个保存位置': 'Not enough disk space or quota. Free up space or choose a different save location',
    '没有访问权限，请检查文件或保存位置的权限': 'Access denied. Check permissions for the file or save location',
    '视频传输中断，请重试': 'The video transfer was interrupted. Please retry',
    'FFmpeg 编码异常退出': 'FFmpeg exited with an error',
    '烧录临时目录空间不足，请释放空间后重试': 'Not enough space in the burn temporary directory. Free up space and retry',
    'FFmpeg 未输出错误详情': 'FFmpeg produced no error details',
    'FFmpeg 有输出，但没有可安全分享的已知报错': 'FFmpeg produced output, but no recognized error could be safely shared',
    '退出码': 'Exit code',
    '查看诊断详情': 'View diagnostic details',
    '复制诊断': 'Copy diagnostics',
    '已复制': 'Copied',
    '复制失败，请手动选中诊断文字': 'Could not copy diagnostics. Select and copy the text manually',
    '当前环境无法直接打开已保存的文件或文件夹，请在保存位置手动打开。': 'This environment cannot open the saved file or folder directly. Open it manually from the save location.',
    '打开文件': 'Open file',
    '打开文件夹': 'Open folder',
    '正在写入烧录视频…': 'Writing the burned video…',
    '无法确认保存位置的更新已同步到磁盘。': 'Could not confirm that the save location was synced to disk.',
    '无法打开已保存的烧录视频': 'Could not open the saved video',
    '已向系统发出打开请求': 'Open request sent to the system',
    '无法向系统发出打开请求，请从保存位置手动打开': 'Could not send the open request. Open it manually from the save location',
    '打开操作已过期，请从保存位置手动打开': 'This open action has expired. Open it manually from the save location',
    '启动器编辑器会话无效，请从启动器重新打开': 'The Launcher editor session is unavailable. Reopen the editor from the Launcher',
    '烧录保存位置已失效，请重新选择': 'The burn save location has expired. Select it again',
    '保存目标或所在文件夹已变更，请重新选择位置后导出': 'The save target or its folder changed. Select the location again',
    '请选择普通的 MP4 保存目标，且不能覆盖工程或源媒体': 'Choose a regular MP4 file without overwriting the project or source media',
    '保存的视频已移走或变更，无法从此处打开': 'The saved video moved or changed and cannot be opened from here',
    '已写入视频，但无法确认保存目标的身份': 'The video was written, but its saved location could not be verified',
    '无法完成烧录文件操作，请检查保存位置权限或可用空间后重试': 'Could not finish the video file operation. Check the save location permissions and available space',
    '无法打开启动器保存对话框': 'Could not open the Launcher save dialog',
    '启动器已有保存对话框，请先完成或关闭': 'A Launcher save dialog is already open. Complete or close it first',
    '与本地服务的连接中断，请重试': 'The connection to the local server was interrupted. Please try again',
    'FFmpeg 将重新编码源视频并烧录当前 ASS 字幕；长视频可能需要较长时间。': 'FFmpeg re-encodes the source video and burns the current ASS subtitles; long videos may take a while.',
    '按保留区域重新编码并烧录当前 ASS 字幕；切点帧级精确。': 'Re-encodes kept intervals and burns the current ASS subtitles; cuts are frame-accurate.',
    '视频烧录需要可用的 FFmpeg 和 FFprobe': 'Video burn requires a working FFmpeg and FFprobe',
    '当前工程绑定的是音频，烧录视频需要视频源': 'The project is bound to audio; burning video requires a video source',
    '当前 FFmpeg 未编译 libass（ass 滤镜），无法烧录字幕；请安装完整版 FFmpeg（如 macOS 的 ffmpeg-full）或将 FFMPEG_PATH 指向带 libass 的构建。': 'The current FFmpeg build lacks libass (the ass filter) and cannot burn subtitles; install a full FFmpeg build (e.g. ffmpeg-full on macOS) or point FFMPEG_PATH at a libass-enabled build.',
      '更多导出 ▾': 'More exports ▾',
    '选择表情包 OTIO 引用原始素材，或由服务器复制素材并生成便携文件夹': 'Choose whether sticker OTIO references original media or the server copies media into a portable folder',
    '下载 Resolve JSON': 'Download Resolve JSON', 'Resolve JSON': 'Resolve JSON',
    'TXT 文本': 'Plain text TXT',
    '导出纯文本 TXT 字幕': 'Export plain-text TXT subtitles',
    '下载表情包 OTIO 工程': 'Download sticker OTIO project',
    '下载表情包 OTIOZ 工程': 'Download sticker OTIOZ project',
    '下载表情包 OTIOZ 打包工程': 'Download sticker OTIOZ bundle',
    '按移除静音空隙后的时间轴导出表情包图片轨道 OTIOZ 工程（服务器打包图片进 zip，需校验表情包根目录）；完全落在空隙内的表情包会被丢弃': 'Export the sticker track as OTIOZ on the gap-removed timeline (server packs images into zip; validated sticker root required); stickers fully inside gaps are omitted',
    '按移除静音空隙后的时间轴导出表情包图片轨道 OTIOZ 打包工程（服务器打包图片进 zip，需校验表情包根目录）；完全落在空隙内的表情包会被丢弃': 'Export the sticker track as an OTIOZ bundle on the gap-removed timeline (server packs images into zip; validated sticker root required); stickers fully inside gaps are omitted',
    '导出表情包图片轨道 OTIOZ 工程（服务器打包图片进 zip，需校验表情包根目录）': 'Export a sticker-track OTIOZ bundle (server packs images into zip; validated sticker root required)',
    '导出表情包图片轨道 OTIOZ 打包工程（服务器打包图片进 zip，需校验表情包根目录）': 'Export a sticker-track OTIOZ bundle (server packs images into zip; validated sticker root required)',
    '导出原视频/音频的去空隙 OTIOZ 时间线；服务器只打包当前工程媒体文件': 'Export the gap-removed OTIOZ timeline for the source media; the server packs only the current project media file',
    '导出原视频/音频的完整 OTIO 时间线，供支持 OTIO 的剪辑工具或工作流使用': 'Export the complete OTIO timeline for the source media for OTIO-capable editing tools or workflows',
    '导出原视频/音频的完整 OTIOZ 时间线；服务器只打包当前工程媒体文件': 'Export the complete OTIOZ timeline for the source media; the server packs only the current project media file',
    '去空隙时间线 OTIOZ 打包工程': 'Gap-removed timeline OTIOZ bundle',
    '当前工程无法导出时间线 OTIOZ（需要以 server-editor 打开并绑定工程文件）': 'Cannot export timeline OTIOZ here (requires server-editor with a bound project file)',
    '正在生成时间线 OTIOZ 打包工程…': 'Generating timeline OTIOZ bundle…',
    '时间线 OTIOZ 已生成，媒体已打包进 zip': 'Timeline OTIOZ generated; media is packed into the zip',
    '时间线 OTIOZ 导出失败': 'Timeline OTIOZ export failed',
    '服务器打包模式不可用：请以 server-editor 打开并绑定工程文件后再导出 OTIOZ': 'Server packaging is unavailable: open the project via server-editor and bind a project file before exporting OTIOZ',
    '当前工程无法导出表情包 OTIOZ（需要以 server-editor 打开并绑定工程文件）': 'Cannot export sticker OTIOZ here (requires server-editor with a bound project file)',
    '正在生成表情包 OTIOZ 工程…': 'Generating sticker OTIOZ bundle…',
    '正在生成表情包 OTIOZ 打包工程…': 'Generating sticker OTIOZ bundle…',
    'OTIOZ 已生成，图片已打包进 zip': 'OTIOZ generated; images are packed into the zip',
    '没有已移除的静音空隙；请先在「静音空隙」中扫描': 'No silent gaps removed yet; open "Silent gaps" and scan first',
    '操作提示：波形区内': 'Waveform controls:',
    '{alt}+左键拖动': '{alt}+left-drag',
    '{alt}+点击': '{alt}+click',
    '增加/恢复空隙，': 'to add or restore gaps;',
    '切换状态。': 'to toggle a gap.',
    '也可以直接拖动空隙来移动，': 'Drag a gap to move it, or',
    '{mod}+拖动': '{mod}+drag',
    '复制空隙。': 'to copy it.',
    '字幕': 'Subtitles', '字幕预览': 'Subtitle preview', '字幕样式': 'Subtitle style', '字幕颜色': 'Subtitle colors', '界面': 'Interface', '表情包预览': 'Sticker preview', '字幕列表和编辑区': 'Subtitle list & editor', '字幕编辑区': 'Subtitle editor',
    '双语字幕': 'Bilingual subtitles', '双语字幕设置': 'Bilingual-subtitle settings', '主轨': 'Main track', '副轨': 'Secondary track', '双列': 'Two columns', '绑定字幕后自动把副字幕的起止时间同步到主字幕，相当于随后按一次 H': 'After binding, sync the secondary subtitle start and end to the main subtitle, equivalent to pressing H', '交换主字幕和副字幕的文本、时间与绑定关系': 'Swap the text, timing, and bindings between the main and secondary subtitles',
    '拆分合并': 'Split & merge', '拆分与合并配置': 'Split and merge settings', '波形来源': 'Waveform source', '内置波形': 'Built-in waveform', 'REAPER 波形': 'REAPER waveform', '被禁用字幕的波形显示方式': 'How disabled subtitles appear on the waveform',
    '显示方式': 'Display mode', '语言类型': 'Language type',  '主字幕': 'Main subtitle', '副字幕': 'Secondary subtitle', '主字幕语言': 'Main subtitle language', '副字幕语言': 'Secondary subtitle language', '双语波形高度': 'Bilingual waveform row height', '跨轨道吸附': 'Cross-track snapping', '成对选中': 'Select the bound pair', '绑定时自动对齐': 'Align timing when binding', '显示轨道徽标': 'Show track badges', '在双语字幕波形中显示主字幕和副字幕的轨道编号徽标': 'Show main and secondary track number badges in the bilingual waveform', '交换主副字幕': 'Swap main and secondary subtitles', '点击成对字幕时，连它的绑定字幕一起选中。': 'Clicking a bound subtitle also selects its bound counterpart.',
    '开启后显示副轨、双列列表和绑定操作；关闭只隐藏副字幕数据，不删除': 'When enabled, show the secondary track, two-column list, and binding controls; when disabled, hide secondary data without deleting it',
    '启用双语字幕时使用的波形行高度': 'Waveform row height used when bilingual subtitles are enabled', '请拖入第二个 srt 字幕以开启双语字幕功能': 'Drop a second SRT subtitle to enable bilingual subtitles', '请拖入第二条字幕以开启双语字幕编辑': 'Drop a second subtitle to enable bilingual subtitle editing', '是否导入第二条字幕？（后续也可以将字幕或工程拖入编辑器加载）': 'Import the second subtitle? (You can also drop a subtitle or project file into the editor later)', '当前工程如果有大于1条字幕，可以开启双语字幕模式，用于双语字幕编辑等。': 'When the current project has more than one subtitle, you can enable bilingual-subtitle mode for bilingual subtitle editing and similar workflows.',
    '拖动副字幕时，允许吸附到主字幕轨道的起点和终点': 'Snap secondary subtitles to the main track\'s start and end boundaries while dragging',
    '点击主字幕或副字幕时，如果存在绑定字幕，同时选中对应字幕': 'When clicking a main or secondary subtitle, also select its bound counterpart if one exists',
    '请先开启双语字幕': 'Enable bilingual subtitles first',
    '当前只支持交换唯一的副字幕轨': 'Swapping is currently supported only with one secondary track',
    '主字幕和副字幕都不能为空': 'The main and secondary subtitles cannot be empty',
    '交换主副字幕失败': 'Could not swap the main and secondary subtitles',
    '请点击一条主字幕完成绑定': 'Click a main subtitle to complete the binding',
    '已取消绑定副字幕': 'Secondary subtitle binding cancelled',
    '请点击一条主字幕完成绑定；按 Esc 或点击空白处取消': 'Click a main subtitle to complete the binding, or press Esc or click blank space to cancel',
    '请先选中至少一条副字幕': 'Select at least one secondary subtitle first',
    '选中的副字幕中没有可对齐的绑定关系': 'None of the selected secondary subtitles has a binding to align',
    '选中的副字幕已经与各自主字幕时间范围一致': 'The selected secondary subtitles already match their main-subtitle ranges',
    '拆分后两侧都必须至少保留 100ms，已取消': 'A split must leave at least 100 ms on both sides; cancelled',
    '当前切点会产生不足 100ms 的一侧；请再次按 {splitKey} 或 Enter 强制拆分，切点将调整为两侧各至少 100ms': 'The current cut would leave one side shorter than 100 ms; press {splitKey} or Enter again to force the split, moving the cut so both sides are at least 100 ms',
    '当前切点会产生不足 100ms 的一侧；请再次按 {splitKey} 强制拆分，切点将调整为两侧各至少 100ms': 'The current cut would leave one side shorter than 100 ms; press {splitKey} again to force the split, moving the cut so both sides are at least 100 ms',
    '当前切点会产生不足 100ms 的一侧；没有可用的拆分快捷键，请再次执行拆分操作以强制拆分，切点将调整为两侧各至少 100ms': 'The current cut would leave one side shorter than 100 ms. No split shortcut is assigned; repeat the split action to force the cut so both sides are at least 100 ms.',
    '字幕总时长不足 200ms，无法让拆分后的两侧都达到 100ms': 'The subtitle is shorter than 200 ms, so both split sides cannot be at least 100 ms',
    '当前服务器未绑定工程；请先导出 .mosp，再重新打开该文件': 'The current server has no bound project; export a .mosp file and reopen it',
    '重叠的主字幕已有绑定，请点击主字幕后替换绑定；按 Esc 取消': 'The overlapping main subtitle is already bound; click a main subtitle to replace it, or press Esc to cancel',
    '有多条主字幕与当前副字幕重叠，请点击要绑定的主字幕': 'Multiple main subtitles overlap this secondary subtitle; click the one to bind',
    '未找到与当前副字幕时间重叠的主字幕，请手动选择': 'No main subtitle overlaps this secondary subtitle; choose one manually',
    '字符型': 'Character-based', '单词型': 'Word-based', '绑定': 'Bind', '解绑': 'Unbind', '批量对齐': 'Batch align',
    '主字幕调整时副字幕只跟随；冲突时优先限制副字幕，必要时保留重叠，不会缩短主字幕': 'When the main subtitle changes, the secondary subtitle only follows; conflicts limit the secondary subtitle first without shortening the main subtitle',
    '主字幕调整时副字幕只跟随；冲突时优先限制副字幕，不会缩短主字幕': 'When the main subtitle changes, the secondary subtitle only follows; conflicts limit the secondary subtitle first without shortening the main subtitle',
    '副字幕调整时受主字幕轨道边界限制，主字幕没有可用空间时无法继续拖动': 'When the secondary subtitle changes, the main-track boundaries limit the operation; dragging stops when the main track has no room',
    '字体大小': 'Font size', '字号': 'Font size',
    '自动（响应式）': 'Auto (responsive)', '自动（比主字幕小一号）': 'Auto (two px smaller than main)', '字体': 'Font',
    '主字幕字体': 'Main subtitle font', '副字幕字体': 'Secondary subtitle font', '默认无衬线': 'Default sans-serif',
    '主字幕颜色': 'Main subtitle color', '副字幕颜色': 'Secondary subtitle color',
    '微软雅黑 / 苹方': 'Microsoft YaHei / PingFang', '黑体': 'SimHei', '宋体': 'SimSun', 'Arial / Segoe UI': 'Arial / Segoe UI',
    '读取本机字体': 'Read local fonts', '点击读取本机字体（首次需要授权）': 'Click to read local fonts (permission required the first time)', '读取本机字体，填充字体下拉列表': 'Read local fonts to fill the font dropdown list',
    '未读取到可用的本机字体': 'No usable local fonts were returned',
    '当前浏览器不支持该功能': 'This browser does not support this feature',
    '未获准读取本机字体': 'Permission to read local fonts was not granted',
    '读取本机字体失败，请重试': 'Could not read local fonts; try again',
    '文字颜色': 'Text color', '背景不透明度': 'Background opacity',
    '预览颜色样式': 'Preview color style',
    '选择按字幕颜色快照应用到预览字幕的样式': 'Choose how the subtitle color snapshot is applied to the preview',
    '下划线': 'Underline', '描边': 'Stroke',
    '背景色': 'Background color',
    '副字幕背景色': 'Secondary subtitle background color',
    '只影响播放器画面内的字幕预览，不改变字幕文本或时间': 'Only affects subtitle preview in the player; it does not change subtitle text or timing',
    '选择播放器画面内字幕预览使用的字体族': 'Choose the font family used by the subtitle preview in the player',
    '选择播放器画面内字幕预览的文字颜色': 'Choose the text color used by the subtitle preview in the player',
    '调整播放器画面内字幕预览的背景色': 'Adjust the background color used by the subtitle preview in the player',
    '调整播放器画面内字幕预览背景的不透明度，设为 0 时隐藏背景': 'Adjust the subtitle preview background opacity in the player; set it to 0 to hide the background',
    '只影响播放器画面内的副字幕预览': 'Only affects the secondary subtitle preview in the player',
    '选择播放器画面内副字幕预览使用的字体族': 'Choose the font family used by the secondary subtitle preview in the player',
    '选择播放器画面内副字幕预览的文字颜色': 'Choose the text color used by the secondary subtitle preview in the player',
    '调整播放器画面内副字幕预览的背景色': 'Adjust the background color used by the secondary subtitle preview in the player',
    '调整播放器画面内副字幕预览背景的不透明度，设为 0 时隐藏背景': 'Adjust the secondary subtitle preview background opacity in the player; set it to 0 to hide the background',
    '样式会保存到工程的 preview.subtitle；旧工程默认使用原来的响应式字号。': 'Styles are saved in preview.subtitle; legacy projects keep the original responsive font size.',
    'ASS 样式库': 'ASS style library',
    '样式数量已达到上限（65 个）': 'The style limit has been reached (65)',
    '导出样式库': 'Export style library', '导入样式库': 'Import style library',
    '恢复导入前副本': 'Restore pre-import backup', '重新加载': 'Reload', '更多': 'More',
    '导入 ASS 样式库': 'Import ASS style library', '确认导入': 'Import',
    '样式库不包含字体文件、工程或特殊文本解析开关。请在目标电脑检查字体和实际效果。': 'The library does not include font files, projects, or special-text parsing settings. Check fonts and rendered results on the destination computer.',
    '合并到当前库，保留当前默认设置': 'Merge into the current library and keep its defaults',
    '恢复整个库，替换当前样式、方案和默认设置': 'Restore the entire library, replacing current styles, profiles, and defaults',
    '样式库已导入；已保留导入前副本': 'Style library imported; a pre-import backup was kept',
    '样式库已被其他窗口修改，请先重新加载': 'The library was changed in another window; reload it first',
    '样式库已被其他窗口修改，请先导出当前副本，再重新加载': 'The library was changed in another window; export the current copy, then reload',
    '尚未读取本机样式库，请重新加载': 'The local library has not been loaded; reload it first',
    '本地有更新改动，等待再次同步': 'New local changes are waiting to sync',
    '浏览器存储不可用或样式库损坏，样式尚未保存': 'Browser storage is unavailable or the library is damaged; styles have not been saved',
    '重新加载失败，保留当前样式': 'Reload failed; keeping the current styles',
    '样式库正在加载…': 'Loading the style library…', 'SRT 渲染样式': 'SRT render style', '无逐句动画': 'No per-cue animations',
    'ASS 字幕模式': 'ASS subtitle mode',
    '当前由': 'Preview styling is controlled by', '控制预览样式': 'for preview styling',
    '⬆️ 当前预览样式由 ASS 字幕模式控制': '⬆️ Current preview styling is controlled by ASS subtitle mode',
    '使用 ASS 样式': 'Use ASS style', '主字幕 ASS 样式': 'Main-subtitle ASS style', '副字幕 ASS 样式': 'Extension-subtitle ASS style',
    '副字幕样式': 'Extension-subtitle style', 'ASS 副字幕样式': 'ASS extension subtitle style', 'ASS 副字幕默认样式': 'Default style for the ASS extension subtitle',
    '双语字幕的副字幕在 ASS 导出与「ASS 字幕模式」预览中共用此样式。': 'Bilingual-subtitle extension cues share this style in ASS export and "ASS subtitle mode" preview.',
    'ASS 字幕模式下主字幕使用的样式；即当前 ASS 输出方案关联的样式，与样式库中的选择同步': 'The style used by the main subtitle in ASS subtitle mode; it is the style linked to the current ASS export profile and stays in sync with the style library',
    'ASS 字幕模式下副字幕使用的样式；双语字幕的副字幕共用一个样式，与样式库「副字幕样式」槽位同步': 'The style used by extension subtitles in ASS subtitle mode; bilingual-subtitle extension cues share one style, in sync with the "Extension-subtitle style" slot in the style library',
    '展开字体列表': 'Toggle the font list', '可选字体': 'Available fonts', '无匹配字体': 'No matching fonts',
    '选择播放器画面内字幕预览使用的字体族；输入可筛选可用字体': 'Choose the font family used by the subtitle preview in the player; type to filter available fonts',
    '开启后，播放器预览尽量按当前 ASS 默认方案渲染，只保留字幕文本中的显式换行；关闭时保持原有预览效果': 'When enabled, the player approximates the current ASS default profile and keeps only explicit subtitle line breaks; when disabled, the original preview is kept',
    '关闭时保持原有 CSS 预览；开启后使用 ASS 的字体、颜色、粗体、斜体、下划线、描边、阴影、对齐和动画预览，并只保留字幕文本中的显式换行，不自动折行。': 'When disabled, the original CSS preview is kept; when enabled, the player previews ASS font, color, bold, italic, underline, outline, shadow, alignment, and animations while keeping only explicit subtitle line breaks.',
    '📷 实际画面预览': '📷 Actual-frame preview',
    '用 FFmpeg (libass) 渲染当前播放位置的实际 ASS 画面': 'Render the actual ASS frame at the playhead with FFmpeg (libass)',
    '字幕含有 emoji。当前 ASS 烧录不支持彩色 emoji，可能只呈单色或缺字。请用「实际画面预览」检查。': 'The subtitles contain emoji. ASS burn-in does not support color emoji. They may appear in monochrome or be missing. Open Actual frame preview to check.',
    '📷 ASS 实际画面': '📷 ASS actual frame', '关闭 ASS 实际画面预览': 'Close ASS actual-frame preview',
    'ASS 实际画面预览': 'Actual ASS frame preview',
    '如果想要查看当前画面实际的 ASS 字幕效果，可以': 'To see the actual ASS subtitle rendering for the current frame,',
    '打开 ASS 实际画面预览窗口': 'open the ASS actual-frame preview window',
    '编辑 ASS 字幕样式': 'Edit ASS subtitle styles',
    '点击下方按钮，用 libass 渲染当前播放位置的实际画面。': 'Click the button below to render the actual frame at the playhead with libass.',
    '📷 渲染当前帧': '📷 Render current frame', 'libass 实际渲染': 'Actual libass render',
    '暂停后重新渲染': 'Re-renders once paused',
    '画面已过期': 'Frame is out of date',
    '暂停时在播放器画面显示实际帧': 'Show the actual frame in the player while paused',
    '自动渲染实际帧': 'Render actual frames automatically',
    '暂停时把 libass 实际渲染帧直接叠加在播放器画面上（播放时仍使用即时预览）': 'Overlay the actual libass frame on the player while paused (playback keeps the instant preview)',
    '开启后，暂停 / seek 停止 / 样式修改时自动重新渲染；关闭后仅在点击「渲染当前帧」时更新': 'When enabled, frames re-render automatically after pause, seek, or style changes; when disabled, only Render current frame updates them',
    '实际画面请求超时；可点击渲染当前帧重试。': 'The actual-frame request timed out; click Render current frame to retry.',
    '正在渲染当前帧…': 'Rendering the current frame…', '渲染完成': 'Render complete',
    '暂停时播放器自动显示 libass 实际画面，播放时使用即时预览。实际帧按源分辨率输出无损 PNG；原尺寸查看可检查文字边缘。预览跟随字幕轨道显隐，导出内容不受影响。': 'When paused, the player automatically shows the actual libass frame; playback uses an instant preview. Frames are lossless PNGs at source resolution. View at original size to inspect text edges. Preview follows track visibility without changing exports.',
    '实际帧按源分辨率输出无损 PNG；「原尺寸查看」可检查文字边缘。预览跟随字幕轨道显隐，导出内容不受影响。': 'Frames are lossless PNGs at source resolution; use View at original size to inspect text edges. The preview follows track visibility without changing exports.',
    'ASS 暂停实际画面': 'Actual paused ASS frame',
    'ASS 实际画面': 'Actual ASS frame', 'ASS 即时预览': 'Instant ASS preview',
    'ASS 实际画面 · 字体警告': 'Actual ASS frame · font warning',
    'ASS 实际画面渲染中…': 'Rendering actual ASS frame…',
    'ASS 即时预览 · 实际渲染不可用': 'Instant ASS preview · actual rendering unavailable',
    '无损 PNG': 'Lossless PNG', '原尺寸查看': 'View at original size',
    '请先加载 Server 工程的视频并启用 ASS 字幕模式。': 'Load the Server project video and enable ASS subtitle mode first.',
    '请启用 ASS 字幕模式；浏览器本地视频请通过 Server 工程打开。': 'Enable ASS subtitle mode; open browser-local videos through a Server project.',
    '当前缺少视频画面，使用绿幕预览，可在「更多导出」中导出绿幕视频': 'No video frame is available. Using a green screen preview; export a green screen video from More exports.',
    '绿幕预览选项必须是布尔值': 'The green screen preview option must be a boolean',
    '需要启用 ASS 字幕模式后再渲染实际画面。': 'Enable ASS subtitle mode before rendering the actual frame.',
    '编辑样式': 'Edit style', '打开样式库并定位到当前选中的样式': 'Open the style library at the selected style',
    '正在加载…': 'Loading…', '关闭（Esc）': 'Close (Esc)', '关闭 ASS 样式库': 'Close ASS style library',
    '样式与方案列表': 'Styles and profiles', '样式': 'Styles', '内置': 'Built-in',
    '＋ 新建样式': '+ New style', '复制当前': 'Duplicate current', 'ASS 输出方案': 'ASS export profile',
    '＋ 新建方案': '+ New profile', '默认槽位': 'Default slots', 'SRT 默认烧录样式': 'Default SRT burn-in style', 'SRT 烧录': 'SRT burn-in',
    '工具箱的「烧录字幕」功能会使用这里选中的样式。': 'The Toolbox “Burn subtitles” feature uses the style selected here.',
    '这里用来配置 SRT 字幕默认烧录样式，用于工具箱的「烧录字幕」功能。': 'Configure the default SRT burn-in style here for the Toolbox “Burn subtitles” feature.',
    'ASS 导出': 'ASS export', 'ASS 导出默认方案': 'Default profile for ASS export', 'ASS 导出使用此方案及其动画。': 'ASS export uses this profile and its animations.',
    'ASS 导出使用此方案及其动画；双语字幕的副字幕样式在该方案的表单中配置。': 'ASS export uses this profile and its animations; for bilingual subtitles, the extension-subtitle style is configured in the profile form.',
    '未唱字词的颜色（ASS 次色）': 'Colour of unsung words (the ASS secondary colour)',
    '仅在「输出方案」中勾选「\\k 逐字换色（卡拉OK）」时生效': 'Only takes effect when “\\k word-by-word colouring (karaoke)” is enabled in the ASS profile',
    // 方案卡片标签会被逐文本节点匹配拆成 “\k” 与 “逐字换色（卡拉OK）”，
    // 两个节点各需要独立键（同 \\fad 的先例）。
    '\\k': '\\k',
    '逐字换色（卡拉OK）': 'Word-by-word colouring (karaoke)',
    // 方案摘要按片段拼接翻译（见 editor-wiring-ass-manager.js）；「无逐句动画」
    // 复用既有键。
    '逐字换色（未唱色 = 样式次色；仅有字词时间码的主字幕生效）': 'Word-by-word colouring (unsung = style secondary colour; only main subtitles with word timings)',
    '按字词时间码逐字词从次色跳变到主色；未唱颜色用关联样式的「次色」。仅有字词时间码的主字幕生效，没有时间码或文本失配的句子保持普通输出。': 'Fills each word from the secondary colour to the primary colour following word timings; the unsung colour comes from the linked style’s secondary colour. Only main subtitles with word timings are affected; cues without timings keep plain output.',
    '主字幕样式': 'Main subtitle style', '副字幕默认样式': 'Default extension-subtitle style',
    '从左侧选择一个样式或 ASS 方案。': 'Choose a style or ASS profile on the left.', 'STYLE / PROFILE': 'STYLE / PROFILE',
    '名称': 'Name',  '字距': 'Letter spacing', '颜色': 'Colors', '主': 'Main', '副': 'Secondary', '主色': 'Primary', '次色': 'Secondary',
    '阴影/背景': 'Shadow / background', '加粗': 'Bold', '斜体': 'Italic', '删除线': 'Strikeout', '高级排版': 'Advanced typography',
    '横向缩放': 'Horizontal scale', '纵向缩放': 'Vertical scale', '旋转': 'Rotation', '描边宽度': 'Outline width',
    '描边不透明度': 'Outline opacity', '阴影不透明度': 'Shadow opacity',
    '0 = 全透明（描边消失），100 = 不透明；对应 ASS 颜色的 alpha 通道': '0 = fully transparent (outline disappears), 100 = opaque; maps to the alpha channel of ASS colours',
    '0 = 全透明（阴影/底框消失），100 = 不透明；对应 ASS 颜色的 alpha 通道': '0 = fully transparent (shadow/box disappears), 100 = opaque; maps to the alpha channel of ASS colours',
    '阴影距离': 'Shadow distance', '边框样式': 'Border style', '不透明底框': 'Opaque box', '左下': 'Bottom left', '中下': 'Bottom center',
    '右下': 'Bottom right', '左中': 'Middle left', '中中': 'Middle center', '右中': 'Middle right', '左上': 'Top left',
    '中上': 'Top center', '右上': 'Top right', '左边距': 'Left margin', '右边距': 'Right margin', '垂直边距': 'Vertical margin',
    'ASS 预览': 'ASS preview', 'ASS 字幕预览 OwO': 'ASS subtitle preview OwO',
    '在这里配置的覆盖标签会应用到每一句字幕上，例如批量淡入淡出。': 'Override tags configured here are applied to every cue, for example batch fade in and fade out.',
    '需要启用 ASS 字幕模式来预览效果。': 'Enable ASS subtitle mode to preview this style.',
    '当前已启用。': 'Currently enabled.', '当前未启用。': 'Currently disabled.',
    '需要启用 ASS 字幕模式来预览效果。当前未启用。': 'Enable ASS subtitle mode to preview this style. Currently disabled.',
    '需要启用 ASS 字幕模式来预览效果。当前已启用。': 'Enable ASS subtitle mode to preview this style. Currently enabled.',
    '已启用': 'Enabled', '未启用': 'Disabled',
    '打开全局设置中的字幕样式': 'Open Subtitle style in Global settings',
    '使用样式': 'Style', '逐句动画（导出时自动添加到每一句）': 'Per-cue animations (added to every cue on export)',
    '\\fad': '\\fad', '淡入淡出': 'Fade in/out', '淡入': 'Fade in', '淡出': 'Fade out', '最常用的整句淡入淡出，预览和导出均支持。': 'The common whole-cue fade; supported in preview and export.',
    '\\fade': '\\fade', '复杂淡入淡出': 'Complex fade', '启用': 'Enabled', '\\move': '\\move', '位移': 'Movement', '\\t': '\\t', '变换': 'Transform',
    '开始': 'Start', '结束': 'End', '加速度': 'Acceleration', 'ASS 标签（不含大括号）': 'ASS tags (without braces)',
    '起点倍率': 'Start scale', '入场': 'Entrance',
    '文字从起点倍率对应的字号缓动落定到正常字号（默认 0.8，从小放大；大于 1 则从大缩小）。句级': 'Text settles from the start scale to its normal size (default 0.8, growing in; above 1 shrinks down). Sentence-level',
    '{{文字}}': '{{text}}',
    '标记复用这组参数（不受上方开关影响）；开关只控制每句自动应用。': 'markers reuse these settings regardless of the toggle above; the toggle only controls automatic application to every cue.',
    '自定义 ASS 标签（不含大括号）': 'Custom ASS tags (without braces)', '进阶动画': 'Advanced animations',
    '例如 \\fs36\\bord4；不要填写大括号': 'Example: \\fs36\\bord4; do not include braces',
    '支持任意 ASS 标签导出；浏览器预览会尽量模拟常见的字号、缩放、旋转、颜色和描边变换。': 'Any ASS tags can be exported; browser preview approximates common size, scale, rotation, color, and outline transforms.',
    '当前方案': 'Current profile', '未选择': 'Not selected', '删除当前': 'Delete current', '删除当前样式或方案': 'Delete current style or profile',
    '重置': 'Reset', '恢复此内置条目的默认值': 'Restore this built-in entry to its defaults',
    '保存到本机用户级配置；Launcher 与 Editor 共享。': 'Saved to local user-level config; shared by Launcher and Editor.', '保存样式库': 'Save style library',
    '完成': 'Done', '内置条目不能删除': 'Built-in entries cannot be deleted', '删除当前条目': 'Delete current entry', '新样式': 'New style', '新 ASS 方案': 'New ASS profile',
    '样式数量已达到上限（64 个）': 'The style limit (64) has been reached', 'ASS 方案数量已达到上限（64 个）': 'The ASS profile limit (64) has been reached',
    '内置条目不能删除；可以直接修改其参数': 'Built-in entries cannot be deleted; edit their parameters directly',
    '正在保存用户级样式库…': 'Saving the user-level style library…', '正在保存到当前浏览器…': 'Saving to this browser…',
    '已与用户级配置同步': 'Synced with user-level config', '仅保存在当前浏览器（便携模式）': 'Saved only in this browser (portable mode)',
    '使用本地副本，尚未同步': 'Using a local copy; not synced yet', '本地已保存，服务器同步失败：未知错误': 'Saved locally; server sync failed: unknown error',
    '本地已保存，服务器同步失败：HTTP 403（页面已失效，请刷新网页后重试）': 'Saved locally; server sync failed: HTTP 403 (the page is stale; refresh it and try again)',
    '尚未与服务器同步；请检查当前样式并重试保存。': 'Not synced with the server yet; check the current styles and try saving again.',
    '使用本地副本，服务器同步失败': 'Using a local copy; server sync failed',
    '已开启 ASS 字幕模式预览': 'ASS subtitle preview enabled', '已恢复原有字幕预览': 'Original subtitle preview restored',
    '已保存到本机用户级配置；Launcher 与 Editor 共享。': 'Saved to local user-level config; shared by Launcher and Editor.',
    '样式库将根据打开方式保存。': 'The style library is saved according to how the Editor was opened.',
    '便携 Editor 仅保存到当前浏览器；请用 server-editor 打开后，才会与 Launcher 共享。': 'Portable Editor saves only to this browser; open it in server-editor to share it with Launcher.',
    '颜色字幕样式': 'Color caption style', '作为字幕颜色': 'As text color', '作为说话人名称颜色': 'As speaker name color', '作为描边颜色': 'As outline color', '不生效': 'No effect',
    'ASS 默认样式': 'ASS default style', '创建副本': 'Duplicate', '重命名': 'Rename',
    '设为主字幕样式': 'Set as main subtitle style', '设为副字幕样式': 'Set as secondary subtitle style',
    '设为 SRT 烧录样式': 'Set as SRT burn-in style', '设为 ASS 导出方案': 'Set as ASS export profile',
    '有颜色的字幕会使用对应颜色覆盖主色/描边，取决于「字幕样式」中的设置。': 'Colored captions override the primary/outline color with their own color, depending on the settings in Subtitle style.',
    '自定义色值': 'Custom color values', '恢复默认': 'Restore defaults',
    '自定义颜色会同步用于字幕列表、波形、预览和 ASS 导出；恢复默认即可使用内置色值。': 'Custom colors apply to the subtitle list, waveform, preview, and ASS export; restore defaults to use the built-in values.',
    '已恢复内置字幕颜色': 'Built-in subtitle colors restored',
    '基础样式': 'Basic style', '拓展样式': 'Extended style', '边框与阴影': 'Border and shadow', '对齐': 'Alignment',
    '描边颜色': 'Outline color', '底框颜色': 'Box color',
    '底框宽度': 'Box width', '底框不透明度': 'Box opacity', '背景底框': 'Background box',
    '0 = 全透明，100 = 不透明；对应 ASS 颜色的 alpha 通道': '0 = fully transparent, 100 = opaque; maps to the ASS color alpha channel',
    '缩小文本比例 (-文本-)': 'Small text scale (-text-)', '放大文本比例 (+文本+)': 'Large text scale (+text+)',
    '缩小文本比例': 'Small text scale', '放大文本比例': 'Large text scale',
    '_下划线_ 和 ~删除线~（也支持 ~~）可局部添加文字装饰。': '_Underline_ and ~strikethrough~ (also ~~) apply local text decoration.',
    '启用（* 或 **）': 'Enabled (* or **)',
    '需要调整强调色或者字体比例，可以前往': 'To adjust the emphasis color or font scale, go to', '编辑特殊文本样式': 'Edit special text styles',
    // inline action 之后的中文句号是独立文本节点；英文界面同样要变英文句号。
    '。': '.',
    '符号规则': 'Symbol rule', '无': 'None', '双符号': 'Double symbols', '单双皆可': 'Single or double symbols', '单双符号': 'Single or double symbols',
    '符号规则已关闭，字幕中的符号将保留原文。': 'Symbol rules are off; symbols in subtitles keep their literal text.',
    '特殊文本样式（MASS）': 'Special text styles (MASS)', '特殊文本': 'Special text',
    '什么是 MASS？': 'What is MASS?',
    '基于 Markdown 语法灵感的进阶式 ASS，也可以理解为 MAW-ASS。': 'An advanced ASS layer inspired by Markdown syntax; also read as MAW-ASS.',
    '强调': 'Emphasis', '缩小': 'Smaller', '放大': 'Larger',
    '下划线文本': 'Underlined text', '删除线文本': 'Struck text',
    '强调文字比例': 'Emphasis text scale', '缩小文字比例': 'Small text scale', '放大文字比例': 'Large text scale',
    '用成对符号标记特殊文本；开启的语法统一用于 ASS 主字幕、副字幕和叠加字幕的预览与导出。颜色与字号比例在 ASS 样式库中配置。': 'Mark special text with paired symbols. Enabled syntax applies to preview and export for all ASS caption tracks. Configure colors and size ratios in the ASS style library.',
    // 提示句子固定为双符号示例（双符号在任何非关闭规则下都生效），
    // 与 syncAssSymbolRule 的动态重建共用整句键。
    '你可以使用 **强调**、~~删除~~、--缩小--、++放大++、!!震动!!、>>淡入淡出<<、{{放大出现}} 来添加特殊样式。': 'Use **emphasis**, ~~strike~~, --smaller--, ++larger++, !!shake!!, >>fade in/out<<, and {{pop in}} to apply special styles.',
    '详见字幕右键菜单「左右添加字符」部分。': 'See the "Wrap with characters" section in the subtitle right-click menu.',
    '注释色': 'Comment color', '注释样式': 'Comment style', '注释文字比例': 'Comment text scale',
    '弱化': 'Subdued', '%%弱化%%': '%%subdued%%', '//斜体//': '//italic//',
    '强调文本语法': 'Emphasis syntax', '文字放大比例': 'Text scale', '强调样式': 'Emphasis style',
    '左右添加字符预设': 'Character wrapping presets',
    '左右添加字符': 'Wrap with characters', '自定义左右字符': 'Custom wrap characters',
    '左侧字符': 'Left characters', '右侧字符': 'Right characters', '插入': 'Insert',
    '音符': 'Music note', '淡出淡入': 'Fade in/out', '整句': 'Sentence',
    '原地震动': 'Shake in place', '放大出现': 'Pop in',
    'ASS 特殊文本样式': 'ASS text styles', '普通字符': 'Plain characters',
    '♪音符♪': '♪Music note♪', '♬双音符♬': '♬Double music notes♬', '[中括号]': '[Square brackets]',
    '左侧添加': 'Add on the left', '右侧添加': 'Add on the right',
    '输入左侧字符': 'Characters to add on the left', '输入右侧字符': 'Characters to add on the right',
    '自定义左右添加字符': 'Custom wrapping characters',
    '数字转换': 'Convert Chinese numerals', '将明确的中文数字转写为数字，前后留空格': 'Convert clear Chinese numerals to digits, with a space on each side',
    '左右添加字符（插入到字幕两端）': 'Wrap with characters (inserted at both ends)',
    '在选中字幕文本两端原样插入字符；不做样式转换，也不受「单双符号」规则影响。': 'Insert characters verbatim at both ends of the selected subtitles; no style conversion and unaffected by the single or double symbol rule.',
    '选中字幕已包裹相同符号，未重复添加': 'The selected subtitles are already wrapped with the same characters; nothing was added',
    '没有可添加字符的字幕': 'No subtitle to add characters to',
    '请至少输入一侧字符': 'Enter characters for at least one side',
    '请先选择要处理的字幕': 'Select subtitles to process first',
    '统一用于 ASS 主字幕、副字幕和叠加字幕的预览与导出。': 'Applies to ASS preview and export for main, extension, and overlay captions.',
    '单星号 *': 'Single asterisk *', '双星号 **': 'Double asterisks **',
    '文本颜色': 'Text color',
    '媒体': 'Media',  '语言': 'Language', '主题': 'Theme', '浅色': 'Light', '深色': 'Dark', '自动': 'Auto', '预览字幕': 'Subtitle preview', '预览副字幕': 'Secondary subtitle preview', '预览表情包': 'Sticker preview', '媒体播放控制': 'Media playback controls',
      '悬停预览画面': 'Preview frame on hover', 'JKL 播放键': 'JKL playback keys',
    '显示安全区参考线': 'Show safe area guides', '在视频画面上叠加 5% 与 10% 安全区参考线，用于判断字幕距画面边缘的距离': 'Overlay 5% and 10% safe area guides on the video to judge how far subtitles sit from the frame edges',
    '在播放器画面内预览主字幕': 'Preview the main subtitle in the player', '在波形区悬停鼠标时，播放器自动预览指针位置的画面': 'While hovering the waveform, the player automatically previews the frame at the pointer',
    '跳转时长': 'Seek duration', '每次跳转': 'Each jump', '跳转步长': 'Seek step', '媒体控制按钮和左右方向键每次跳转的毫秒数': 'Milliseconds to jump with the media controls and left/right arrow keys', '媒体控制按钮和左右方向键每次跳转的时间幅度': 'Time amount to jump with the media controls and left/right arrow keys', '控制按钮和左右方向键的跳转步长（单位：ms）': 'Seek step for the transport controls and left/right arrow keys (unit: ms)', '控制按钮和左右方向键的跳转步长。': 'Seek step for the transport controls and arrow keys.',
    '时间基准': 'Timebase', '时间单位': 'Time unit', '毫秒': 'Milliseconds', '帧': 'Frames',
    '吸附到帧': 'Snap to frame', '时间码分隔符': 'Timecode separator',
    '用帧编辑时，拖动和微调都按整帧。': 'In frame mode, dragging and nudging operate on whole frames.',
    '仅帧模式生效；切换到帧模式后可启用。': 'Only active in frame mode; switch to frame mode to enable it.',
    '帧时间码示例：HH:MM:SS:FF；只替换秒与帧之间的分隔符。': 'Frame timecode example: HH:MM:SS:FF; only the separator between seconds and frames changes.',
    '频谱颜色': 'Spectral colors', '正在应用频谱颜色…': 'Applying spectral colors…', '正在关闭频谱颜色…': 'Removing spectral colors…',
    '预览字幕颜色': 'Subtitle color preview', '按字幕颜色快照给预览字幕应用所选颜色样式，便于区分不同颜色的字幕；只影响播放器画面内的预览，不改变字幕文本': 'Apply the selected subtitle color style to the preview using each subtitle color snapshot; only affects the in-player preview, never subtitle text',
    '开启颜色到说话人名称的映射；开启后可在下方显示名称并编辑颜色对应的说话人名称': 'Enable the color-to-speaker mapping; after enabling, show and edit the speaker names below',
    '打开字幕颜色设置': 'Open subtitle color settings',
    '在导出的字幕开头加上说话人。只影响导出后的字幕，不会改动工程里的字幕文本。': 'Add the speaker name at the beginning of exported subtitles. This only affects exported subtitles and does not change the subtitle text in the project.',
    '🤓👆 你可以在': '🤓👆 You can configure color-to-speaker names in',
    '🤓👆 如果需要在导出字幕中也显示说话人，可前往': '🤓👆 To include speaker names in exported subtitles, go to',
    '设置。': ' settings.',
    '打开导出设置': 'Open export settings',
    '中配置颜色对应的说话人名。': ' settings.',
    '用说话人作为后缀': 'Use speaker names as filename suffixes',
    '勾选后按说话人名称生成彩色字幕文件名后缀；没有对应名称时回退为颜色': 'When enabled, use the speaker name as the colored subtitle filename suffix; fall back to the color when no name is mapped',
    '播放': 'Play', '暂停': 'Pause', '后退 1000ms': 'Back 1000ms', '前进 1000ms': 'Forward 1000ms',
    '媒体进度': 'Media progress', '音量': 'Volume', '速度': 'Speed', '播放速度': 'Playback speed',
    '全屏': 'Fullscreen', '退出全屏': 'Exit fullscreen',
    '显示': 'Display', '筛选': 'Filter', '隐藏禁用': 'Hide disabled',  '批量操作 ▾': 'Batch operations ▾', '批量操作': 'Batch actions', '批量替换…': 'Batch replace…',
    '字幕处理': 'Subtitle processing', '对字幕进行查找替换、修剪空白、前后添加字符等操作': 'Find and replace, trim whitespace, add leading or trailing characters, and more',
    '字数阈值': 'Character threshold', '仅看超长': 'Long only', '字幕列表设置': 'Subtitle list settings',
    '保留拆分结果显示': 'Keep split results visible', '点击字幕后自动滚动': 'Auto-scroll after clicking a subtitle', '显示内容': 'Displayed content',
    '当前': 'Current', '已选': 'Selected', '波形': 'Waveform', '音频波形区': 'Audio waveform', '波形设置': 'Waveform settings', '波形轨道徽标（开启后）：': 'Waveform track badges (when enabled):', '使用频谱缓存按主频给波形着色；关闭时使用原来的纯色波形': 'Color the waveform using the spectral cache by dominant frequency; when disabled, use the original solid-color waveform',
    '多行': 'Multi-row', '基础': 'Basic', '保存导出': 'Save & export', '扩展功能': 'Extensions', '隐藏': 'Hidden',
     '分割': 'Razor', '跳过空隙': 'Skip gaps', '跳过静音空隙': 'Skip silent gaps during playback', '未扫描空隙': 'Gaps not scanned', '工作区': 'Workspace',
    '拼合字幕': 'Join / merge subtitles', '拼合参数': 'Snap parameters',
    '拼接/合并参数': 'Join / merge parameters',
    '吸附间隔': 'Snap intervals',
    '将间隔过短的前后字幕直接吸附在一起；0 表示不处理间隔': 'Snap adjacent subtitles with short gaps directly together; 0 leaves gaps unchanged',
    '向前：后方字幕起点吸附到前方字幕终点；向后：前方字幕终点吸附到后方字幕起点': 'Forward: snap the later subtitle start to the earlier subtitle end; backward: snap the earlier subtitle end to the later subtitle start',
    '合并短句': 'Merge short cues',
    '过短字幕与相邻字幕间隔在阈值内时吸收，间隔为 0ms 也会生效；关闭后只吸附间隔': 'Absorb short subtitles when the adjacent gap is within the threshold; 0 ms gaps also apply; when off, only snap gaps',
    '延长字幕': 'Extend subtitles', '延长参数': 'Extension parameters',
    '文本打轴': 'Text timing',
    '波形打轴': 'Waveform timing',
    '关闭文本打轴工具窗': 'Close the text timing panel',
    '当前待上屏字幕': 'Current cue ready to place',
    '待粘贴': 'Waiting',
    '就绪': 'Ready',
    '打轴中': 'Live',
    '已完成': 'Done',
    '准备文稿': 'Prepare script',
    '下一句': 'Next line',
    '即将上屏': 'Up next',
    '在下方粘贴多行文稿，开启后拖动波形即可依次上屏': 'Paste a multi-line script below, then drag on the waveform to place each line.',
    '当前队列已全部上屏，可撤销调整或粘贴新文稿': 'All queued lines are placed. Undo to adjust or paste a new script.',
    '待打轴队列': 'Script queue',
    '空行自动跳过': 'Blank lines skipped',
    '队列锁定 · 暂停可编辑': 'Locked · pause to edit',
    '粘贴多行文稿，每行一条字幕…': 'Paste a multi-line script, one subtitle per line…',
    '待打轴文本': 'Text to time',
    '标点换行': 'Split at punctuation',
    '使用「拆分时移除的标点符号」设置转换待打轴文本': 'Split the draft using the punctuation configured for trimming at splits',
    '请先在全局设置的「拆分合并」中配置要移除的标点符号': 'Choose punctuation to trim in Editor Settings → Split & Merge first',
    '开始连续输入': 'Start continuous input',
    '暂停连续输入': 'Pause continuous input',
    '在波形上左键拖动划出时间': 'Drag on the waveform to time each line',
    '点击暂停后可继续编辑文稿': 'Pause to edit the remaining script',
    '可按 {shortcut} 撤销最后一句或粘贴新文稿': 'Press {shortcut} to undo or paste a new script',
    '可点击撤销按钮撤销最后一句或粘贴新文稿': 'Click the Undo button to undo or paste a new script',
    '剩余': 'Left',
    '0 行': '0 lines',
    '全部打轴完成': 'All lines placed',
    '请先打开可用的时间轴': 'Open a timeline first',
    '最近上屏': 'Recently placed',
    '最多 3 句': 'Last 3',
    '拖动波形上屏后，最近 3 句会显示在这里': 'The last 3 placed lines will appear here',
    '左键拖动划出时间 · {shortcut} 撤销 · Esc 关闭': 'Drag to place · {shortcut} undo · Esc close',
    '左键拖动划出时间 · 撤销按钮 · Esc 关闭': 'Drag to place · Undo button · Esc close',
    '直接修改字幕时间轴，整个操作一次撤销': 'Edits the subtitle timeline directly; the whole run is one undo step',
    '先向前、再向后；整个操作一次撤销': 'Extends earlier first, then later; the whole run is one undo step',
    '向前延长': 'Extend earlier', '向后延长': 'Extend later', '执行': 'Run',
    '向字幕起点前延长，不越过前一条字幕边界；0 表示不处理': 'Extend the subtitle start earlier without crossing the previous subtitle; 0 disables it',
    '向字幕终点后延长，不越过后一条字幕边界；0 表示不处理': 'Extend the subtitle end later without crossing the next subtitle; 0 disables it',
    '有选中字幕时只处理选中项，否则处理全部字幕': 'Process selected subtitles when any are selected; otherwise process all subtitles',
    '打开可拖动的延长字幕工具窗': 'Open the draggable subtitle-extension tool',
    '关闭延长字幕工具窗': 'Close the subtitle-extension tool',
    '向前延长时长必须是大于等于 0 的数字': 'The earlier-extension duration must be a number greater than or equal to 0',
    '向后延长时长必须是大于等于 0 的数字': 'The later-extension duration must be a number greater than or equal to 0',
    '间隔上限': 'Interval limit', '拓展方向': 'Snap direction', '吸附方向': 'Snap direction',
    '向前拓展': 'Extend earlier', '向后拓展': 'Extend later',
    '向前吸附': 'Snap earlier', '向后吸附': 'Snap later',
    '相邻字幕间隔在此范围内时，延长字幕时长并把它们拼在一起；0 表示不处理':
      'When adjacent subtitle intervals are within this threshold, extend their timing to snap them together; 0 disables it',
    '将间隔过短的前后字幕直接吸附在一起，去除中间的短暂空白；0 表示不处理':
      'Snap nearby subtitles together to remove the brief gap between them; 0 disables it',
     '短句上限': 'Short-cue limit', '合并方向': 'Merge direction',
    '向前吸收': 'Into previous', '向后吸收': 'Into next',
    '相邻字幕间隔小于此值时，延长字幕时长并把它们拼在一起；0 表示不处理':
      'When the interval between adjacent subtitles is below this value, extend their lengths to snap them together; 0 disables it',
    '向前：后方字幕的起点前拓；向后：前方字幕的终点后延':
      'Earlier: the later subtitle extends its start backward; Later: the earlier subtitle extends its end forward',
    '向前：后方字幕的起点吸附到前方字幕的终点；向后：前方字幕的终点吸附到后方字幕的起点':
      'Earlier: snap the later subtitle start to the earlier subtitle end; Later: snap the earlier subtitle end to the later subtitle start',
    '中文少于 N 个字 / 英文少于 N 个词即视为过短字幕':
      'Fewer than N Chinese characters or N English words counts as a short subtitle',
    '向前：过短字幕并入上一条；向后：并入下一条':
      'Into previous: a short subtitle merges into the previous one; Into next: into the next one',
    '过短的字幕直接并入相邻字幕；关闭后只拼合间隔':
      'Short subtitles merge into a neighbor; when off, only intervals are snapped',
    '过短字幕也必须与相邻字幕间隔在上方阈值内才会吸收；关闭后只吸附间隔':
      'Short subtitles are absorbed only when the adjacent interval is within the threshold above; when off, only intervals are snapped',
    '关闭后只吸附间隔，不合并任何字幕': 'When off, only intervals are snapped and no subtitles are merged',
    '按当前参数处理整段工程': 'Process the whole project with these parameters',
    '没有需要拼合的间隔或过短字幕': 'No intervals or short subtitles to join',
    '字幕时长不足 200ms，无法拆分': 'Subtitles shorter than 200 ms cannot be split',
    '字幕列表编辑': 'Subtitle list editor', '右侧整列波形': 'Waveform column right',
    '三折叠布局': 'Three-fold layout', '大荧幕布局': 'Cinema screen layout',
    '编辑布局': 'Edit layout', '完成布局': 'Done editing', '重置工作区': 'Reset workspace',
    '已保存工作区': 'Saved workspaces',
    '保存工作区': 'Save workspace', '另存为工作区': 'Save workspace as', '删除工作区': 'Delete workspace',
    '工作区配置 ▾': 'Workspace configuration ▾', '导出工作区配置': 'Export workspace configuration', '导入工作区配置': 'Import workspace configuration',
    '开启后，拖动或微调同轨相邻字幕时默认保持联动；按住 {alt} 临时解除。关闭后默认独立调整；按住 {alt} 临时联动': 'When enabled, dragging or fine-tuning adjacent cues on the same track links them by default; hold {alt} to temporarily separate them. When disabled, they adjust independently by default; hold {alt} to temporarily link them.',
    '关闭后默认独立调整相邻字幕；按住 {alt} 临时反转为联动。开启后默认吸附联动；按住 {alt} 临时解除。': 'When disabled, adjacent cues adjust independently by default; hold {alt} to temporarily link them. When enabled, linking is the default; hold {alt} to temporarily separate them.',
    '当前为相邻字幕自动吸附模式，按住 {alt} 可以临时解除吸附。': 'Auto-snap between adjacent subtitles is on. Hold {alt} to temporarily disable it.',
    '当前未启用相邻字幕自动吸附，按住 {alt} 可以临时启用。': 'Auto-snap between adjacent subtitles is off. Hold {alt} to temporarily enable it.',
    '中缝联动：中缝拖动两侧一起移动，手柄只调整单侧字幕。': 'Seam link: Drag the seam to move both edges, or drag an edge handle to adjust one subtitle.',
    '已允许字幕重叠；在已有主字幕的时间范围内，按住 {mod} 在波形空白处拖动，或用右键菜单创建叠加字幕': 'Overlapping subtitles enabled. To create an overlay subtitle, hold {mod} and drag on an empty part of the waveform within an existing main subtitle’s time range, or use the context menu.',
    '全局设置': 'Global settings', '字幕时间调整': 'Subtitle timing adjustment', '联动调整相邻字幕': 'Link adjacent subtitles', '贴合字幕边界': 'Attached-cue boundary', '中缝联动': 'Seam link', '传统模式': 'Classic', '设置相接字幕边界的拖动方式：新模式拖动贴合中缝时两侧联动，传统模式沿用自动吸附开关': 'Choose how attached-cue boundaries react to dragging: the new mode links both sides when you drag the seam between attached cues; the classic mode follows the auto-snap toggle.', '拖动贴合字幕中间的中缝：两侧边界一起联动；单独拖动左右手柄只调整当前字幕（类似达芬奇）。': 'Drag the seam between attached cues to move both edges together; drag either side handle to trim only that cue (similar to DaVinci Resolve).', '操作': 'Behavior', 'Esc 放弃修改': 'Esc discards edits', '开启后，按 Esc 会恢复当前字幕编辑前的文本；关闭后按 Esc 保留文本改动并退出编辑': 'When enabled, Esc restores the text from before editing; when disabled, Esc keeps text changes and exits editing.', '关闭后按 Esc 保留文本改动；开启后恢复编辑前的文本。': 'When disabled, Esc keeps text changes; when enabled, it restores the text from before editing.', '快捷键时间基准': 'Keyboard operation reference', 'B/Z/X/N 快捷键使用鼠标位置或当前播放头作为时间基准': 'B/Z/X/N keyboard operations use the pointer position or current playhead as their time reference', '帮助': 'Help',
    '等待波形数据': 'Waiting for waveform data', '波形处理': 'Waveform processing',
    '波形暂不可用': 'Waveform unavailable',
    '仅字幕时间轴': 'Subtitle-only timeline',
    '等待导入字幕或媒体': 'Waiting for subtitles or media',
    '导入字幕或媒体后显示时间轴': 'Import subtitles or media to show the timeline',
    '波形数据尚不可用，无法按音量判断空隙。': 'Waveform data is unavailable. Silence detection requires audio peaks.',
    '扫描参数': 'Scan parameters',
    '按波形音量扫描内部空隙，不改写原时间轴': 'Scan internal gaps from waveform volume without changing the original timeline',
    '最短静音': 'Minimum silence', '短于此值不处理': 'Ignore shorter gaps',
    '音量阈值': 'Volume threshold', '达到此音量才算有声': 'Audio is active at this level',
    '高级设置': 'Advanced settings', '空隙检测与调整': 'Gap detection and adjustment', '预留量、滞回等检测细节': 'Padding, hysteresis, and detection details', '预留量、滞回与边界调整': 'Padding, hysteresis, and boundary adjustment',
    '禁用空隙内字幕': 'Disable subtitles in gaps', '按覆盖率和剩余时长筛选': 'Filter by coverage and remaining duration',
    '覆盖率': 'Coverage', '空隙覆盖字幕时长达到此比例': 'Gap-covered time reaches this ratio',
    '剩余时长阈值': 'Remaining duration threshold', '覆盖后剩余字幕时长不超过此值': 'Remaining subtitle time after coverage cannot exceed this',
    '禁用字幕': 'Disable subtitles', '按以上条件处理主字幕': 'Apply the rules above to main subtitles',
    '符合条件的字幕已全部禁用': 'All matching subtitles are already disabled', '没有符合条件的字幕': 'No subtitles match the rules',
    '句首保留': 'Keep at line start', '句尾保留': 'Keep at line end', '滞回': 'Hysteresis', '进一步收缩空隙': 'Shrink gaps further', '在现有基础上，使当前所有空隙进一步收缩': 'Further shrink all current gaps based on the existing ranges',
    '扫描并移除': 'Scan and remove',
    '扫描静音': 'Scan for silence',
    '只替换静音检测结果，保留对齐和手工调整': 'Replace only audio-gate results; preserve alignment and manual adjustments',
    '根据当前参数重新分析整段波形': 'Analyze the full waveform with these settings',
    '尚未扫描空隙。': 'Gaps have not been scanned.',
    '未能找到符合门限的静音空隙；尝试提高「音量阈值」来检测更多静音。': 'No silence gaps matched the current thresholds. Try increasing “Volume threshold” to detect more silent regions.',
    '每段空隙开头保留的静音，避免上一句收尾被切掉': 'Keep this much silence at each gap start to protect the previous ending',
    '每段空隙结尾保留的静音，避免下一句贴得太紧': 'Keep this much silence at each gap end so the next line is not too tight',
    '当音频判定为有声时，需要降低到比阈值更低 2 dB 的时候才视作恢复静音。建议 1–3 dB，过高会延迟回到静音': 'After audio becomes active, it must fall 2 dB below the threshold to become silent again. Recommended: 1–3 dB.',
    '滚轮可调数值 · Esc 关闭': 'Use the wheel to adjust values · Esc to close',
    '未导入媒体': 'No media loaded', '需重新扫描': 'Rescan needed', '人工修正': 'manually adjusted',
    '上次打开': 'Last opened', '已失效': 'Missing',
    '全部清理': 'Clear all', '字幕列表显示': 'Subtitle list',
    '清理恢复空隙': 'Clear restored gaps', '已清理恢复空隙': 'Restored gaps cleared',
    '将已恢复的空隙移除，还原成无空隙的区域': 'Clear the restored gap records so these regions are kept without gap markings',
    '将所有的空隙（包括恢复的）全部移除，完全清空': 'Clear all gap records, including restored gaps',
    '序号': 'Index', '时间码': 'Timecode', '表情包': 'Stickers', '字数': 'Characters',
    '点击字幕列表时自动滚动': 'Auto-scroll when clicking the subtitle list',
    '仅影响“仅看超长”筛选和字幕字数标记': 'Only affects the “Long only” filter and subtitle character markers',
    '开启后，在“仅看超长”筛选中拆分出的字幕会暂时保留，直到点击其他字幕、波形或空白处': 'When enabled, split subtitles stay visible in the “Long only” filter until another subtitle, the waveform, or blank space is clicked',
    '关闭后，通过字幕列表点击字幕时不会自动滚动列表': 'When disabled, clicking a subtitle in the list will not scroll the list',
    '字幕编辑显示': 'Subtitle editor', '编辑': 'Edit', '编辑设置': 'Editor settings', '跳转按钮': 'Navigation buttons', '前后跳转': 'Navigation buttons', '时间操作': 'Time actions',
    '编辑操作': 'Editing actions', '按键调整字幕': 'Keyboard subtitle adjustment', '单击行为': 'Click behavior', '点击字幕': 'When a subtitle is clicked', '仅选中': 'Select only', '选中并播放': 'Select and play', 'JKL 播放模式': 'JKL playback mode', '播放模式': 'Playback mode', '慢速和倍速': 'Slower and faster', '倒放和正放': 'Reverse and forward', '倒放/停止/正放': 'Reverse/stop/forward', '倒放/停止/1×播放': 'Reverse/stop/1× play', '选择 J/K/L 的播放控制方式': 'Choose how J/K/L control playback', 'J 倒放，K 停止（重置播放速度），K 播放。多次按 J/K 可以倍增速度。': 'J reverses; K stops (resetting playback speed), and K plays. Press J/K repeatedly to multiply the speed.',
    '合并铸造特效': 'Merge forge effect', '手动合并字幕时，在波形接缝处显示火花并播放音效': 'Show sparks and play a sound at the waveform seam when manually merging subtitles',
    '字幕忍者': 'Subtitle Ninja', '开启后，分割工具改用 🔪 图标，并可启用拆分音效与刀光特效': 'When enabled, the Razor tool uses a 🔪 icon, and split sounds and slash effects become available', '播放音效': 'Play sound', '开启后，成功拆分时播放随机刀光音效': 'When enabled, successful splits play a random slash sound', '刀光特效': 'Slash effect', '开启后，成功拆分时在屏幕上显示一道白色刀光': 'Show a white slash across the screen after a successful split', '刀光长度': 'Slash length', '刀光长度，按视口高度的百分比计算': 'Slash length as a percentage of the viewport height', '随机角度': 'Random rotation', '0 度为完全垂直；30 度表示在左右各 30 度范围内随机倾斜': '0° is fully vertical; 30° tilts randomly within ±30°', '打开字幕忍者模式，让拆分字幕变得更加有趣': 'Open Subtitle Ninja mode to make splitting subtitles more fun',
    '副字幕总时长不足 200ms，无法联动拆分': 'The secondary subtitle is shorter than 200ms, so a linked split is impossible', '主字幕总时长不足 200ms，无法联动拆分': 'The main subtitle is shorter than 200ms, so a linked split is impossible', '主副字幕时间重叠不足，无法找到共同切点': 'The main and secondary subtitles overlap too little to share a split point', '副字幕总时长不足 200ms，无法拆分': 'The secondary subtitle is shorter than 200ms, so it cannot be split', '当前切点无法同时拆分主副字幕，请调整断点位置': 'This cut point cannot split both subtitles; adjust the break position', '当前断点无法把主副字幕文本各拆成两段': 'This break position cannot split both subtitle texts into two parts',
    '选中并跳转': 'Select and seek', '跳转目标': 'Seek target', '字幕开头': 'Subtitle start', '鼠标位置': 'Pointer position',
    '点击鼠标时暂停播放': 'Pause when clicking during playback',
    '开启后，播放过程中通过鼠标点击字幕或波形跳转时会暂停；暂停时不受影响': 'When enabled, mouse clicks that seek from subtitles or the waveform pause playback; clicks while paused are unchanged',
    '播放时点击字幕、波形或空隙跳转后暂停；暂停时的点击行为不变。': 'While playing, clicking a subtitle, the waveform, or a gap seeks and then pauses; click behavior while paused is unchanged.',
    '主字幕自动使用时间码拆分': 'Automatically split the main subtitle using timecodes',
    '已勾选“主字幕自动使用时间码拆分”，但当前主字幕没有可用的字词时间码，本次设置不生效，已改用拆分面板。': '“Automatically split the main subtitle using timecodes” is enabled, but this subtitle has no usable word timestamps, so the setting does not apply here. The split dialog is used instead.',
    '开启时，有可用字词时间码的主字幕会自动按时间码拆分；联动拆分时主字幕显示为不可交互的时间码锚点。关闭后主字幕也打开拆分弹窗，并默认定位到时间码对应位置': 'When enabled, main subtitles with usable word timestamps split automatically by timecode; in linked splits, the main subtitle appears as a non-interactive timecode anchor. When disabled, main subtitles also open the split dialog, initially positioned at the timecode location',
    '开启时，有可用字词时间码的主字幕会自动按时间码拆分；联动拆分时主字幕显示为不可交互的时间码锚点。关闭后主字幕也打开拆分弹窗，并默认定位到时间码对应位置。': 'When enabled, main subtitles with usable word timestamps split automatically by timecode; in linked splits, the main subtitle appears as a non-interactive timecode anchor. When disabled, main subtitles also open the split dialog, initially positioned at the timecode location.',
    '主字幕自动使用时间码拆分：单轨可直接拆分；联动弹窗中主轨显示为不可交互的时间码锚点': 'Automatically split the main subtitle using timecodes: single-track splits can be direct; linked dialogs show the main track as a non-interactive timecode anchor',
    '启用后，可在右上角「全局设置 → 拆分合并」中配置是否使用时间码拆分。': 'When enabled, configure timecode splitting in "Global settings - Split & merge" at the top right.',
    '主字幕拆分使用字词时间码': 'Use word timestamps when splitting the main subtitle',
    '开启时，波形拆分优先使用主字幕的字词时间码；没有可用时间码时自动打开拆分弹窗；关闭后始终打开拆分弹窗。字幕列表拆分不受影响': 'When enabled, waveform splits prefer the main subtitle\'s word timestamps; when no usable timestamps exist, open the split dialog automatically; when disabled, always open the split dialog. Subtitle-list splits are unchanged',
    '暂停时只跳转，不自动播放；播放中跳转后继续播放。': 'When paused, seek without starting playback; while playing, keep playing after seeking.',
    '跳转到字幕起点，并在暂停时自动开始播放。': 'Seek to the subtitle start and start playback when paused.',
    '只选中，不改变播放位置；可用 F 或右键菜单跳转并播放。': 'Select only without changing the playhead; use F or the context menu to seek and play.',
    '字幕列表点击始终跳转到字幕开头；此设置只影响波形区点击字幕块': 'Subtitle-list clicks always seek to the subtitle start; this setting only affects waveform subtitle clicks',
    '双语字幕列表显示方式': 'Bilingual-subtitle list display mode', '英文、西文等按空格拆分请选择「单词型」；中文、日文等按字符拆分请选择「字符型」。': 'Choose Word-based for English and other space-separated languages; choose Character-based for Chinese, Japanese, and other character-separated languages.',
    '单词型：英语、西文等按空格拆分': 'Word-based: English and other space-separated languages',
    '字符型：中文、日文等按字符拆分': 'Character-based: Chinese, Japanese, and other character-separated languages',
    '分别选中主轨和副轨字幕后建立绑定': 'Select one main-track and one secondary-track subtitle to bind them',
    '移除当前选中字幕的绑定关系': 'Remove the binding for the selected subtitle',
    '批量对齐选中的副字幕到各自主字幕时间轴': 'Batch-align selected secondary subtitles to their main-subtitle timelines',
    '将当前选中的副字幕批量对齐到各自绑定的主字幕时间范围': 'Batch-align the selected secondary subtitles to their bound main-subtitle ranges',
    '合并字幕时插入字符': 'Merge separator', '留空则直接拼接': 'Leave blank to join directly',
    '合并两条字幕时，中间插入的字符（如果不需要可以留空）': 'Characters inserted between merged subtitles (leave blank to join directly)',
    '字幕编辑拆分按键': 'Subtitle split key', '字幕（编辑状态下）拆分按键': 'Subtitle split key (while editing)',
    '拆分': 'Split', '确认': 'Confirm', '退出编辑': 'Exit editing', '换行': 'Newline',
    '选中整组': 'Select the whole group', '选中字幕时，同时选中和它相同颜色/表情包的字幕': 'When a subtitle is selected, also select subtitles with the same color or sticker', '或': 'or',
    '显示范围': 'Visible range', '振幅': 'Amplitude',
    '5 秒': '5 sec', '10 秒': '10 sec', '20 秒': '20 sec', '30 秒': '30 sec',
    '每行长度': 'Seconds per row', '每行高度': 'Row height', '静音空隙': 'Silent gaps',
    '空隙编辑': 'Gap editing', 'Alt+点击': 'Alt+click', 'Option+点击': 'Option+click',
    '中键拖动': 'Middle-button drag', '分组标记': 'Group markers', '允许拖动指针': 'Drag to move playhead',
    '彩色字幕统一导出': 'Export colored subtitles together',
    '选中时，会将所有不同颜色的字幕按「文件名_颜色」格式统一导出；否则每个颜色都会弹出单独的保存框。': 'When enabled, export all color groups as filename_color; otherwise each color opens its own save dialog.',
    'Oi！检测到你添加了表情包，是否需要帮你打开「设置」中的字幕列表/编辑区的表情包显示开关？   ヾ(´･ω･｀)ﾉ': 'Oi! You added a sticker. Would you like to enable sticker display in the subtitle list and editor under Settings?   ヾ(´･ω･｀)ﾉ',
    'SRT 首条从 0 开始': 'Start the first SRT cue at 0',
    '首条字幕时间从 0 开始': 'Start the first subtitle at 0',
    '只把第一条导出字幕的起点拉到 00:00，保留其结束时间和后续字幕时间码；不改动工程或 OTIO 的时间轴': 'Only move the first exported subtitle to 00:00; keep its end time and all later timecodes unchanged in the project and OTIO',
     '请选择你要执行的行为：': 'Choose what to do:',
    '替换当前字幕': 'Replace current subtitles', '作为副字幕': 'Use as secondary subtitles', '导入': 'Import',
    '替换副轨': 'Replace secondary track',
    '使用工程字幕作为副字幕': 'Use project subtitles as secondary subtitles',
    '联动拆分副字幕': 'Split linked secondary subtitle', '主字幕拆分': 'Main subtitle split', '副字幕拆分': 'Secondary subtitle split',
    '当前切分位置固定为波形指针位置': 'The split position is fixed to the waveform pointer', '当前切分位置由字词时间码推定': 'The split position is inferred from word timestamps', '默认位置参考主字幕字词时间码，可继续调整': 'The default position follows the main subtitle word timestamps and can be adjusted',
    '移动鼠标并点击选择拆分断点。': 'Move the mouse and click to choose a split boundary.',
    '字符型语言（中文等）按字符拆分。': 'Character-based languages such as Chinese split by character.',
    '单词型语言（英语等）只在空格处切分，确保不会拆碎单词；可在双语字幕 ⚙️ 设置中切换语言类型。': 'Word-based languages such as English split only at spaces so words stay intact; switch the language type in the bilingual-subtitle ⚙️ settings.',
    '移动鼠标并点击选择的拆分断点；字符型语言（中文等）按字符拆分，单词型语言（英语等）只在空格处切分，确保不会拆碎单词。你可以在双语字幕设置中切换语言类型。': 'Move the mouse and click to choose a split boundary. Character-based languages such as Chinese split by character; word-based languages such as English split only at spaces so words stay intact. Change the language type in the bilingual-subtitle settings.',
    '选择副字幕拆分点': 'Choose a secondary subtitle split point', '选择副字幕断点': 'Choose a secondary subtitle split point', '选择主字幕拆分点': 'Choose a main subtitle split point', '主字幕按时间码定位，选择副字幕拆分点': 'Main subtitle positioned by timecode; choose the secondary subtitle split point', '⌚️ 主字幕按时间码会拆在这里': '⌚️ The main subtitle will split here by timecode', '主字幕按时间码拆分位置，不可交互': 'Main subtitle timecode split position; not interactive', '主字幕按时间码拆分于此处，不可交互': 'The main subtitle splits here by timecode; not interactive',
    '在鼠标位置拆分': 'Split at pointer position', '拆分副字幕': 'Split secondary subtitle',
    '拆分并保留原文': 'Split and keep the original text', '拆分后两边保留相同的字幕文本': 'Keep the same subtitle text on both sides after splitting',
    '取消（Esc）': 'Cancel (Esc)', '拆分（Enter / B）': 'Split (Enter / B)', '全部拆分后自动提交': 'Auto-submit after all split points are selected',
    '分割工具（R）：点击字幕块在指针位置安全拆分（默认按字词时间码对齐；没有可用字词时间码或关闭设置后打开拆分点弹窗，拒绝 100ms 以内的边缘拆分）；Esc 切回选择': 'Razor tool (R): click a subtitle block to safely split at the pointer (by default aligned to word timestamps; when no usable word timestamps exist or the setting is disabled, open the split-point dialog; reject splits within 100 ms of an edge); Esc returns to Select',
    '菜单': 'Menu', '显示菜单': 'Show menu', '单击': 'Click',
    'Shift+点击': 'Shift+click', 'Ctrl+点击': 'Ctrl+click',
    'Shift+拖拽空白处': 'Shift+drag blank area', '框选字幕': 'Box-select subtitles',
    'Shift+滚轮': 'Shift+wheel', 'Ctrl+滚轮': 'Ctrl+wheel',
    'Ctrl+Shift+滚轮': 'Ctrl+Shift+wheel',
    '（编辑字幕文本时）在文字光标处拆分': 'Split at the text cursor (while editing)',
    '空隙状态': 'Gap states', '移动与调整': 'Movement and adjustment', '清理空隙': 'Clear gap',
    'Alt+左键拖动': 'Alt+left-drag', 'Option+左键拖动': 'Option+left-drag', '左键拖动': 'left-drag', 'Ctrl+拖动': 'Ctrl+drag', 'Cmd+拖动': 'Cmd+drag',
    '切换空隙的启用/禁用状态': 'Toggle whether the gap is enabled', '添加新的移除空隙': 'Add a new removed gap',
    '空白处添加新的移除空隙；已移除空隙内拖动只恢复拖过的范围': 'Add a gap on empty waveform space; inside a removed gap, restore audio only where you drag',
    '（添加空隙也可以在右键中选择「添加空隙」）': '(You can also choose “Add gap” from the context menu)',
    '（也可以在右键中选择「添加空隙」）': '(You can also choose “Add gap” from the right-click menu)',
    '移动空隙': 'Move the gap', '复制空隙': 'Copy the gap', '调整空隙范围': 'Adjust the gap range',
    '添加静音区段；': 'add a silent region; ', '添加恢复区段': 'add a restored region',
    '「边界与中键」可同时使用两种操作。': '“Boundary and middle” enables both operations.',
    '具体操作取决于': 'The exact behavior depends on',
    '「高级编辑」中的「空隙编辑」，其中「边界与中键」可同时使用两套操作。': '“Gap editing” under “Advanced editing” in Global settings; “Boundary and middle” enables both operation sets.',
    '仅在拖动边界模式生效': 'Only active in Boundary drag mode',
    '仅在中键拖动模式生效': 'Only active in Middle-button drag mode',
    '点击「扫描静音」按当前参数扫描并替换检测结果': 'Click “Scan for silence” to scan with the current parameters and replace the results',
    '点击「进一步收缩空隙」在现有结果上继续收缩': 'Click “Shrink gaps further” to shrink the current gaps again',
    '点击「禁用字幕」批量禁用空隙内字幕（右侧显示可禁用数量）': 'Click “Disable subtitles” to batch-disable subtitles in gaps (the hint shows the number available to disable)',
    '工具窗底部可清理全部空隙；操作支持撤销/重做。': 'Use “Clear all” at the bottom of the tool window to clear all gaps; operations support undo/redo.',
    '操作支持撤销/重做。': 'Operations support undo/redo.',
    '在「': 'In “', '」中点击「全部清理」 清除所有空隙': '”, click “Clear all” to clear all gaps',
    '在空隙上右键选择「清理空隙」 清除当前空隙': 'Right-click a gap and choose “Clear gap” to clear the current gap',
    'Alt+中键拖动': 'Alt+middle-button drag', 'Option+中键拖动': 'Option+middle-button drag',
    '选中': 'Select', '双击': 'Double-click',
    '原地编辑已选字幕（最后点击在列表）': 'Edit the selected subtitle in place (last click in the list)',
    '聚焦字幕编辑区（其它区域）': 'Focus the subtitle editor (other regions)',
    '在鼠标所指的已选字幕文字处拆分（列表内）': 'Split the selected subtitle text under the pointer (in the list)',
    '在鼠标所指的音频位置拆分（波形上；列表外按播放指针）': 'Split at the audio position under the pointer (on the waveform; elsewhere at the playhead)',
    '进入字幕编辑区（仅单选时）': 'Focus subtitle editor (single selection only)', '退出字幕编辑区（文本编辑时）': 'Exit subtitle editor (while editing)', '清除字幕选择（非编辑状态）': 'Clear subtitle selection (when not editing)',
    '选中所有字幕': 'Select all subtitles', '选中所有字幕（非编辑状态）': 'Select all subtitles (when not editing)',
    '右键': 'Right-click', '通用': 'General', '基础操作': 'Basic operations', '快捷操作': 'Shortcuts', '字幕操作': 'Subtitle actions', '波形区字幕操作': 'Waveform subtitle actions',
    '进阶': 'Advanced', '帮助分区': 'Help sections',
    '鼠标操作': 'Mouse actions', '选择操作': 'Selection', '快捷功能': 'Quick actions', '切换工具': 'Switch tools',
    '处理范围': 'Scope',
    '集中编辑字幕文本，可预览拆分、合并和字词时间码映射': 'Edit subtitle text in one place and preview split, merge, and word-timing mappings',
    '按步骤替换、修剪空白或转换格式，并预览最终结果': 'Replace text, trim whitespace, or format subtitles in steps, then preview the final result',
    '文本处理支持勾选「仅处理选中的字幕」限定范围': 'Check “Process selected subtitles only” to limit text processing to the selection',
    '波形区操作': 'Waveform actions', '空白波形区': 'Blank waveform area', '波形外观调整': 'Waveform appearance', '静音空隙操作': 'Silent-gap operations', '字幕列表': 'Subtitle list',
    'WASD 方向键': 'WASD directional keys', '选择前/后字幕': 'Select previous/next subtitle', '连选前/后字幕': 'Extend selection backward/forward',
    '选择并显示当前轨道首/末条可见字幕': 'Select and reveal the first/last visible subtitle on the current track',
    '在波形区的': 'In the waveform area, use the', '⚙️设置按钮': '⚙️ Settings button', '中，可调整音频波形外观的具体参数。': 'to adjust the specific appearance parameters of the audio waveform.',
     '播放头': 'Playhead',
    'B/Z/X/N 使用鼠标所在波形位置；波形外不执行时间操作。': 'B/Z/X/N use the mouse position in the waveform; outside it, timing actions do nothing.',
    'B/Z/X/N 使用当前播放头位置；无当前字幕目标时使用主轨。': 'B/Z/X/N use the current playhead; when no cue target is active, they use the main track.',
    '其实就是用 WASD 啦，从字幕列表看是上下跳，从波形区看是左右跳 😝': 'It is just WASD: jump up and down in the subtitle list, and left and right in the waveform area 😝',
    '波形区显示': 'Waveform display', '显示调整': 'Display adjustments',
    '启用/禁用字幕': 'Enable/disable subtitle', '合并前/后字幕': 'Merge previous/next subtitles', '分配颜色': 'Assign color',
    '将选中的副字幕的时长对齐到绑定主字幕': 'Align the selected secondary subtitle durations to their bound main subtitles',
    '编辑选中字幕（根据最后点击区域）': 'Edit the selected subtitle (based on the last clicked area)',
    '编辑选中字幕（激活编辑区）': 'Edit the selected subtitle (activate the editor)', '按光标所在文字位置拆分字幕': 'Split the subtitle at the text cursor position', '拆分字幕（取决于鼠标位置）': 'Split the subtitle based on the mouse position', '按当前时间基准拆分字幕': 'Split at the current timing reference', '通用快捷键见「快捷操作」；此处只列出波形区特有的操作': 'See “Shortcuts” for the general key bindings; this section lists waveform-specific actions only', '切回选择工具': 'Return to the Select tool',
    '选择前后字幕': 'Select previous/next subtitles', '连续多选字幕': 'Select a continuous range',
    '多选': 'Multi-select', '连选': 'Range select',
    '鼠标': 'Mouse', '编辑状态': 'Editing', '功能快捷键': 'Action shortcuts',
    '工具': 'Tools', '滚轮': 'Wheel', '字幕导航': 'Subtitle navigation',
    '切换字幕禁用': 'Toggle subtitle disabled', '删除所选字幕': 'Delete selected subtitles',
    '合并所选字幕': 'Merge selected subtitles', '合并副字幕块': 'Merge secondary subtitle blocks',
    '按所在区域拆分字幕': 'Split a subtitle based on the pointer area',
    '单选副字幕后绑定到主字幕（唯一重叠时自动匹配）': 'With one secondary subtitle selected, bind it to a main subtitle (auto-match the earliest unbound overlap)',
    '单选副字幕后绑定到主字幕（自动匹配时间最早的未绑定主字幕）': 'With one secondary subtitle selected, bind it to a main subtitle (auto-match the earliest unbound overlap)',
    '语言类型提示': 'Language type hint',
    '解绑当前副字幕': 'Unbind the current secondary subtitle',
    '对齐副字幕到主字幕时间轴': 'Align the secondary subtitle to the main subtitle timeline',
    '单选副字幕后打开副字幕拆分': 'With one secondary subtitle selected, open secondary subtitle splitting',
    '波形标记：': 'Waveform labels:',
    '语言类型：单词型适合英语等空格语言，字符型适合中文/日文等': 'Language type: Word-based suits English and other space-separated languages; Character-based suits Chinese/Japanese and similar languages',
    '普通点击以最后点击的轨道为准；未绑定副字幕不会保留旧主字幕选区。开启「同时选中主副字幕」时，仅补选当前字幕实际绑定的另一条；编辑区仍以最后点击的字幕为准': 'Normal clicks follow the last clicked track; an unbound secondary subtitle does not keep an old main selection. When “Select main and secondary subtitles together” is enabled, only the subtitle actually bound to the clicked cue is added; the editor still follows the last clicked subtitle',
    '播放与导航': 'Playback and navigation', '微调字幕': 'Subtitle fine-tuning', '空隙操作': 'Gap operations', '空格': 'Space',
    '选择工具': 'Select tool', '分割工具': 'Razor tool',
    '播放/暂停': 'Play/pause',
    '无选中时前后跳转': 'Seek back/forward with no selection',
    '无选中时前后跳转（时长：': 'Seek back/forward with no selection (duration:',
    '在波形区或播放器跳转到媒体开头/结尾': 'Seek to the start/end of the media from the waveform or player',
    '预览开关、鼠标位置预览、JKL 按键模式和跳转时长可在': 'Adjust preview toggles, the pointer-position preview, JKL playback mode, and seek duration in',
    '的「播放预览」中调整。': ' under "Playback & preview".',
    '配置颜色对应的说话人名称；留空可隐藏该颜色的名称。仅影响预览，不改变字幕文本。': 'Configure the speaker name for each color; leave a name blank to hide that color’s name. Affects the preview only, never subtitle text.',
    '选中字幕时': 'With subtitles selected:', '选中字幕时：': 'With subtitles selected:',
    '按键微调字幕': 'Fine-tuning subtitles with keys', '选中字幕': 'With a subtitle selected',
    '微调移动字幕': 'Fine-tune subtitle movement', '将字幕起点/终点贴到前一条结尾/后一条开头': 'Snap the subtitle start/end to the previous end/next start',
    '将字幕起点/终点定位到鼠标位置': 'place the subtitle start/end at the pointer',
    '已定位字幕起点': 'Subtitle start positioned', '已定位字幕终点': 'Subtitle end positioned',
    '已定位副字幕起点': 'Secondary subtitle start positioned', '已定位副字幕终点': 'Secondary subtitle end positioned',
    '已定位叠加字幕起点': 'Overlay subtitle start positioned', '已定位叠加字幕终点': 'Overlay subtitle end positioned',
    '无选中时作用于鼠标所在字幕；主字幕会联动绑定副字幕，副字幕只调整自身；多选不生效': 'With no selection, operate on the subtitle under the pointer; main subtitles move their bound secondary subtitle, while secondary subtitles move alone; no effect on multi-selection',
    '微调字幕左边界（起点）': 'Fine-tune the subtitle left edge (start)',
    '微调字幕右边界（终点）': 'Fine-tune the subtitle right edge (end)',
    '按住字幕时': 'While holding a subtitle:', '按住字幕时：': 'While holding a subtitle:',
    '按住字幕': 'While holding a subtitle',
    '绑定到主副字幕（自动匹配）': 'Bind to a main/secondary subtitle pair (auto-match)',
    '移动鼠标点击，或用键盘选择拆分断点。': 'Click with the mouse, or use the keyboard to pick split points.',
    '拆分弹窗按键提示': 'Split modal keyboard hints',
    '方向键': 'arrow keys', '移动 ✂️': 'move ✂️', '锁定 / 解锁断点': 'lock / unlock breakpoint',
    '切换主/副字幕': 'switch main/secondary subtitle',
    '字幕编辑快捷键': 'Subtitle editing shortcuts',
    '微调移动字幕（按住': 'Fine-tune subtitle movement (hold',
    '向前/后微调移动字幕': 'Fine-tune subtitle movement backward/forward',
    '临时反转相邻字幕联动': 'temporarily reverse adjacent-cue linking',
    '临时反转相邻字幕联动）': 'to temporarily reverse adjacent-cue linking)',
    '将字幕起点贴到前一条结尾': 'Snap the subtitle start to the previous end',
    '将字幕终点贴到后一条开头': 'Snap the subtitle end to the next start',
    '注：微调幅度可在': 'Note: Adjust the fine-tuning amount in',
    '「编辑操作」中调节，默认 50ms': 'under “Editing actions” in Global settings; the default is 50 ms',
    '其他': 'Other',
    '字幕编辑使用的时间单位；切换为帧后，拖动、方向键和 A/D 微调都按帧执行': 'Time unit used for subtitle editing; after switching to frames, dragging, arrow keys, and A/D fine-tuning operate frame by frame',
    '帧时间基准的帧率；帧模式会按此 FPS 保存并显示帧时间码': 'Frame rate for the frame timebase; frame mode saves and displays frame timecodes at this FPS',
    '微调幅度': 'Nudge amount',
    '选中字幕时，方向键和按住字幕块/边界时的每次调整幅度': 'Adjustment amount for arrow keys when a subtitle is selected and A/D while holding a cue/block boundary',
    '具体用法详见帮助的「微调字幕」区': 'See the “Subtitle fine-tuning” tab in Help for details',
    '上一条字幕': 'Previous subtitle', '下一条字幕': 'Next subtitle',
    '向前多选': 'Extend selection backward', '向后多选': 'Extend selection forward',
    '跳转并播放选中字幕': 'Seek to and play selected subtitle',
    '试听选中的字幕，到字幕终点自动暂停': 'Audition the selected subtitle; playback pauses at its end',
    '试听': 'Audition',
    '调整字词时间码': 'Adjust word timings',
    '请先导入媒体，然后才能试听': 'Import media before auditioning',
    '双音符': 'Double music notes', '中括号': 'Square brackets',
    '跳到当前字幕开头/结尾并保持暂停': 'Seek to the current subtitle start/end and stay paused',
    '倍速 ×0.5/重置/×2': 'Speed ×0.5/reset/×2',
    '双击波形': 'Double-click waveform', '右键波形背景': 'Right-click waveform background',
    '在鼠标位置创建字幕（仅波形）': 'Create a subtitle at the pointer (waveform only)',
    'Ctrl+拖拽空白处': 'Ctrl+drag blank area', '拖动创建指定时长字幕': 'Drag to create a subtitle with a specified duration',
    'Ctrl+拖拽已有字幕': 'Ctrl+drag an existing subtitle', '启用「叠加字幕」后在叠加轨创建': 'Create on the overlay track when “Overlay subtitles” is enabled',
    '创建字幕': 'Create subtitle', '新增字幕': 'Create subtitle',
    '创建叠加字幕': 'Create overlay subtitle', '新增叠加字幕': 'Create overlay subtitle',
    '此处切换格式会改变字幕正文或特效，已保留原文': 'Changing formatting here would alter the subtitle text or effects. The original was kept.',
    '该空白区域不足 100ms，无法新增字幕': 'The blank range is shorter than 100 ms; cannot create a subtitle',
    '该空白区域不足 100ms，无法新增叠加字幕': 'The blank range is shorter than 100 ms; cannot create an overlay subtitle',
    '这里没有足够的空白区域': 'There is not enough blank space here',
    '该位置已有字幕，无法新增字幕': 'A subtitle already exists at this position; cannot create another one',
    '该位置已有字幕，无法新增字幕。如果你需要重叠字幕，请先开启「重叠」功能。': 'A subtitle already exists at this position; cannot create another one. Enable Overlap first if you need overlapping subtitles.',
    '拖动范围包含已有字幕，无法新增字幕': 'The dragged range contains an existing subtitle; cannot create a new one',
    '拖动范围包含已有字幕，无法新增字幕。如果你需要重叠字幕，请先开启「重叠」功能。': 'The dragged range contains an existing subtitle; cannot create a new one. Enable Overlap first if you need overlapping subtitles.',
    '拖动范围包含已有叠加字幕，无法新增叠加字幕': 'The dragged range contains an existing overlay subtitle; cannot create a new one',
    '当前位置已有叠加字幕': 'An overlay subtitle already exists at this position',
    '当前没有可用的叠加字幕轨': 'No overlay subtitle track is available',
    '转为主字幕': 'Convert to main subtitle', '转为叠加字幕': 'Convert to overlay subtitle',
    '已转为主字幕': 'Converted to main subtitle',
    '已转为叠加字幕': 'Converted to overlay subtitle',
    '已转为叠加字幕并解除副字幕绑定': 'Converted to overlay subtitle and unbound secondary subtitles',
    '将转为叠加字幕': 'Will move to overlay',
    '将转为主字幕': 'Will move to main track',
    '将裁短': 'Will shorten',
    '将裁短并解绑': 'Will shorten and unbind',
    '将移除': 'Will remove',
    '将移除并解绑': 'Will remove and unbind',
    '将解绑': 'Will unbind',
    '叠加字幕转为主字幕': 'Convert overlay subtitle to main',
    '已取消新增字幕': 'Subtitle creation canceled',

    '增加静音区段': 'Add silent region',
    '恢复声音': 'Restore audio',
    '已人工恢复所选范围': 'Restored audio in the selected range',
    '已人工移除所选范围': 'Removed audio in the selected range',
    '所选范围已经处于移除状态': 'The selected range is already removed',
    '添加空隙': 'Add gap',
    '铺满空隙': 'Fill entire media with a gap',
    '填满空隙': 'Fill entire media with a gap',
    '媒体时长尚不可用；请先导入媒体再铺满空隙': 'Media duration is unavailable; import media before filling the entire timeline',
    '填充区间空隙': 'Fill range into one gap',
    '当前没有已激活的空隙，无法填充区间空隙': 'No active gaps available; nothing to fill',
    '媒体时长尚不可用；请先导入媒体再填充区间空隙': 'Media duration is unavailable; import media before filling the gap range',
    '空隙区段操作方式设为「中键拖动」时：': 'When gap region operation is “Middle-button drag”:',
    '增加恢复区段': 'Add restored region', '切换移除/保留': 'Toggle removed/kept',
    '恢复区段': 'Restore region', '移除区段': 'Remove region', '清理该区段': 'Clear this region',
    '调整时间缩放/每行长度': 'Adjust zoom/seconds per row',
    '调整波形振幅': 'Adjust waveform amplitude',
    '调整每行高度': 'Adjust row height', '拖动边界': 'Drag boundary',
    '禁用项': 'Disabled subtitles', '变淡': 'Dim', '当前字幕编辑区': 'Current subtitle editor',
    '⋮⋮ 视频': '⋮⋮ Video', '⋮⋮ 当前字幕': '⋮⋮ Current subtitle',
    '⋮⋮ 波形': '⋮⋮ Waveform', '⋮⋮ 字幕列表': '⋮⋮ Subtitle list',
    '加载工程后显示字幕列表': 'Subtitle list appears after loading a project',
    '加载媒体后显示视频': 'Video appears after loading media',
  '导入媒体后显示波形（大媒体需要先用 MAW 生成波形后拖入）': 'Import media to show the waveform (for large media, generate the waveform with MAW first and drag it in)',
    '‹ 前一条': '‹ Previous', '后一条 ›': 'Next ›', '＋ 表情包': '＋ Sticker',
    '在光标处拆分': 'Split at cursor', '在光标处拆分（': 'Split at cursor (', '范围：全部字幕': 'Scope: all subtitles',
    '查找': 'Find', '查找字幕文本': 'Find subtitle text', '字幕文本查找与替换': 'Find and replace subtitle text',
    '替换为': 'Replace with', '批量替换': 'Batch replace', '单个替换': 'Replace current',
    '全量替换': 'Replace all matches', '上一条': 'Previous match', '下一条': 'Next match',
    'Enter 跳下一条；Shift+Enter 上一条；定位后焦点进入命中文本框，按 F3 / Shift+F3 继续跳，直接编辑即可修改': 'Enter jumps to the next match; Shift+Enter to the previous one. After jumping, focus moves into the matching text box — press F3 / Shift+F3 to keep jumping, or just type to edit.',
    '显示替换': 'Show replace', '隐藏替换': 'Hide replace', '正则表达式无效': 'Invalid regular expression',
    '纯文本编辑…': 'Plain text edit…', '纯文本编辑': 'Plain text edit', '编辑轨道': 'Edit track',
    '编辑视图': 'Edit view', '逐条编辑': 'Edit row by row', '整体编辑': 'Whole text', '单文本框': 'Single text area',
    '显示已禁用字幕': 'Show disabled subtitles',
    '显示全部': 'Show all',
    '字幕文本': 'Subtitle text', '修改影响': 'Change impact', '修改内容': 'Changed text',
    '应用修改': 'Apply changes', '查看修改内容': 'View changes', '还没有修改内容。': 'No changes yet.',
    '每一行对应一条当前字幕；新增、删除或移动换行会尝试调整字幕行结构。': 'Each line maps to a current subtitle; adding, removing, or moving line breaks will try to adjust the subtitle structure.',
    '每一行对应一条当前字幕；新增、删除或移动换行会尝试调整字幕行结构。⌚️有效覆盖率 · ♻️原始时间码复用率': 'Each line maps to a current subtitle; adding, removing, or moving line breaks will try to adjust the subtitle structure. ⌚️ effective coverage · ♻️ original timing reuse',
    '集中编辑字幕文本，并预览拆分、合并和字词时间码映射结果': 'Edit subtitle text in one place and preview split, merge, and word-timing mappings.',
    '集中修改字幕文字；新增、删除或移动换行时会尝试拆分、合并并重新分配字词时间码；确认前会分析映射结果。': 'Edit subtitle text in one place; adding, removing, or moving line breaks will try to split, merge, and redistribute word timings before applying.',
    '未修改（原样保留）': 'Unchanged (retained as-is)', '修改后完整映射': 'Fully mapped after edit',
    '完整保留': 'Fully retained', '部分保留': 'Partially retained', '时间码丢失': 'Timecodes dropped',
    '完整映射': 'Fully mapped', '部分映射': 'Partially mapped', '原本没有字词时间码': 'No original word timings',
    '边界移动（时间码已转移）': 'Boundary move (word timings transferred)',
    '边界移动（转移时间码）': 'Boundary move (word timings transferred)',
    '结构调整（时间码已重新分配）': 'Structure change (word timings redistributed)',
    '原本没有字词码': 'No word timings originally', '字符变化': 'Character changes', '字幕行': 'Subtitle rows',
    '修改前：': 'Before: ', '修改后：': 'After: ', '前：': 'Before: ', '后：': 'After: ',
    '时间范围：': 'Time range: ', '估算': 'Est.',
    '修改后移除字幕前后空格': 'Trim leading and trailing spaces when applying',
    '修改后会保持当前字幕段的开始、结束时间不变。': 'The subtitle segment start and end times stay unchanged after editing.',
    '部分字幕无法可靠映射原字词时间码；应用后只保留字幕段整体时间范围。': 'Some subtitles cannot reliably map their original word timings; applying the edit keeps only the overall subtitle segment range.',
    '修改范围内的字词会合并为较粗的时间码，未受影响的字词仍会保留。': 'Words in the changed range are merged into coarser timings; unaffected words are retained.',
    '切换显示范围会丢弃当前未应用的文本修改，是否继续？': 'Changing the visible range will discard unapplied text edits. Continue?',
    '当前修改可以完整复用原字词时间码；字幕段整体时间范围不会改变。': 'The current edits can fully reuse the original word timings; the overall subtitle segment ranges stay unchanged.',
    '当前没有显示中的字幕；打开“显示已禁用字幕”后才能编辑。': 'No visible subtitles; enable “Show disabled subtitles” to edit them.',
    '当前字幕没有可用于拆分的文字。': 'The current subtitles have no text that can be used for splitting.',
    '等待可靠时间码映射': 'Waiting for a reliable timing mapping',
    '当前没有可编辑的字幕': 'There are no subtitles to edit',
    '当前没有文本修改，未作改动': 'There are no text changes to apply',
    '字幕在编辑窗口打开后发生了变化，草稿仍保留；请先复制需要保留的草稿，再关闭窗口并重新打开': 'The subtitles changed while the editor was open. The draft was kept; copy any work you need before closing and reopening the editor.',
    '无法应用文本修改：字幕行结构发生了变化': 'Cannot apply text changes: the subtitle rows changed',
    '无法应用文本修改，请检查编辑报告；草稿已保留': 'Cannot apply text changes; check the edit report. The draft was kept.',
    '无法应用文本修改，草稿已保留，工程未保存': 'Cannot apply text changes; the draft was kept and the project was not saved.',
    '工程正在处理，草稿已保留，未应用或保存，请稍后重试': 'The project is busy; the draft was not applied or saved and has been kept. Please try again.',
    '文本修改已应用，但界面刷新失败；请保存后重新打开工程': 'Text edits were applied, but the view could not be refreshed. Save and reopen the project.',
    '工程未保存': 'The project was not saved',
    '无法确认工程是否保存，请检查下载结果': 'Project saving could not be confirmed. Check the download result.',
    '编辑已应用，但工程未保存': 'Edits were applied, but the project was not saved',
    '编辑已应用，但无法确认工程是否保存，请检查下载结果': 'Edits were applied, but project saving could not be confirmed. Check the download result.',
    '切换轨道会丢弃当前未应用的文本修改，是否继续？': 'Switching tracks will discard unapplied text changes. Continue?',
    '当前筛选没有修改内容。': 'No changes match the current filter.',
    '检测到相邻字幕之间的开头/结尾移动；对应字词时间码会一起转移，并更新字幕段范围。': 'A start/end move between adjacent subtitles was detected; the matching word timings will move too and the subtitle ranges will be updated.',
    '检测到字幕行结构变化；应用后会按字词时间码拆分、合并或删除字幕行，并解除受影响的多字幕绑定。': 'A subtitle-row structure change was detected; applying it will split, merge, or delete rows using word timings and unlink affected multiple-subtitle bindings.',
    '新增或删除字幕行后，文字总长度发生了变化，暂时无法可靠分配时间码。': 'The total text length changed after adding or deleting subtitle rows, so timings cannot be assigned reliably yet.',
    '删除字幕时只能删除完整字幕行，不能只删除其中一部分文字。': 'Deleting subtitles can remove only complete rows, not part of a row.',
    '拆句涉及的原字幕缺少可用字词时间码，无法安全拆分。': 'The source subtitle lacks usable word timings, so it cannot be split safely.',
    '拆句边界没有可用的字词时间码。': 'The split boundary has no usable word timing.',
    '拆句后的字词时间码无法保持顺序。': 'The word timings cannot remain ordered after the split.',
    '拆分或合并后的字幕行不能为空。': 'A subtitle row created by splitting or merging cannot be empty.',
    '无法找到新字幕对应的原始时间范围。': 'The original timing range for the new subtitle could not be found.',
    '拆句后产生了无效的字幕时间范围。': 'The split produced an invalid subtitle time range.',
    '当前字幕包含换行，暂不能切换到整体编辑视图': 'The current subtitles contain line breaks, so the whole-text view is unavailable.',
    '当前有未应用的文本修改，确定关闭编辑窗口吗？': 'You have unapplied text changes. Close the editing window?',
    '区分大小写': 'Case sensitive',
    '正则表达式': 'Regular expression',
    '处理预设': 'Processing preset', '保存预设': 'Save preset', '另存预设': 'Save as new preset',
    '删除预设': 'Delete preset', '导出库': 'Export library', '导入库': 'Import library',
    '替换规则（按顺序执行，之后执行下方操作）': 'Replacement rules (run in order before the operations below)',
    '添加规则': 'Add rule', '正则': 'Regex', '上移': 'Move up', '下移': 'Move down',
    '与样式库联动': 'Linked to style library', '存回样式库': 'Save to style library',
    '尚未设置工程样式': 'No project style assigned', '工程样式已分离': 'Project style is independent',
    '叠加字幕样式': 'Overlay subtitle style', '叠加字幕 ASS 样式': 'Overlay subtitle ASS style',
    '选择主字幕轨的工程样式': 'Select the main track project style',
    '选择副字幕轨的工程样式': 'Select the secondary track project style', '编辑工程样式': 'Edit project style',
    '单句 ASS 样式': 'Cue ASS style', '继承默认样式': 'Inherit default style', '继承轨道样式': 'Inherit track style',
    '（固定）': ' (pinned)', '（跟随）': ' (linked)', '（跟随，使用工程副本）': ' (linked, using project copy)',
    '固定此句当前样式': 'Pin current style for this cue', '跟随句数': 'Linked cues',
    '用样式库更新': 'Update from style library',
    '正在加载预设库…': 'Loading preset library…', '正在保存用户级预设库…': 'Saving the user-level preset library…',
    '正在生成预览…': 'Preparing preview…',
    '预设名称': 'Preset name', '删除这个预设？': 'Delete this preset?',
    '导入会替换当前预设库，是否继续？': 'Importing will replace the current preset library. Continue?',
    '该预设包含 ASS 特殊文本样式，请先开启 ASS 模式': 'This preset contains ASS text styles. Enable ASS mode first.',
    '规则运行超时，请简化正则表达式': 'The rules timed out. Simplify the regular expression.',
    '无法运行替换规则': 'Could not run replacement rules', '预览已更新': 'Preview updated',
    '预设库格式无效': 'Invalid preset library', '预设格式无效': 'Invalid preset',
    '预设操作格式无效': 'Invalid preset operations', '替换规则格式无效': 'Invalid replacement rule',
    '预设库已被其他页面修改，请重新打开': 'The preset library was changed by another page. Reopen text processing and try again.',
    '文件过大': 'File is too large',
    '请选择至少一项文本处理操作': 'Select at least one text-processing operation',
    '字幕已变化，请重新查看预览': 'Subtitles changed. Review the preview again.',
    '无法应用文本处理：字幕行结构发生了变化': 'Cannot apply text processing because the subtitle structure changed.',
    '输入查找内容查看预览': 'Enter text to preview replacements',
    '仅看有变化的字幕': 'Show changed subtitles only',
    '查看全部字幕': 'Show all subtitles',
    '步骤数量已达上限': 'Step limit reached',
    '处理步骤': 'Processing steps', '处理后字幕预览': 'Processed subtitle preview',
    '中西文间距': 'Chinese and Western spacing', '英文左右加空格': 'Space around English', '数字左右加空格': 'Space around numbers',
    '合并多余空格': 'Collapse repeated spaces', '统一全角／半角标点': 'Normalize punctuation width',
    '转换方向': 'Direction', '转为全角': 'Convert to full-width', '转为半角': 'Convert to half-width',
    '转换逗号、句号、问号、感叹号、分号、冒号和括号；保留网址、小数与时间。': 'Convert commas, periods, question marks, exclamation marks, semicolons, colons and parentheses; preserve URLs, decimals and times.',
    '左侧步骤不完整': 'Incomplete step on the left', '左侧步骤无法执行': 'Could not run the step on the left',
    '替换文本': 'Replace text', '文字转数字': 'Convert Chinese numerals',
    '去除格式符号': 'Remove formatting markers',
    '查找文本': 'Find text', '替换为（留空即删除）': 'Leave blank to delete',
    '选项': 'Options', '已停用': 'Disabled',
    'MASS 特殊样式': 'MASS text styles',
    'MASS 整句动画': 'MASS sentence animations',
    '如需使用特殊文本样式（MASS），请先启用 ASS 字幕样式。': 'Enable ASS subtitle styles to use MASS text styles.',
    '存为新预设': 'Save as new preset', '更新预设': 'Update preset',
    '设为默认': 'Set as default', '取消默认': 'Clear default',
    '导入导出': 'Import/export', '导入处理预设': 'Import processing presets',
    '导出当前预设': 'Export current preset', '导出整个预设库': 'Export whole preset library',
    '导入单条处理预设': 'Import a single processing preset', '加入预设库': 'Add to preset library',
    '确认替换预设库': 'Replace preset library',
    '确认后会替换现有预设库和默认预设设置。': 'Confirming will replace the current preset library and its default preset setting.',
    '确认后会作为新预设加入当前预设库，不会改动现有预设和默认设置。': 'Confirming will add it to the current preset library as a new preset; existing presets and the default setting stay unchanged.',
    '正在核验预设文件…': 'Validating preset file…', '文件不是有效的 JSON': 'File is not valid JSON',
    '无处理步骤': 'No processing steps', '全部字幕': 'All subtitles', '（空字幕）': '(Empty subtitle)',
    '正在保存预设库…': 'Saving preset library…',
    '此文件不含预设。确认后会清空现有预设库。': 'This file contains no presets. Confirming will clear the current library.',
    '当前工程预设配置': 'Current project preset settings', '更改': 'Change',
    '工程内继承默认预设': 'Inherit my default preset',
    '工程内默认留空': 'Start with no steps',
    '保存为当前工程默认处理': 'Save current steps for this project',
    '已保存当前工程默认处理': 'Using steps saved in this project',
    '每次打开时都继承用户预设的处理步骤（若无则留空）。': 'Load the steps from your default preset on open, or start empty if none is set.',
    '这个工程每次都从空步骤开始，即使已经设了用户默认。': 'Open this project with no steps even if you have set a user default.',
    '把当前步骤存入工程。之后即使修改用户预设，工程内不受影响。': 'Save a copy of these steps in the project. Changes to user presets will leave the copy intact.',
    '仅处理选中字幕': 'Process selected subtitles only',
    '在左侧添加处理步骤，即可查看字幕改动。': 'Add processing steps on the left to preview subtitle changes.',
    '在上方选择处理步骤后点击「添加步骤」来增加处理。': 'Pick a processing step above, then click “Add step” to add one.',
    '添加步骤': 'Add step',
    '删除步骤': 'Remove step',
    '文本处理预设': 'Text processing presets',
    '更新步骤': 'Update steps',
    '设为用户默认': 'Set as user default',
    '取消用户默认': 'Clear user default',
    '保存为用户默认': 'Save as user default',
    '记为此工程默认': 'Save as project default',
    '此工程不预填': 'Leave this project blank',
    '恢复继承': 'Use inherited default',
    '此工程继承用户默认': 'This project inherits the user default',
    '此工程使用自己的文本处理默认': 'This project uses its own text processing default',
    '此工程使用自己的拼合默认': 'This project uses its own join default',
    '自定义步骤': 'Custom steps',
    '未知步骤': 'Unknown step',
    '拼合默认仅存于当前浏览器': 'Join defaults are stored in this browser only',
    '正在读取用户配置…': 'Loading user settings…',
    '用户配置已保存': 'User settings saved',
    '无法读取用户配置': 'Could not load user settings',
    '无法保存用户配置': 'Could not save user settings',
    '另一窗口已更新配置，草稿已保留。请核对预设后重试。': 'Another window updated the settings. Your draft is intact. Review the presets and retry.',
    '请输入查找内容': 'Enter search text',
    '此步骤需要开启 ASS 字幕模式': 'This step requires ASS subtitle mode',
    '请选择包裹字符或填写自定义字符': 'Select a wrapper or enter custom characters',
    '正则执行超时': 'Regular expression timed out',
    '替换结果过长': 'Replacement result is too long',
    '无法启动正则预览': 'Could not start regular expression preview',
    '文本处理…': 'Text processing…', '文本处理': 'Text processing', '仅处理选中的字幕': 'Process selected subtitles only', '需要先选中至少1条字幕才可启用': 'Select at least one subtitle first to enable this option',
    'Trim': 'Trim', '修剪前后空白': 'Trim surrounding whitespace', '去除字幕前方和后方的空格': 'Remove spaces before and after the subtitle text', '去除前后空白': 'Remove surrounding whitespace', '首字母大写': 'Capitalize first letter', '只作用于第一个字母': 'Only affects the first letter',
    '添加前缀': 'Add prefix', '插入到字幕开头': 'Insert at the beginning', '附加内容': 'Add suffix', '插入到字幕结尾': 'Insert at the end',
    '去除 md 格式符号': 'Remove Markdown formatting', '移除常见 Markdown 标记；含特殊文本样式（MASS）符号时会一并移除，建议先清理再加样式': 'Remove common Markdown markers; special text style (MASS) markers are also removed — clean first, then add styles',
    '文本处理操作': 'Text-processing operations', '选择操作后查看预览': 'Select an operation to preview', '至少选择一项文本处理操作': 'Select at least one text-processing operation', '当前文本处理对于选中的字幕没有任何影响，未作改动': 'The current text processing has no effect on the selected subtitles; no changes were made',
    '应用处理': 'Apply processing', '处理前：': 'Before: ', '处理后：': 'After: ',
    '选择要执行的文本操作；字幕行不会被删除，处理为空时会保留空字幕行。字词时间码会按文本编辑规则尽量保留。': 'Choose text operations; subtitle rows are not deleted, and empty results remain as empty rows. Word timings are retained when possible using the text-editing rules.',
    '取消': 'Cancel', '替换全部': 'Replace all', '分配表情包': 'Assign sticker',
    '清除当前': 'Clear current', '替换': 'Replace', '删除': 'Delete', '关闭': 'Close',
    '设置表情包根目录': 'Set sticker root folder',
    '将改动自动保存回当前工程文件': 'Automatically save changes back to the current project file',
    '所有表情包路径都基于此根目录。修改后页面所有缩略图会立刻按新路径加载。': 'All sticker paths are relative to this root. Thumbnails update immediately after it changes.',
    '当前根目录（绝对路径）': 'Current root folder (absolute path)',
    '输入绝对路径': 'Enter an absolute path', '读取': 'Read',
     '引用原文件': 'Reference original files',
    '复制到工程文件旁': 'Copy next to the project file',
    '选择关联媒体': 'Choose related media',
    '浏览器无法自动读取工程所在目录的关联媒体。': 'The browser cannot automatically read media from the project folder.',
    '现在选择一次，或稍后点击“导入媒体”。': 'Choose it once now, or click "Import media" later.',
    '选择媒体': 'Choose media', '稍后加载': 'Load later',
    '📥 松开以加载文件（视频 / 音频 / JSON）': '📥 Drop to load files (video / audio / JSON)',
    '本机工程': 'Local projects', '时长': 'Duration', '总长度': 'Total length',
    '字/秒': 'chars/s', '导出': 'Export',
    '跳转并播放': 'Seek and play', '按音频位置拆分': 'Split at audio position',
    '按音频位置拆分主字幕': 'Split main subtitle at audio position',
    '按音频位置拆分副字幕': 'Split secondary subtitle at audio position',
    '按文字位置拆分': 'Split at text position', '跳转到字幕并播放': 'Seek to subtitle and play',
    '渐进拆分': 'Progressive split', '复制拆分': 'Duplicate split',
    '分配表情包…': 'Assign sticker…', '删除表情包': 'Remove sticker',
    '标记颜色': 'Mark color', '清除颜色': 'Clear color',
    '移出颜色组': 'Remove from color group', '已移出颜色组': 'Removed from color group',
    '切换主字幕语言': 'Change main subtitle language',
    '启用此条': 'Enable this subtitle', '禁用此条': 'Disable this subtitle',
    '删除字幕': 'Delete subtitle', '延长表情包': 'Extend sticker duration',
    '替换选中字幕…': 'Replace selected subtitles…',
    '启用选中': 'Enable selection', '禁用选中': 'Disable selection',
    '清除所有选中': 'Clear selection', '取消选中': 'Deselect', '取消选择': 'Deselect', '请选择至少两个同轨道字幕块！': 'Select at least two subtitle blocks on the same track!',
    '红': 'Red', '黄': 'Yellow',
    '蓝': 'Blue', '绿': 'Green', '紫': 'Purple',
    '红色': 'Red', '黄色': 'Yellow', '蓝色': 'Blue', '绿色': 'Green', '紫色': 'Purple',
    // 文案重命名（Launcher + Editor 菜单与设置，2026-10）引入的新增 key
    '单行': 'Single row', '表情包素材': 'Sticker media',
    // 编辑器 AI 辅助（M1-M3）：设置页、提示词对话框、右键菜单与任务浮条静态文案
    'AI 功能': 'AI features', 'AI 辅助': 'AI assistance',
    '启用 AI 功能': 'Enable AI features',
    '供应商与模型': 'Provider & model', '供应商': 'Provider', '模型': 'Model',
    '思考强度': 'Reasoning effort',
    '未确认可用档位。建议选自动，手动指定可能被拒绝。': 'Levels unknown. Use Auto to avoid unsupported values.',
    '开启思考': 'On', '关闭 (none)': 'Off (none)', '极低 (minimal)': 'Minimal',
    '超高 (xhigh)': 'Extra high (xhigh)', '最高 (max)': 'Maximum (max)',
    '关闭思考': 'Off', '低': 'Low', '中': 'Medium', '高': 'High',
    '保存设置': 'Save settings', '测试连接': 'Test connection', '拉取模型': 'Fetch models',
    'AI 提示词设置': 'AI prompt settings',
    '供应商、模型与密钥与 Launcher 工具箱共享同一份配置，改一处两边同步；密钥保存在本机 .env，不会上传。': 'The provider, model and key are shared with the Launcher toolbox; changes apply to both. The key is stored in the local .env file and never uploaded.',
    '自定义提示词保存在本机浏览器。运行使用该提示词的 AI 文本任务时，它会随请求发送给所配置的 AI 供应商。留空时使用内置预设。': 'Custom prompts are saved in this browser. When an AI text task uses a custom prompt, the prompt is sent to your configured AI provider with the request. Leave blank to use the built-in preset.',
    '加粗关键词': 'Bold keywords', '翻译为副字幕': 'Translate to secondary subtitles', 'Emoji 点缀': 'Emoji decoration',
    '留空使用内置加粗预设提示词': 'Leave blank to use the built-in bold prompt',
    '留空使用内置翻译预设提示词': 'Leave blank to use the built-in translate prompt',
    '留空使用内置 Emoji 预设提示词': 'Leave blank to use the built-in emoji prompt',
    'AI 任务': 'AI task', 'AI 任务…': 'AI task…',
    '智谱 Coding Plan': 'Zhipu Coding Plan', '阿里云 Qwen': 'Alibaba Cloud Qwen',
    // 右键菜单「AI 处理」子菜单
    'AI 处理': 'AI actions',
    '加粗关键词…': 'Bold keywords…', '翻译为副字幕…': 'Translate to secondary subtitles…', 'Emoji 点缀…': 'Emoji decoration…',
    '按自定义提示词翻译…': 'Translate with custom prompt…',
    '译为中文副字幕（建议）': 'Translate to Chinese (suggested)', '译为英文副字幕（建议）': 'Translate to English (suggested)',
    '译为中文副字幕': 'Translate to Chinese', '译为英文副字幕': 'Translate to English',
    'AI 拆分建议…': 'AI split suggestion…', 'AI 拆分建议': 'AI split suggestion', 'AI 智能合并…': 'AI smart merge…', '时间码→字词…': 'Timecodes → word items…',
    'AI 提示词设置…': 'AI prompt settings…', '打开 AI 设置…': 'Open AI settings…',
    // 任务浮条 / 设置面板 / 回写提示的静态消息
    'AI 功能仅在本地服务器版编辑器可用（当前通过 file:// 打开）': 'AI features are only available in the local-server editor (opened via file://)',
    'AI 设置仅在本地服务器版编辑器可用（当前通过 file:// 打开）': 'AI settings are only available in the local-server editor (opened via file://)',
    '未配置密钥': 'No key configured', '该供应商可免密钥访问': 'This provider needs no API key',
    '已请求取消，等待提交确认…': 'Cancel requested; waiting for submission confirmation…',
    '正在提交…': 'Submitting…', '排队中…': 'Queued…', '启动中…': 'Starting…', '连接供应商…': 'Connecting to provider…',
    '等待供应商响应…': 'Waiting for provider…', '处理中…': 'Working…', '已取消': 'Cancelled',
    '重新连接': 'Reconnect',
    '测试 AI 连接': 'Test AI connection', '正在拉取模型列表…': 'Fetching model list…',
    'AI 任务已取消': 'AI task cancelled', 'AI 任务不存在或已过期': 'AI task not found or expired',
    'AI 任务失败': 'AI task failed', '取消 AI 任务失败': 'Failed to cancel the AI task',
    '正在编辑字幕，AI 结果将在编辑结束后应用': 'Finish editing the subtitle to apply the AI result',
    '结果已生成，等待结束字幕编辑…': 'Result ready; waiting for subtitle editing to finish…',
    '正在应用结果…': 'Applying result…',
    '请先关闭当前拆分窗口，再重试 AI 拆分建议': 'Close the current split dialog before retrying the AI split suggestion',
    '已取消应用 AI 译文': 'AI translation was not applied',
    '已取消应用 AI 字词时间码': 'AI word timing was not applied',
    '副字幕轨已切换，已丢弃本次 AI 结果': 'The secondary subtitle track changed; the AI result was discarded',
    '修改译文将清除 {count} 条副字幕的字词时间码。是否继续？': 'Changing the translation will remove word timestamps from {count} secondary subtitles. Continue?',
    '将替换 {count} 条字幕已有的字词时间码。是否继续？': 'Replace existing word timestamps on {count} subtitles?',
    '已有 AI 任务进行中，请等它完成或取消后再试': 'An AI task is already running; wait for it to finish or cancel it first',
    'AI 加粗关键词': 'AI bold keywords', 'AI 翻译为副字幕': 'AI translate to secondary subtitles',
    'AI Emoji 点缀': 'AI emoji decoration', 'AI 文本任务': 'AI text task',
    'AI 智能合并': 'AI smart merge', 'AI 拆分字幕': 'AI split', '时间码→字词': 'Timecodes → word items',
    'AI 结构任务': 'AI structure task',
    'AI 提示词已保存到本机浏览器': 'AI prompts saved to this browser',
    '已恢复内置预设提示词': 'Built-in preset prompts restored',
    '已启用 AI 功能': 'AI features enabled', '已关闭 AI 功能': 'AI features disabled',
    '已保存；编辑器与 Launcher 工具箱共用这份配置。': 'Saved; the editor and the Launcher toolbox share this configuration.',
    '当前模型': 'the current model',
    '合并完成，文本已符合目标': 'Merge complete; the text already matches the target',
    '已应用 AI 合并润色': 'AI merge polish applied',
    '合并字幕的字词时间码文字未随文本更新，请按需检查': 'Word timing text on the merged cue was not updated with the text; review if needed',
    '请至少选择两条字幕进行合并': 'Select at least two subtitles to merge',
    '选中的字幕缺少可合并的文本': 'Selected subtitles have no text to merge',
    '选中字幕没有可处理的文本': 'Selected cues have no text to process',
    '当前编辑器没有绑定媒体，无法做时间码对齐': 'The editor has no bound media; timecode alignment is unavailable',
    '选中字幕缺少有效的文本与时间范围': 'Selected cues lack valid text and time ranges',
    '模型未返回结果': 'the model returned nothing', '字幕已被修改': 'the cue was edited',
    '工程或媒体已切换，已丢弃本次 AI 结果': 'The project or media has changed; the AI results were discarded',
    '无变更': 'No changes',
  };

  const EN_ATTR = {
    '切换到亮色主题': 'Switch to light theme',
    '切换到暗色主题': 'Switch to dark theme',
    '保存工程的更多选项': 'More save options',
    '波形显示模式': 'Waveform display mode',
    '打开更多文件': 'Open more files',
    '导出或导入工作区配置': 'Export or import workspace configuration',
    '媒体控制按钮和左右方向键每次跳转的时间幅度': 'Time amount to jump with the media controls and left/right arrow keys',
    '帧率 FPS': 'Frame rate FPS',
    '字幕编辑使用的时间单位；切换为帧后，拖动、方向键和 A/D 微调都按帧执行': 'Time unit used for subtitle editing; after switching to frames, dragging, arrow keys, and A/D fine-tuning operate frame by frame',
    '帧时间基准的帧率；帧模式会按此 FPS 保存并显示帧时间码': 'Frame rate for the frame timebase; frame mode saves and displays frame timecodes at this FPS',
    '帧模式下把波形鼠标指针吸附到最近的帧；毫秒模式下不生效': 'Snap the waveform pointer to the nearest frame in frame mode; inactive in millisecond mode',
    '帧时间码中秒与帧之间的分隔符；只使用一个非字母数字符号': 'Separator between seconds and frames in the frame timecode; use one non-alphanumeric symbol',
    '选中字幕时，方向键和按住字幕块/边界时的每次调整幅度': 'Adjustment amount for arrow keys when a subtitle is selected and A/D while holding a cue/block boundary',
    '只影响播放器画面内的字幕预览，不改变字幕文本或时间': 'Only affects subtitle preview in the player; subtitle text and timing are unchanged',
    '选择播放器画面内字幕预览使用的字体族': 'Choose the font family used by the subtitle preview in the player',
    '读取本机已安装的字体': 'Read fonts installed on this computer',
    '调整播放器画面内字幕预览的背景色': 'Adjust the subtitle preview background color in the player',
    '字幕背景色': 'Subtitle background color',
    '调整播放器画面内字幕预览背景的不透明度，设为 0 时隐藏背景': 'Adjust the subtitle preview background opacity in the player; 0 hides the background',
    '字幕背景不透明度': 'Subtitle background opacity',
    '波形形状来源：默认使用媒体旁 .ReaPeaks 的最细 wave 层（缺数据时自动回退原生缓存）；需要时可切回原生': 'Waveform shape source: use the finest wave layer beside the media from .ReaPeaks by default (falls back to the native waveform cache when missing); switch back to native when needed',
    '选择播放器画面内副字幕预览使用的字体族': 'Choose the font family used by the secondary subtitle preview in the player',
    '选择播放器画面内主字幕预览的颜色': 'Choose the color of the main subtitle preview in the player',
    '调整播放器画面内副字幕预览的背景色': 'Adjust the secondary subtitle preview background color in the player',
    '选择播放器画面内副字幕预览的颜色': 'Choose the color of the secondary subtitle preview in the player',
    '打开工程设置的时间与语言页': 'Open Time & language in project settings',
    '导入媒体 / 字幕 / 歌词': 'Import media / subtitles / lyrics',
    '打开导出设置并定位到说话人名称选项': 'Open Export settings and locate the speaker-name option',
    '开启字幕预览中的说话人名称后默认勾选；导出 SRT 时在字幕前附加对应名称及分隔符，可手动关闭': 'Checked by default when speaker names are enabled in the subtitle preview; add the matching name and separator before each subtitle in exported SRT, and turn it off manually when needed',
    '在播放器预览的字幕前显示颜色对应的说话人名称；只影响预览，不改变字幕文本': 'Show the speaker name for each color before the subtitle in the player preview; preview only, subtitle text is unchanged',
    '配置颜色对应的说话人名称；留空可隐藏该颜色的名称。分隔符默认「：」，支持空格和英文引号。仅影响预览，不改变字幕文本。': 'Configure the speaker name for each color; leave a name empty to hide it. The separator defaults to “：” and supports spaces or English quotation marks. Preview only, subtitle text is unchanged.',
    '设置说话人名称与字幕内容之间的分隔符；默认「：」，也可以使用空格或英文引号': 'Set the separator between the speaker name and subtitle text; the default is “：”, and spaces or English quotation marks are also supported',
    '设置黄色对应的说话人名称': 'Set the speaker name for yellow',
    '设置绿色对应的说话人名称': 'Set the speaker name for green',
    '设置红色对应的说话人名称': 'Set the speaker name for red',
    '设置紫色对应的说话人名称': 'Set the speaker name for purple',
    '设置蓝色对应的说话人名称': 'Set the speaker name for blue',
    '黄色对应的说话人名称': 'Speaker name for yellow',
    '绿色对应的说话人名称': 'Speaker name for green',
    '红色对应的说话人名称': 'Speaker name for red',
    '紫色对应的说话人名称': 'Speaker name for purple',
    '蓝色对应的说话人名称': 'Speaker name for blue',
    '字幕预览设置': 'Subtitle preview settings',
    '点击复制工程文件名': 'Click to copy the project file name',
    '点击复制工程完整路径': 'Click to copy the full project path',
    '有未保存的修改；点击复制工程完整路径': 'Unsaved changes; click to copy the full project path',
    '已复制工程文件名': 'Project file name copied',
    '已复制工程完整路径': 'Full project path copied',
    '已复制媒体文件名': 'Media file name copied',
    '已复制媒体完整路径': 'Full media path copied',
    '点击复制媒体文件名': 'Click to copy the media file name',
    '点击复制媒体完整路径': 'Click to copy the full media path',
    '复制失败，请检查剪贴板权限。': 'Could not copy. Check clipboard permission.',
    '记录恢复草稿；工程文件不会被覆盖': 'Record a recovery draft without overwriting the project file',
    '点击替换；右键删除': 'Click to replace; right-click to delete',
    '点击选择表情包；右键删除引用': 'Click to pick a sticker; right-click to remove the reference',
    '点击添加表情包': 'Click to add a sticker',
    '请用带工程文件路径的服务器命令启动，才能直接保存':
      'Start the server with a project file path to enable direct saving',
    '导入的字幕只能通过导出下载保存为工程文件':
      'Imported subtitles can only be saved as a project file through export',
    '字幕预览位置。可拖动调整；方向键移动，按住 Shift 加速，按住 {alt} 配合方向键调整大小，Enter 显示控制点，Esc 退出。':
      'Subtitle preview position. Drag to adjust; arrow keys move, hold Shift to speed up, hold {alt} with arrows to resize, Enter shows handles, Esc exits.',
    '表情包预览位置。可拖动调整；方向键移动，按住 Shift 加速，按住 {alt} 配合方向键调整大小，Enter 显示控制点，Esc 退出。':
      'Sticker preview position. Drag to adjust; arrow keys move, hold Shift to speed up, hold {alt} with arrows to resize, Enter shows handles, Esc exits.',
    '搜索命令 ({mod}+K)': 'Search commands ({mod}+K)',
    '撤销 ({mod}+Z)': 'Undo ({mod}+Z)',
    '重做 ({mod}+Shift+Z)': 'Redo ({mod}+Shift+Z)',
    '撤销重做': 'Undo and redo',
    '打开本机最近使用的工程': 'Open a recently used local project',
    '保存回服务器启动时指定的工程文件': 'Save to the project file bound when the server started',
    '保存回当前工程文件（{mod}+S）': 'Save to the current project file ({mod}+S)',
    '另存为到当前工程目录': 'Save as in the current project folder',
    '另存为工程文件（{mod}+Shift+S）': 'Save as a project file ({mod}+Shift+S)',
    '🦊 表情包': '🦊 Stickers',
    '选择本地媒体文件并加载到播放器': 'Choose a local media file and load it in the player',
    '单独打开工程；浏览器无法自动读取关联媒体时会提示选择': 'Open a project by itself; the browser will prompt when it cannot read related media automatically',
    '设置表情包根目录': 'Set sticker root folder',
    '过滤字幕': 'Filter subtitles', '清空': 'Clear', '正在加载…': 'Loading…',
    '只显示超过阈值的字幕（再次点击关闭）': 'Show only subtitles over the threshold (click again to turn off)',
    '查看鼠标操作与键盘快捷键': 'View mouse and keyboard shortcuts',
    '打开全局设置窗口': 'Open the global settings window', '展开字幕、波形与导出设置': 'Open subtitle, waveform, and export settings',
     '关闭全局设置窗口': 'Close the global settings window', '设置分区': 'Settings sections',
    '选中字幕时，方向键和按住字幕块/边界时的 A/D 每次调整的毫秒数': 'Milliseconds adjusted per arrow-key press or A/D press while holding a subtitle block or edge',
    '关闭（Esc）': 'Close (Esc)',
    '关闭纯文本编辑': 'Close plain text editor',
    '单文本框编辑': 'Single text area editing',
    '关闭帮助窗口': 'Close the help window',
    '关闭静音空隙工具窗': 'Close the silent-gap tool',
    '打开帮助中的空隙操作说明': 'Open the Gap operations help',
    '打开帮助中的波形区说明': 'Open the waveform help',
    '打开帮助中的微调字幕说明': 'Open the subtitle fine-tuning help',
    '放大时间轴': 'Zoom in', '缩小时间轴': 'Zoom out',
    '增大波形振幅': 'Increase waveform amplitude',
    '减小波形振幅': 'Decrease waveform amplitude',
    '响度适配': 'Fit by loudness',
    '按整文件响度重新拟合振幅': 'Refit the amplitude from the file-wide loudness',
    '当前媒体没有响度缓存，无法按响度适配': 'No loudness cache for this media; cannot fit by loudness',
    '选择一条字幕开始编辑…': 'Select a subtitle to start editing…',
    '要查找的内容': 'Text to find', '替换后的内容': 'Replacement text',
    '按文件名过滤...': 'Filter by filename…',
    '输入绝对路径': 'Enter an absolute path',
    '下次不带 JSON 路径启动服务器时，自动恢复上次打开的工程': 'Automatically restore the last project when the server starts without a JSON path',
    '只影响导出的 SRT，不改动工程或 OTIO 的时间轴': 'Only affects exported SRT; project and OTIO timelines are unchanged',
    '只把第一条导出字幕的起点拉到 00:00，保留其结束时间和后续字幕时间码；不改动工程或 OTIO 的时间轴': 'Move only the first exported subtitle start to 00:00; keep its end time and later subtitle timecodes; project and OTIO timelines are unchanged',
    '操作帮助': 'Controls help', '帮助': 'Help',
    '快速上手': 'Quick start', '重新查看快速上手': 'Replay quick start', '快速上手尚未完成': 'Quick start not yet completed', '跳过': 'Skip', '跳过 (ESC)': 'Skip (ESC)',
    '帮助分类': 'Help categories',
    '打开工程后开始快速上手': 'Open a project to start the quick start guide',
    '先打开一个包含字幕的工程；编辑器会用 3 个短练习带你熟悉最常用的操作。': 'Open a project with subtitles first; the editor will use 3 short practices to teach the most common operations.',
    '打开一个工程后，这里会带你熟悉最常用的字幕操作。': 'Open a project and this space will guide you through the most common subtitle operations.',
    '像玩游戏一样编辑': 'Edit like a game',
    '使用 WASD 选择前后字幕——就像游戏一样！': 'Use WASD to move through subtitles — just like a game!',
    '先选中任意一条字幕，然后用 WASD 在前后字幕之间移动。移动 3 次后点击下一步。': 'Select any subtitle, then move through nearby subtitles with WASD. Move 3 times, then click Next.',
    '在字幕列表，用 W 和 S 「上下」选择字幕，在波形区，用 A 和 D 「左右」选择字幕——取决于你观看的视角 😏': 'In the subtitle list, use W and S to move “up and down”; in the waveform area, use A and D to move “left and right” — it depends on your point of view 😏',
    'WASD 键位示意': 'WASD key layout',
    '开始练习': 'Start practice', '下一步': 'Next', '稍后再试': 'Try later', '继续移动': 'Keep moving',
    '按住 Shift 选择': 'Hold Shift to select', '等待撤销': 'Waiting for undo', '等待拆分': 'Waiting for split',
    '已完成，点击下一步': 'Complete — click Next',
    '其余快捷键和波形操作，随时点击': 'For the remaining shortcuts and waveform controls, click', '查看。': 'to view them.',
    'Shift + WASD + C：连续多选并合并': 'Shift + WASD + C: select a range and merge it',
    'Shift + WASD：扩展选择': 'Shift + WASD: extend the selection',
    '按 C 合并字幕': 'Press C to merge subtitles',
    '按住 Shift，用 WASD 扩展选择，选中至少两条连续字幕。': 'Hold Shift and use WASD to select at least two adjacent subtitles.',
    '已选中连续字幕，现在按 C 合并。': 'Adjacent subtitles are selected. Now press C to merge.',
    '操作已恢复，点击下一步进入拆分。': 'The edit has been undone. Click Next to move on to splitting.',
    '选中至少两条后按 C': 'select at least two, then press C',
    '已合并。现在按': 'Merged. Now press', '撤销这次体验。': 'to undo this practice edit.', '撤销刚才的合并': 'undo the merge you just made',
    '撤销刚才的合并。': 'to undo the merge you just made.', '合并已撤销': 'Merge undone',
    '撤销后再进入拆分。': 'After undoing, we will move on to splitting.',
    '最后：在光标处拆分字幕': 'Finally: split a subtitle at the cursor',
    '快速上手完成': 'Quick start complete', '编辑时间线': 'Edit the timeline', '常见操作': 'Common operations',
    '可以在右上角的【帮助】中随时查看。': 'You can always check the “Help” button in the top right.',
    '双击字幕列表中的字幕，光标会自动放置在点击位置，按 {key} 即可拆分。': 'Double-click a subtitle in the subtitle list; the cursor is placed at the click position, then press {key} to split.',
    '开始实际拆分': 'Try a real split', '跳过实际拆分': 'Skip real split',
    '这次会修改当前字幕，但可以用': 'This will modify the current subtitle, but you can undo it with',
    '撤销。': 'Undo.', '双击高亮字幕，在文字中间放置光标，再按': 'Double-click the highlighted subtitle, place the cursor in the middle, then press',
    '拆分已完成。需要回退时按': 'The split is complete. To roll it back, press',
    '完成！': 'Done!', '已掌握基础操作。': 'You have learned the basics.',
    '打开完整帮助': 'Open full help', '结束引导': 'Finish guide',
    '连续字幕已合并': 'Adjacent subtitles merged', '第一条字幕': 'First subtitle', '第二条字幕': 'Second subtitle', '第三条字幕': 'Third subtitle',
    '拆分完成': 'Split complete',
    '高亮字幕': 'Highlighted subtitle', '真实拆分': 'Real split', '以后想回退？': 'Need to go back later?',
    '今天的天气很好': 'The weather is nice today', '我们去散步吧': 'Let’s go for a walk',
    '已选择': 'Selected', '次': 'times', '条': 'subtitles',
    '已合并': 'Merged', '已撤销': 'Undone', '演示不会修改工程': 'The demo does not modify the project',
    '请先点击“开始练习”': 'Click “Start practice” first', '请按': 'Press',
    '完成真实拆分': 'to complete the real split', '当前工程没有足够长的字幕可用于拆分练习': 'This project does not have a subtitle long enough for the split practice',
    '已撤销这次体验，接下来学习拆分': 'The practice edit was undone; next we will learn to split',
    '已撤销这次体验，请点击下一步学习拆分': 'The practice edit was undone; click Next to learn splitting',
    '拆分已完成；需要回退时可以使用撤销': 'Split complete; use Undo if you need to roll it back',
    '你可以点击': 'You can click', '设置': 'Settings', '来更改拆分按键': 'to change the split key',
    '编辑字幕时，也可以选择用 Enter 直接拆分——在【设置】中可修改按键': 'While editing subtitles, you can also split directly with Enter — you can change the key in 【设置】',
    '你也可以右键点击字幕后选择拆分': 'You can also right-click a subtitle and choose Split',
    '鼠标在波形区时，可以右键拆分，也可以按 {splitKey} 在鼠标位置拆分': 'When the mouse is over the waveform, right-click to split, or press {splitKey} to split at the pointer position',
    '也可以使用右键菜单拆分': 'You can also split from the right-click menu',
    '波形区同样支持拆分，详见帮助。': 'The waveform area also supports splitting; see Help for details.',
    '撤销这次合并': 'Undo this merge',
    '编辑器工具': 'Editor tools', '波形工具': 'Waveform tools',
    '波形模式': 'Waveform mode', '音频波形': 'Audio waveform',
    '暂无表情包': 'No stickers yet'
    ,
    '导出完整字幕或按颜色分别导出字幕': 'Export full subtitles or separate files by color',
    '导出应用当前空隙移除结果的字幕、时间线或保留区域计划': 'Export subtitles, timelines, or kept regions using the current gap-removal result',
    '按移除静音空隙后的时间轴导出字幕；原工程时间不变': 'Export subtitles on the gap-removed timeline; project timing stays unchanged',
    '按移除静音空隙后的时间轴，为每种已使用颜色分别导出一份字幕': 'Export one subtitle file per used color on the gap-removed timeline',
    '按移除静音空隙后的时间轴导出带样式的 ASS 字幕；原工程时间不变': 'Export styled ASS subtitles on the gap-removed timeline; project timing stays unchanged',
    '导出原视频/音频的去空隙 OTIO 时间线，供支持 OTIO 的剪辑工具或工作流使用': 'Export a gap-removed OTIO timeline for compatible editing tools',
    '导出 FFmpeg concat demuxer 可读取的保留区间；流复制切点可能出现重复帧或时间戳边界': 'Export kept intervals for FFmpeg concat; stream-copy cuts may contain duplicate frames or timestamp boundaries',
    '以毫秒为单位导出原媒体中的全部保留区域，供自定义脚本或工具读取': 'Export all kept source-media regions in milliseconds',
    '按移除静音空隙后的时间轴导出表情包图片轨道 OTIO；完全落在空隙内的表情包会被丢弃': 'Export sticker image tracks on the gap-removed OTIO timeline; stickers fully inside gaps are omitted',
    '更多导出': 'More exports',
    '导出颜色与表情包的 Resolve JSON，供兼容执行脚本批量导入': 'Export color and sticker Resolve JSON for compatible import scripts',
    '导出只包含表情包图片轨道的 OTIO 工程': 'Export an OTIO project containing only sticker image tracks',
    'FCP 7 XML，可用于 PR / VEGAS': 'FCP 7 XML for PR / VEGAS',
    '在视频画面右上角预览当前时间的表情包': 'Preview stickers at the current time over the video',
    '选择工具（V，默认）：点击选中、拖动移动、拖动边界调整；{mod}/Shift 多选，Shift+空白拖拽框选，{alt} 临时反转相邻字幕联动，{alt}+点击切换禁用': 'Select tool (V, default): click to select, drag to move, drag edges to trim; {mod}/Shift multi-select, Shift+drag on blank area to box-select, {alt} temporarily reverses adjacent-cue linking, {alt}+click toggles disabled',
    '分割工具（R）：点击字幕块在指针位置安全拆分（按词/字级时间码对齐，拒绝 100ms 以内的边缘拆分）；Esc 切回选择': 'Razor tool (R): click a subtitle block to split at the pointer using word/character timing; splits within 100 ms of an edge are rejected; Esc returns to Select',
    '打开可拖动的静音空隙工具窗': 'Open the silent-gap tool',
    '打开可拖动的拼合字幕工具窗': 'Open the draggable snap-subtitles tool',
    '将间隔过短的前后字幕直接吸附在一起，去除中间的短暂空白（可直接吸收短字幕）': 'Snap nearby subtitles together to remove the brief gap between them (short subtitles can also be absorbed)',
    '关闭拼合字幕工具窗': 'Close the join/merge subtitles tool',
    '关闭后只拼合间隔，不合并任何字幕': 'When off, only intervals are snapped and no subtitles are merged',
    '播放时跳过已移除的静音空隙；左键定位到空隙内时可临时预览': 'Skip removed silent gaps during playback; clicking inside a gap previews it temporarily',
    '工作区：窗口布局与显示状态（列表显示项、波形模式等）': 'Workspace: window layout and display state (list fields, waveform mode, etc.)',
    '显示面板标题条和拖动预览': 'Show panel title bars and drag previews',
    '恢复当前内置工作区的默认状态': 'Restore the current built-in workspace to its default state',
    '保存到当前工作区': 'Save to the current workspace',
    '将当前工作区另存为新的工作区': 'Save the current workspace as a new workspace',
    '删除本机保存的工作区': 'Delete the workspace saved on this machine',
    '字幕列表与波形字幕块的普通单击行为；双击编辑不受影响': 'Default click behavior for subtitle rows and waveform blocks; double-click editing is unchanged',
    '编辑字幕时，选择 Enter 或 {mod}+Enter 在文字光标处拆分；另一个按键用于保存': 'While editing, choose Enter or {mod}+Enter to split at the text cursor; the other key saves',
    '开启后，普通点击属于表情包或颜色分组的字幕时，会同时选中该分组的全部成员；关闭时只选中点击的那一条': 'When enabled, clicking a sticker/color group member selects the whole group; otherwise only that subtitle is selected',
    '多行波形每一行的高度；也可用 {mod}+Shift+滚轮 在波形上直接调节': 'Height of each multi-row waveform row; {mod}+Shift+wheel also adjusts it directly',
    '在多行波形中，为成组（颜色/表情包）字幕在块上方显示队长皇冠与组内序号': 'Show a leader crown and member index above grouped color/sticker subtitles in multi-row mode',
    '启用后，在波形空白区域按住左键拖动时，播放指针会实时跟随鼠标位置': 'When enabled, dragging with the left button on empty waveform areas moves the playhead along with the mouse',
    '静音空隙的人工修正方式：{alt}+左键点击切换整段，空白处 {alt}+左键拖动增加空隙，已移除空隙内 {alt}+左键拖动恢复拖过的范围；空隙块左键拖动整体偏移，{mod}+拖动复制；中键拖动默认增加静音，按住 {alt} 才恢复声音；“边界与中键”可同时启用两种方式': 'Manual silent-gap correction: {alt}+left-click toggles a whole gap. {alt}+left-drag on empty space adds a gap; inside a removed gap it restores the selected audio. Left-drag moves a gap; {mod}+drag copies it. Middle-drag adds silence, or restores audio with {alt}. “Boundary and middle button” enables both editing modes.',
    '边界与中键': 'Boundary and middle button',
    '勾选后按颜色导出会先选择一个 SRT 文件名作为前缀，再下载「前缀_颜色.srt」；取消勾选则逐个颜色弹出保存对话框': 'When enabled, choose an SRT filename as the prefix, then download prefix_color.srt files; otherwise choose each file separately',
    '拖动调整波形与字幕区域比例': 'Drag to resize waveform and subtitle areas',
    '拖动调整布局区域比例': 'Drag to resize layout areas',
    '拖动调整左右区域宽度': 'Drag to resize left and right areas',
    '拖动调整视频与当前字幕高度': 'Drag to resize video and current-subtitle heights',
    '拖动调整当前字幕与字幕列表高度': 'Drag to resize current-subtitle and subtitle-list heights',
    // 颜色过滤与拆分移除符号设置
    '按颜色过滤显示的字幕': 'Filter visible subtitles by color',
    '清除颜色过滤': 'Clear color filter',
    '全选过滤结果': 'Select all filtered', '当前没有生效的颜色过滤': 'No color filter is active',
    '默认': 'Default',
    '主字幕自动使用时间码拆分': 'Auto-split main subtitles with word timings',
    '开启时，自动按可用时间码拆分；关闭后将打开拆分弹窗，手动拆分': 'When enabled, split automatically using available timecodes; otherwise open the split dialog for manual splitting',
    '开启时，会自动按可用时间码拆分；关闭后将打开拆分弹窗，手动进行拆分。':
      'When enabled, cues split automatically at usable word timings; otherwise the split dialog opens for manual splitting.',
    '开启时，自动按可用时间码拆分；关闭后将打开拆分弹窗，手动拆分。':
      'When enabled, split automatically using available timecodes; otherwise the split dialog opens for manual splitting.',
    '语言类型会影响拆分面板的分隔判断（英文会按单词拆）、计数的规则，以及合并时是否插入空格等。': 'Language type affects split-boundary decisions (English splits by word), character counting rules, and whether spaces are inserted when merging.',
    '配置合并字幕时插入字符': 'Configure characters inserted when merging subtitles', '配置合并字符': 'Configure merge separator', '配置拆分标点': 'Configure split punctuation',
    '合并字幕时插入字符': 'Text inserted when merging subtitles',
    '留空则直接拼接': 'Leave empty to join directly', '默认一个空格': 'Defaults to one space',
    '拆分时移除的标点符号': 'Punctuation removed when splitting',
    '勾选或填写的符号会在拆分后从两侧文本边缘自动移除；空格与换行始终修剪。':
      'Checked symbols and symbols in the extra field are trimmed from both text edges after a split; spaces and line breaks are always trimmed.',
    '其他符号': 'Other symbols',
    '生效的其他符号': 'Active other symbols',
    '其他符号，用空格分隔': 'Other symbols, separated by spaces',
    '其他需要移除的符号，用空格分隔；输入的每个符号都会在拆分后从两侧文本边缘移除':
      'Additional symbols to remove, separated by spaces; every symbol entered is trimmed from both text edges after a split',
    '恢复默认符号': 'Restore default symbols',
    '全角逗号': 'Fullwidth comma', '句号': 'Period', '顿号': 'Enumerated comma',
    '全角感叹号': 'Fullwidth exclamation mark', '全角问号': 'Fullwidth question mark',
    '单词型：英语等西文语言，按空格分隔多个单词': 'Word-based: Latin-script languages such as English, where words are separated by spaces',
    '适用于英文、俄文等语言': 'for English, Russian, etc', '适用于中文、日文等语言': 'for Chinese, Japanese, etc',
    '字符型：中文、日文等按字符拆分的语言': 'Character-based: languages such as Chinese and Japanese, split per character',
    'ASS 样式': 'ASS styles', '样式与方案列表': 'Styles and profiles', 'ASS 对齐位置': 'ASS alignment position',
    '黄字幕颜色': 'Yellow subtitle color', '绿字幕颜色': 'Green subtitle color', '红字幕颜色': 'Red subtitle color',
    '紫字幕颜色': 'Purple subtitle color', '蓝字幕颜色': 'Blue subtitle color',
    '黄字幕颜色十六进制值': 'Yellow subtitle color hex value', '绿字幕颜色十六进制值': 'Green subtitle color hex value',
    '红字幕颜色十六进制值': 'Red subtitle color hex value', '紫字幕颜色十六进制值': 'Purple subtitle color hex value',
    '蓝字幕颜色十六进制值': 'Blue subtitle color hex value',
    '缺少可靠时间码，新时间范围基于字数估算。': 'No reliable timecodes available; the new time range is estimated from text length.',
    '应用修改时去掉每条字幕文本首尾的空格': 'Remove leading and trailing spaces from every subtitle text when applying',
    // 编辑器 AI 辅助（M1-M3）：title / placeholder / aria-label 属性文案
    '开启后，右键菜单提供「AI 处理」入口；关闭时所有 AI 入口隐藏': 'When enabled, the context menu gains an "AI actions" entry; disabling it hides every AI entry',
    '从供应商拉取可用模型列表': 'Fetch the available model list from the provider',
    '模型 ID': 'Model ID',
    '留空保持当前密钥不变': 'Leave blank to keep the current key',
    '取消此 AI 任务': 'Cancel this AI task',
    'AI 为每条字幕的核心词添加 ** 强调标记（可撤销）': 'AI adds ** emphasis marks around each cue\'s key words (undoable)',
    '优先按副轨的中英文语言翻译；否则中日韩译英文，其他译中文。可自定义提示词': 'Uses the secondary track language when it is Chinese or English; otherwise translates CJK text into English and other text into Chinese. The prompt can be customized.',
    '目标语言由自定义翻译提示词决定': 'The target language is determined by the custom translation prompt',
    '丢弃尚未应用的 AI 结果': 'Discard the unapplied AI result',
    '丢弃': 'Discard',
    'AI 为每条字幕开头添加一个贴切的 emoji（可撤销）': 'AI prepends a fitting emoji to each cue (undoable)',
    'AI 建议一个断句位置并直接拆分（可撤销）': 'AI suggests one break point and splits the cue directly (undoable)',
    '先合并选中的连续字幕，再由 AI 修顺合并缝（可撤销）': 'Merges the selected contiguous cues first, then lets AI smooth the seams (undoable)',
    '用本地对齐模型为选中字幕生成字词级时间码': 'Generate word-level timecodes for the selected cues with a local alignment model',
  };

  const textOriginals = new WeakMap();
  const attributeOriginals = new WeakMap();
  // Project text must remain literal, including newly inserted editable nodes
  // and read-only previews. Translate their surrounding controls and labels.
  const PROJECT_TEXT_SELECTOR = [
    '.cue .text', '.multi-cue-column .text', '.waveform-cue-label',
    '.timed-text-edit-diff-part', '#timed-text-edit-search-mirror', '[data-word-project-content]', '[data-speaker-project-content]',
    '.multi-subtitle-split-char',
    '.multi-subtitle-split-preview-left', '.multi-subtitle-split-preview-right', '.waveform-drag-feedback-text',
    '.cue .sticker-slot .sname', '.cue .sticker-slot img', '#sticker-preview-name',
    '#text-timing-pointer', '#text-timing-history', '#text-timing-next-text',
  ].join(',');
  const SKIP_SELECTOR = [
    // Reference text includes the project name, but its title is a UI hint.
    '.cue .sticker-slot .sref', '#cue-panel-sticker .ref',
    // The tooltip copies data-title, which already distinguishes UI and project text.
    '.mawe-tooltip-text',
    PROJECT_TEXT_SELECTOR, '#cue-panel-text', '#overlay', '#sticker-overlay-layer',
    '#media-name', '#json-name', '#sticker-grid', '.hint-project-preview-value', '[data-marker-project-content]', '[data-ai-preview-content]', 'script', 'style'
  ].join(',');
  const ATTRIBUTE_SKIP_SELECTOR = [
    // .waveform-cue-block 的 title 是用户字幕原文，不能参与翻译
    PROJECT_TEXT_SELECTOR, '#overlay', '#sticker-overlay-layer', '.waveform-cue-block', '.waveform-word-block', '[data-marker-project-content]',
    '#media-name', '#json-name', '#sticker-grid', '[data-ai-preview-content]', 'script', 'style'
  ].join(',');

  function normalizeLanguage(value) {
    return String(value || '').toLowerCase().startsWith('en') ? EN : ZH;
  }

  function persistLanguage(nextLanguage) {
    try { global.localStorage?.setItem(STORAGE_KEY, nextLanguage); } catch (_) {}
  }

  function languageFromLaunchUrl() {
    try {
      const location = global.location;
      if (!location?.href) return null;
      const url = new URL(location.href);
      const requested = url.searchParams.get('lang');
      if (requested !== ZH && requested !== EN) return null;
      url.searchParams.delete('lang');
      if (global.history?.replaceState && /^https?:$/.test(url.protocol)) {
        global.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
      }
      return requested;
    } catch (_) {
      return null;
    }
  }

  function readLanguage() {
    const launched = languageFromLaunchUrl();
    if (launched) {
      persistLanguage(launched);
      return launched;
    }
    if (GENERATED_LANGUAGE === ZH || GENERATED_LANGUAGE === EN) {
      persistLanguage(GENERATED_LANGUAGE);
      return GENERATED_LANGUAGE;
    }
    try {
      return normalizeLanguage(global.localStorage?.getItem(STORAGE_KEY) || ZH);
    } catch (_) {
      return ZH;
    }
  }

  let language = readLanguage();

  // 导出文件名中的技术段（按当前语言映射；中文界面译出，英文界面原样）。
  // 颜色名也在此映射：中文界面导出的分色 SRT 用「_红色」而非「_red」；
  // 未标记颜色的默认组用「_默认」而非「_default」。
  const EXPORT_NAME_SEGMENTS = {
    'gap-removed': '去空隙', 'stickers': '表情包', 'default': '默认', 'subtitled': '烧录字幕', 'green-screen': '绿幕',
    'yellow': '黄色', 'green': '绿色', 'red': '红色', 'purple': '紫色', 'blue': '蓝色',
  };

  function exportTag(segment) {
    if (language !== ZH) return segment;
    return EXPORT_NAME_SEGMENTS[segment] || segment;
  }

  // 拆解 AI 提示的「主体（备注1；备注2）」结构：主体按 ；、 分段、备注按 ； 分段，
  // 每段各自走 translateText（数字段命中下方 presetRule）后用英文标点重组。
  function translateAiNoteGroup(body) {
    const trimmed = String(body || '').trim();
    const paren = /^(.*?)(?:（([^（）]+)）)?$/.exec(trimmed);
    // paren[1] 可能是空串（body 只有一段备注、无主体），不能用 || 回退到整串。
    const core = (paren && paren[1] !== undefined ? paren[1] : trimmed).trim();
    const notes = paren && paren[2]
      ? ` (${paren[2].split('；').map((segment) => translateText(segment.trim(), EN)).filter(Boolean).join('; ')})`
      : '';
    const parts = core.split(/[；、]/)
      .map((segment) => translateText(segment.trim(), EN))
      .filter(Boolean);
    const joined = parts.join('; ');
    return joined ? `${joined}${notes}` : notes.trim();
  }

  // Only UI messages that explicitly use these placeholders get platform labels.
  function formatModifierLabels(text) {
    return text.replace(/\{(mod|alt)\}/g, (_, key) => key === 'mod'
      ? AsrEditorUtils.modKeyLabel()
      : AsrEditorUtils.altKeyLabel());
  }

  function translateSecondaryDeletion(part) {
    const deletion = /^删除\s*(\d+)\s*条副字幕(并解除相关绑定)?$/.exec(part);
    if (!deletion) return null;
    return `deleted ${deletion[1]} secondary subtitle${deletion[1] === '1' ? '' : 's'}${deletion[2] ? ' and removed related bindings' : ''}`;
  }

  function translateMergeImpact(part) {
    return translateSecondaryDeletion(part) ?? translateText(part, EN);
  }

  function translateText(value, lang = language) {
    const text = String(value ?? '');
    if (text === '旧工程需要另存为 v2，原文件将保留（{mod}+S）') {
      return formatModifierLabels(lang === EN ? 'Save the legacy project as v2 to preserve the original ({mod}+S)' : text);
    }
    const translation = EN_TEXT[text] || EN_ATTR[text];
    if (typeof translation === 'string') return formatModifierLabels(lang === EN ? translation : text);
    const boundaryStatus = /^共享边界 ([^·]+) · (.+)$/.exec(text);
    if (boundaryStatus) {
      return `${lang === EN ? 'Shared boundary' : '共享边界'} ${boundaryStatus[1]} · ${translateText(boundaryStatus[2], lang)}`;
    }
    if (lang !== EN) return text;
    // Every bilingual row has these labels, including when switching language.
    const cueLabel = /^(主字幕|副字幕)\s+(\d+)$/.exec(text);
    if (cueLabel) return `${translateText(cueLabel[1], EN)} ${cueLabel[2]}`;
    const trackWarning = /^不支持的叠加轨类型：([\s\S]*)。数据已保留。$/.exec(text);
    if (trackWarning) return `Unsupported overlay track type: ${trackWarning[1]}. Data has been preserved.`;
    const trackExportError = /^不支持导出叠加轨“([\s\S]*)”的类型“([\s\S]*)”；请关闭该轨或其导出开关$/.exec(text);
    if (trackExportError) return `Cannot export overlay track “${trackExportError[1]}” with type “${trackExportError[2]}”; disable the track or its export switch.`;
    const trackExportWrapper = /^(ASS 导出失败|无法生成匹配字幕)：(不支持导出叠加轨[\s\S]*)$/.exec(text);
    if (trackExportWrapper) return `${trackExportWrapper[1] === 'ASS 导出失败' ? 'ASS export failed' : 'Unable to generate matching subtitles'}: ${translateText(trackExportWrapper[2], EN)}`;

    let presetRule = /^规则 (\d+) (查找|替换为)$/.exec(text);
    if (presetRule) return `Rule ${presetRule[1]} ${presetRule[2] === '查找' ? 'find' : 'replace with'}`;
    presetRule = /^第 (\d+) 条规则的查找内容为空$/.exec(text);
    if (presetRule) return `Rule ${presetRule[1]}: Enter text to find.`;
    presetRule = /^第 (\d+) 条规则：(.+)$/.exec(text);
    if (presetRule) return `Rule ${presetRule[1]}: ${translateText(presetRule[2], EN)}`;
    presetRule = /^(替换规则错误|加载失败，无法保存|导入失败)：(.+)$/.exec(text);
    if (presetRule) {
      const prefix = { '替换规则错误': 'Replacement rule error', '加载失败，无法保存': 'Could not load the preset library; saving is unavailable', '导入失败': 'Import failed' }[presetRule[1]];
      return `${prefix}: ${translateText(presetRule[2], EN)}`;
    }
    presetRule = /^保存失败：(预设库格式无效|预设格式无效|预设操作格式无效|替换规则格式无效|预设库已被其他页面修改，请重新打开)$/.exec(text);
    if (presetRule) return `Save failed: ${translateText(presetRule[1], EN)}`;
    presetRule = /^(主字幕|副字幕)第 (\d+) 条$/.exec(text);
    if (presetRule) return `${presetRule[1] === '主字幕' ? 'Main subtitle' : 'Secondary subtitle'} ${presetRule[2]}`;
    presetRule = /^(左侧步骤不完整|左侧步骤无法执行)： \[(\d+)\. (.+?)\] （([\s\S]+)）$/.exec(text);
    if (presetRule) {
      const [, prefix, index, step, reason] = presetRule;
      return `${translateText(prefix, EN)}: [${index}. ${translateText(step, EN)}] (${translateText(reason, EN)})`;
    }
    presetRule = /^正则表达式无效 ([\s\S]+)$/.exec(text);
    if (presetRule) {
      const label = EN_TEXT['正则表达式无效'];
      const reason = presetRule[1];
      return reason.startsWith(label) ? reason : `${label}: ${reason}`;
    }
    presetRule = /^将处理 (\d+) 条字幕，预计修改 (\d+) 条$/.exec(text);
    if (presetRule) {
      const [, total, changed] = presetRule;
      return `Processing ${total} subtitle${total === '1' ? '' : 's'}, ${changed} will change`;
    }
    presetRule = /^选定的 (\d+) 条字幕不会发生变化$/.exec(text);
    if (presetRule) return `None of the ${presetRule[1]} selected subtitles will change`;
    presetRule = /^已应用文本处理：(\d+) 条字幕，(\d+) 条字词时间码未能完整保留$/.exec(text);
    if (presetRule) {
      const [, changed, affected] = presetRule;
      return `Text processing applied to ${changed} subtitle${changed === '1' ? '' : 's'}. Word timings could not be fully preserved for ${affected} subtitle${affected === '1' ? '' : 's'}.`;
    }
    presetRule = /^已应用文本处理：(\d+) 条字幕$/.exec(text);
    if (presetRule) return `Text processing applied to ${presetRule[1]} subtitles`;
    presetRule = /^(\d+) 条字幕的字词时间码已清除，请按需检查$/.exec(text);
    if (presetRule) return `Word timings were cleared from ${presetRule[1]} subtitles. Check them as needed.`;
    const pngProgress = /^正在生成字幕图片：(\d+)%$/.exec(text);
    if (pngProgress) return `Rendering subtitle images: ${pngProgress[1]}%`;
    const pngSaved = /^已保存 (\d+) 张图片与 XML：(.+)$/.exec(text);
    if (pngSaved) return `Saved ${pngSaved[1]} images and XML: ${pngSaved[2]}`;
    const pngFailure = /^图片字幕导出失败：(.+)$/.exec(text);
    if (pngFailure) return `Image subtitle export failed: ${translateText(pngFailure[1], EN)}`;
    const pngCleanup = /^无法确认图片字幕任务已清理，请稍后重试：(.+)$/.exec(text);
    if (pngCleanup) return `Unable to confirm image subtitle cleanup; retry shortly: ${translateText(pngCleanup[1], EN)}`;
    let scope = /^当前范围：全部 (\d+) 条字幕$/.exec(text);
    if (scope) return `Current scope: all ${scope[1]} subtitles`;
    scope = /^当前范围：仅选中的 (\d+) 条字幕$/.exec(text);
    if (scope) return `Current scope: selected ${scope[1]} subtitles`;
    // Platform labels are applied before translation. Reuse the Ctrl wording
    // on macOS while keeping the key label users actually press.
    if (text.startsWith('Cmd+')) {
      return translateText('Ctrl' + text.slice(3), EN).replace(/^Ctrl/, 'Cmd');
    }
    let directory = /^目录已应用，读取 (\d+) 张图片。$/.exec(text);
    if (directory) return `Directory applied; loaded ${directory[1]} images.`;
    let mediaLoaded = /^已加载媒体：(.+)$/.exec(text);
    if (mediaLoaded) return `Loaded media: ${mediaLoaded[1]}`;
    directory = /^读取失败：(.+)。当前有效目录和表情包保持不变。$/.exec(text);
    if (directory) return `Read failed: ${directory[1]}. The active directory and stickers are unchanged.`;
    directory = /^目录读取失败：(.+)$/.exec(text);
    if (directory) return `Directory read failed: ${directory[1]}`;
    let match = /^(共|过滤) (\d+) 项：标记 (\d+) · 区段 (\d+)(?:；待复核 (\d+))?$/.exec(text);
    const textChanges = /^已修改 (\d+) 行(?:，其中 (\d+) 行的字词时间码文字已同步)?$/.exec(text);
    if (textChanges) return `Modified ${textChanges[1]} row(s)${textChanges[2] ? `; word-timing text synced in ${textChanges[2]} row(s)` : ''}`;
    const historyChange = /^已(撤销|重做)：(.+)（剩 (\d+) 步）$/.exec(text);
    if (historyChange) return `${historyChange[1] === '撤销' ? 'Undone' : 'Redone'}: ${translateText(historyChange[2], EN)} (${historyChange[3]} step(s) remaining)`;
    const resetBuiltin = /^确定将「(.+)」恢复为默认值吗？$/.exec(text);
    if (resetBuiltin) return `Reset “${translateText(resetBuiltin[1], EN)}” to its defaults?`;
    if (match) return `${match[1] === '过滤' ? 'Filtered' : 'Total'} ${match[2]}: markers ${match[3]} · regions ${match[4]}${match[5] ? `; pending review ${match[5]}` : ''}`;
    match = /^(标记|区段) (\d.*)$/.exec(text);
    if (match) return `${translateText(match[1], EN)} ${match[2]}`;
    match = /^(编辑|使用颜色) (.+)$/.exec(text);
    if (match) return match[1] === '编辑' ? `Edit ${match[2]}` : `Use color ${translateText(match[2], EN)}`;
    match = /^已在 (.+) 添加标记$/.exec(text);
    if (match) return `Added marker at ${match[1]}`;
    match = /^已添加区段 (.+)$/.exec(text);
    if (match) return `Added region ${match[1]}`;
    match = /^已删除(标记|区段)「(.+)」$/.exec(text);
    if (match) return `Deleted ${translateText(match[1], EN).toLowerCase()} “${match[2]}”`;
    match = /^已选 (\d+) 项$/.exec(text);
    if (match) return `Selected ${match[1]} item(s)`;
    match = /^已删除 (\d+) 项标记与区段$/.exec(text);
    if (match) return `Deleted ${match[1]} marker(s) and region(s)`;
    match = /^已读取\s+(\d+)\s+种本机字体$/.exec(text);
    if (match) return `Read ${match[1]} local font families`;
    // 叠加轨字幕行的紧凑序号徽标（叠N），英文用 OVL（overlay 缩写）
    match = /^叠\s*(\d+)$/.exec(text);
    if (match) return `OVL${match[1]}`;
    // 特殊文本格式的符号示例（*强调*、**强调**、*强调*/**强调** 等），
    // 标记符号原样保留，仅翻译中间的标签词。
    match = /^([*_~+-]{1,2})(强调|下划线|删除线|缩小|放大)\1(?:\/([*_~+-]{1,2})(强调|下划线|删除线|缩小|放大)\3)?$/.exec(text);
    if (match) {
      const first = `${match[1]}${translateText(match[2], EN).toLowerCase()}${match[1]}`;
      if (!match[3]) return first;
      return `${first}/${match[3]}${translateText(match[4], EN).toLowerCase()}${match[3]}`;
    }
    match = /^(主字幕|副字幕)(?:（(.+)）)?\s*·\s*(\d+)\s*条$/.exec(text);
    if (match) {
      const label = translateText(match[1], EN);
      return `${label}${match[2] ? ` (${match[2]})` : ''} · ${match[3]}`;
    }
    match = /^(\d+)\s*条（未修改\s*(\d+)\s*条）$/.exec(text);
    if (match) return `${match[1]} changed (${match[2]} unchanged)`;
    match = /^(\d+)\s*个样式\s*·\s*(\d+)\s*个 ASS 方案$/.exec(text);
    if (match) return `${match[1]} styles · ${match[2]} ASS profiles`;
    match = /^(.+?)\s+·\s*无逐句动画$/.exec(text);
    if (match) return `${match[1]} · No per-cue animations`;
    match = /^第\s*(\d+)\s*条\s*字幕文本$/.exec(text);
    if (match) return `Subtitle ${match[1]} text`;
    match = /^第\s*(\d+)\s*条\s*·\s*(.+)$/.exec(text);
    if (match) return `Subtitle ${match[1]} · ${translateText(match[2], EN)}`;
    match = /^有效字词时间码覆盖率：\s*(\d+)%$/.exec(text);
    if (match) return `Word-timing coverage: ${match[1]}%`;
    match = /^原始时间码复用率：\s*(\d+)%$/.exec(text);
    if (match) return `Original timing reuse: ${match[1]}%`;
    match = /^有效字词时间码：\s*(\d+)\/(\d+)$/.exec(text);
    if (match) return `Valid word timings: ${match[1]}/${match[2]}`;
    match = /^有效字词时间码覆盖率：\s*(\d+)\/(\d+)$/.exec(text);
    if (match) return `Word-timing coverage: ${match[1]}/${match[2]}`;
    match = /^原始时间码复用率：\s*(\d+)\/(\d+)$/.exec(text);
    if (match) return `Original timing reuse: ${match[1]}/${match[2]}`;
    match = /^版本号\s+(.+)$/.exec(text);
    if (match) return `Version ${match[1]}`;
    // 动态 title / 徽标：带变量的属性文案
    match = /^颜色：(.+)$/.exec(text);
    if (match) {
      const name = translateText(match[1], EN);
      return `Color: ${name.charAt(0).toUpperCase()}${name.slice(1)}`;
    }
    match = /^↑\s*属于第\s*(\d+)\s*条的颜色（(.+)）$/.exec(text);
    if (match) return `↑ Inherits the color of subtitle ${match[1]} (${translateText(match[2], EN)})`;
    match = /^属于上方第\s*(\d+)\s*条的表情包$/.exec(text);
    if (match) return `Inherits the sticker of subtitle ${match[1]}`;
    match = /^工程路径失效：(.+)$/.exec(text);
    if (match) return `Project path is no longer valid: ${match[1]}`;
    match = /^点击复制工程文件名：(.+)$/.exec(text);
    if (match) return `Click to copy the project file name: ${match[1]}`;
    match = /^有未保存的修改；点击复制工程文件名：(.+)$/.exec(text);
    if (match) return `Unsaved changes; click to copy the project file name: ${match[1]}`;
    match = /^点击复制媒体名：(.+)$/.exec(text);
    if (match) return `Click to copy the media name: ${match[1]}`;
    match = /^工程关联媒体：(.+)$/.exec(text);
    if (match) return `Media linked to this project: ${match[1]}`;
    match = /^(.+)（按\s*(\d+)）$/.exec(text);
    if (match) return `${translateText(match[1], EN)} (press ${match[2]})`;
    // 时长片段（供下面各摘要规则递归调用，必须排在它们之前，且只匹配纯时长，
    //  不能吞掉前缀文字，否则会抢先匹配整句）：6秒 / 6秒（占比 2.1%） / 1分 6秒
    match = /^(\d+(?:\.\d+)?)\s*秒（占比\s+(.+?)）$/.exec(text);
    if (match) return `${match[1]}s (${match[2]} of media)`;
    match = /^(\d+)\s*分\s*(\d+(?:\.\d+)?)\s*秒（占比\s+(.+?)）$/.exec(text);
    if (match) return `${match[1]}m ${match[2]}s (${match[3]} of media)`;
    match = /^(\d+(?:\.\d+)?)\s*秒$/.exec(text);
    if (match) return `${match[1]}s`;
    match = /^(\d+)\s*分\s*(\d+(?:\.\d+)?)\s*秒$/.exec(text);
    if (match) return `${match[1]}m ${match[2]}s`;
    // 空隙统计：工具窗显示「共」，工具栏使用中点分隔并可带人工修正标签。
    match = /^已移除\s+(\d+)\/(\d+)\s+段，共\s+(.+)$/.exec(text);
    if (match) return `${match[1]}/${match[2]} gaps removed, ${translateText(match[3], EN)} total`;
    // 空隙摘要（工具栏紧凑版）：已移除 4/4 段 · 6秒（占比 2.1%）[ · 人工修正]
    // 先剥离可选的「· 人工修正」尾巴，再整体翻译中间的时长片段。
    {
      const manual = / ·\s*人工修正$/.test(text);
      const body = manual ? text.replace(/ ·\s*人工修正$/, '') : text;
      const m = /^已移除\s+(\d+)\/(\d+)\s+段\s+·\s+(.+)$/.exec(body);
      if (m) {
        return `${m[1]}/${m[2]} gaps removed · ${translateText(m[3], EN)}`
          + (manual ? ' · manually adjusted' : '');
      }
    }
    match = /^禁用位于空隙范围内的字幕（当前有\s*(\d+)\s*条未禁用）$/.exec(text);
    if (match) return `Disable subtitles within gap ranges (${match[1]} not disabled)`;
    // flashHint：已移除 N 段音量空隙，共 6秒（占比 2.1%）
    match = /^已移除\s+(\d+)\s+段音量空隙，共\s+(.+)$/.exec(text);
    if (match) return `Removed ${match[1]} loudness gaps, ${translateText(match[2], EN)} total`;
    // 统一去空隙导出开关的动态 hover/focus 提示。
    match = /^导出时移除\s*(\d+)\s*段空隙，共\s*(.+?)(?:，约占\s*(.+?))?(?:；另有\s*(\d+)\s*段已恢复，不会移除。|。) 只改变导出时间线，不会修改工程或媒体。$/.exec(text);
    if (match) {
      const suffix = match[4] ? `; ${match[4]} restored gap${match[4] === '1' ? '' : 's'} will be kept` : '';
      return `Exporting removes ${match[1]} gap${match[1] === '1' ? '' : 's'}, totaling ${translateText(match[2], EN)}`
        + (match[3] ? `, about ${match[3]} of media` : '')
        + `${suffix}. This changes only the export timeline, never the project or media.`;
    }
    // flashHint：已填充并合并为 6秒（占比 2.1%）静音空隙
    match = /^已填充并合并为\s+(.+)\s+静音空隙$/.exec(text);
    if (match) return `Filled and merged into ${translateText(match[1], EN)} of silent gaps`;
    // 波形状态：12:34.567 · 缓存波形（未加载媒体）
    match = /^(.+?)\s+·\s+缓存波形（未加载媒体）$/.exec(text);
    if (match) return `${match[1]} · cached waveform (no media loaded)`;
    match = /^未扫描空隙(?:\s+·\s+人工修正)?$/.exec(text);
    if (match) return text.includes('人工修正') ? 'No gap scan yet · manually adjusted' : 'No gap scan yet';
    if (text === ' · 人工修正') return ' · manually adjusted';
    match = /^(.+?)\s+·\s+人工修正$/.exec(text);
    if (match) return `${translateText(match[1])} · manually adjusted`;
    match = /^上次打开：(.+)$/.exec(text);
    if (match) return `Last opened: ${match[1]}`;
    match = /^第\s*(\d+)\s*条字幕(?:\s*·\s*item\s*(\d+))?$/.exec(text);
    if (match) return match[2] ? `Subtitle ${match[1]} · item ${match[2]}` : `Subtitle ${match[1]}`;
    match = /^定位到第\s*(\d+)\s*条字幕$/.exec(text);
    if (match) return `Go to subtitle ${match[1]}`;
    match = /^保存失败：(.+)$/.exec(text);
    if (match) return `Save failed: ${translateText(match[1], EN)}`;
    match = /^本地已保存，服务器同步失败：(.+)$/.exec(text);
    if (match) return `Saved locally; server sync failed: ${translateText(match[1], EN)}`;
    match = /^打开工程失败：(.+)$/.exec(text);
    if (match) return `Could not open project: ${match[1]}`;
    match = /^服务器返回\s+(.+)$/.exec(text);
    if (match) return `Server returned ${match[1]}`;
    match = /^已自动导入媒体：(.+)$/.exec(text);
    if (match) return `Media loaded automatically: ${match[1]}`;
    match = /^已导入媒体：(.+)$/.exec(text);
    if (match) return `Media loaded: ${match[1]}`;
    match = /^已复制：(.+)$/.exec(text);
    if (match) return `Copied: ${match[1]}`;
    match = /^已复制媒体名：(.+)$/.exec(text);
    if (match) return `Media name copied: ${match[1]}`;
    match = /^已应用纯文本编辑：(\d+) 条字幕(?:，移除 (\d+) 条空字幕行)?(?:，(\d+) 条字词时间码已清除)?$/.exec(text);
    if (match) {
      return `Plain text edit applied: ${match[1]} subtitle${match[1] === '1' ? '' : 's'}`
        + (match[2] ? `; removed ${match[2]} empty subtitle row${match[2] === '1' ? '' : 's'}` : '')
        + (match[3] ? `; word timings cleared for ${match[3]}` : '');
    }
    match = /^已为\s*(\d+)\s*条字幕添加字符；\s*(\d+)\s*条已包裹相同符号，已跳过$/.exec(text);
    if (match) return `Added characters to ${match[1]} subtitle${match[1] === '1' ? '' : 's'}; skipped ${match[2]} already wrapped with the same characters`;
    match = /^在字幕两端插入 (.+) 和 (.+)$/.exec(text);
    if (match) return `Insert ${match[1]} and ${match[2]} at the subtitle ends`;
    match = /^已为\s*(\d+)\s*条字幕添加字符$/.exec(text);
    if (match) return `Added characters to ${match[1]} subtitle${match[1] === '1' ? '' : 's'}`;
    match = /^总长度\s+(.+)$/.exec(text);
    if (match) return `Total length ${match[1]}`;
    match = /^字\/秒\s+(.+)$/.exec(text);
    if (match) return `chars/s ${match[1]}`;
    match = /^已处理\s*(\d+)\s*个(选中字幕|字幕)：完整延长\s*(\d+)\s*条，部分延长\s*(\d+)\s*条，未延长\s*(\d+)\s*条$/.exec(text);
    if (match) {
      const target = match[2] === '选中字幕' ? 'selected subtitles' : 'subtitles';
      return `Processed ${match[1]} ${target}: ${match[3]} fully extended, ${match[4]} partially extended, ${match[5]} unchanged`;
    }
    match = /^合并\s+(\d+)\s+条字幕$/.exec(text);
    if (match) return `Merge ${match[1]} subtitles`;
    match = /^已合并\s+(\d+)\s+条副字幕(，原绑定已解除)?$/.exec(text);
    if (match) return `Merged ${match[1]} secondary subtitle${match[1] === '1' ? '' : 's'}${match[2] ? '; previous bindings were removed' : ''}`;
    match = /^已合并\s+(\d+)\s+条(?:，(.+))?$/.exec(text);
    if (match) {
      const impacts = match[2]?.split('，').map(translateMergeImpact);
      return `Merged ${match[1]} subtitles${impacts ? '; ' + impacts.join('; ') : ''}`;
    }
    match = /^裁剪\s*(\d+)\s*条其他副字幕(并解除相关绑定)?$/.exec(text);
    if (match) return `trimmed ${match[1]} other secondary subtitle${match[1] === '1' ? '' : 's'}${match[2] ? ' and removed related bindings' : ''}`;
    match = /^(已)?删除\s+(\d+)\s+条(副|叠加)?字幕$/.exec(text);
    if (match) {
      const role = match[3] === '副' ? 'secondary ' : match[3] === '叠加' ? 'overlay ' : '';
      return `${match[1] ? 'Deleted' : 'Delete'} ${match[2]} ${role}subtitle${match[2] === '1' ? '' : 's'}`;
    }
    const deletionImpact = translateSecondaryDeletion(text);
    if (deletionImpact) return deletionImpact;
    match = /^已删除 (\d+) 条副字幕，已解除 (\d+) 组绑定，主字幕已保留$/.exec(text);
    if (match) return `Deleted ${match[1]} secondary subtitle${match[1] === '1' ? '' : 's'} and removed ${match[2]} binding${match[2] === '1' ? '' : 's'}. Main subtitles were kept.`;
    match = /^已绑定主字幕\s+(\d+)\s+与副字幕\s+(\d+)$/.exec(text);
    if (match) return `Bound main subtitle ${match[1]} to secondary subtitle ${match[2]}`;
    match = /^已替换主字幕\s+(\d+)\s+的绑定，改为副字幕\s+(\d+)$/.exec(text);
    if (match) return `Replaced the binding for main subtitle ${match[1]} with secondary subtitle ${match[2]}`;
    match = /^有多条主字幕与当前副字幕重叠，已自动绑定时间最早的未绑定主字幕（第\s*(\d+)\s*条）$/.exec(text);
    if (match) return `Multiple main subtitles overlap this secondary subtitle; automatically bound the earliest unbound main subtitle (subtitle ${match[1]})`;
    match = /^已批量对齐\s*(\d+)\s*条副字幕(?:，跳过\s*(\d+)\s*条未绑定副字幕)?$/.exec(text);
    if (match) return `Batch-aligned ${match[1]} secondary subtitle${match[1] === '1' ? '' : 's'}${match[2] ? `; skipped ${match[2]} unbound` : ''}`;
    match = /^将影响 (\d+) 条字幕$/.exec(text);
    if (match) return `Will affect ${match[1]} subtitles`;
    match = /^已(裁短|移除|解绑) (\d+) 条副字幕$/.exec(text);
    if (match) {
      const action = { 裁短: 'Shortened', 移除: 'Removed', 解绑: 'Unbound' }[match[1]];
      return `${action} ${match[2]} secondary subtitle${match[2] === '1' ? '' : 's'}`;
    }
    match = /^(已对齐到主字幕范围|副字幕发生冲突，已)(?:，)?(?:挤压\s*(\d+)\s*条副字幕)?(?:，删除\s*(\d+)\s*条副字幕)?(并解除绑定)?$/.exec(text);
    if (match && (match[2] || match[3])) {
      const parts = [];
      if (match[2]) parts.push(`squeezed ${match[2]} secondary subtitle${match[2] === '1' ? '' : 's'}`);
      if (match[3]) parts.push(`deleted ${match[3]} secondary subtitle${match[3] === '1' ? '' : 's'}`);
      if (match[4]) parts.push('and removed their bindings');
      return `${match[1] === '已对齐到主字幕范围' ? 'Aligned to the main subtitle range' : 'Secondary subtitle conflict resolved'}: ${parts.join(', ')}`;
    }
    if (text === '副字幕已随主字幕联动调整') return 'Secondary subtitle followed the main subtitle';
    match = /^已交换主副字幕：主轨\s+(\d+)\s+条，副轨\s+(\d+)\s+条$/.exec(text);
    if (match) return `Swapped main and secondary subtitles: ${match[1]} main, ${match[2]} secondary`;
    // 合并连接设置旁的主字幕类型提示与切换按钮 title（目标类型语言说明）
    match = /^当前字幕为「(.+)」(?:（(.+)）)?$/.exec(text);
    if (match) {
      const mode = translateText(match[1], EN);
      const example = match[2] ? translateText(match[2], EN) : '';
      return `Current subtitle: ${mode}${example ? ` (${example})` : ''}`;
    }
    match = /^切换为(单词型|字符型)$/.exec(text);
    if (match) return `Switch to ${translateText(match[1], EN)}`;
    // 颜色过滤行 title：该颜色的字幕共 N 条；点击条目只显示此颜色，勾选可多选
    match = /^该颜色的字幕共\s*(\d+)\s*条；点击条目只显示此颜色，勾选可多选$/.exec(text);
    if (match) {
      return `This color has ${match[1]} subtitles; click a row to show only that color, check boxes to select multiple`;
    }
    // flashHint：已拼接/合并字幕：吸附 2 处间隔，吸收 1 条短字幕
    match = /^(已拼接\/合并字幕|已拼合字幕)：(.+)$/.exec(text);
    if (match) {
      const parts = match[2].split('，').map((part) => {
        let inner = /^(吸附|拼合|拼接)\s*(\d+)\s*处间隔$/.exec(part);
        if (inner) return `snapped ${inner[2]} intervals`;
        inner = /^吸收\s*(\d+)\s*条短字幕$/.exec(part);
        if (inner) return `absorbed ${inner[1]} short subtitles`;
        return translateMergeImpact(part);
      });
      return `${'Join / merge subtitles'}: ${parts.join(', ')}`;
    }
    match = /^已自动修复\s*(\d+)\s*处异常时间码(（保底 100ms）)?$/.exec(text);
    if (match) return `Auto-repaired ${match[1]} timing ${match[1] === '1' ? 'issue' : 'issues'}${match[2] ? ' (100 ms fallback)' : ''}`;
    // flashHint：已自动修复 2 处 0 长时间码（保底 100ms）
    match = /^已自动修复\s*(\d+)\s*处\s*0\s*长时间码（保底\s*100ms）$/.exec(text);
    if (match) return `Auto-repaired ${match[1]} zero-length timings (100 ms minimum)`;
    match = /^已新增第\s*(\d+)\s*条字幕$/.exec(text);
    if (match) return `Created subtitle ${match[1]}`;
    match = /^已新增第\s*(\d+)\s*条叠加字幕$/.exec(text);
    if (match) return `Created overlay subtitle ${match[1]}`;
    match = /^已将关联字幕统一设为「(.+)」$/.exec(text);
    if (match) return `All linked subtitles set to ${translateText(match[1])}`;
    match = /^已将字幕设为「(.+)」$/.exec(text);
    if (match) return `Subtitle set to ${translateText(match[1])}`;
    if (text === '无法连接本地编辑器服务器。是否改为导出工程文件，以免丢失改动？') {
      return 'The local editor server is unavailable. Export the project file instead so your changes are not lost?';
    }
    if (text === '服务器未连接；工程已另存为工程文件，请重新启动本地编辑器后继续') {
      return 'The server is disconnected. The project was saved as a project file; restart the local editor to continue.';
    }
    if (text === '另存为到当前工程目录（仅文件名）：') {
      return 'Save as in the current project folder (filename only):';
    }
    if (text === '当前有未保存的改动，是否确定打开最近工程？将丢失未保存内容。') {
      return 'This project has unsaved changes. Open the recent project and discard them?';
    }
    // 表情包导出灰显拦截 flashHint：当前模式不可用：<原因>
    match = /^当前模式不可用：(.+)$/.exec(text);
    if (match) return `Unavailable in the current mode: ${translateText(match[1], EN)}`;
    // === 编辑器 AI 辅助（editor/ai/*.js）动态消息 ===
    // 设置 / 模型 / 任务 HTTP 失败：<操作>失败（HTTP N）
    match = /^((?:读取|保存) AI 设置|拉取模型列表|获取任务状态|提交 AI 任务)失败（HTTP (\d+)）$/.exec(text);
    if (match) {
      const prefix = {
        '读取 AI 设置': 'Failed to read AI settings',
        '保存 AI 设置': 'Failed to save AI settings',
        '拉取模型列表': 'Failed to fetch the model list',
        '获取任务状态': 'Failed to get the task status',
        '提交 AI 任务': 'Failed to submit the AI task',
      }[match[1]] || match[1];
      return `${prefix} (HTTP ${match[2]})`;
    }
    match = /^已保存：(.+)$/.exec(text);
    if (match) return `Saved: ${match[1]}`;
    match = /^无法获取 AI 任务状态：(.+)$/.exec(text);
    if (match) return `Could not get the AI task status: ${translateText(match[1], EN)}`;
    match = /^取消失败：(.+)$/.exec(text);
    if (match) return `Cancel failed: ${translateText(match[1], EN)}`;
    // 进度浮条：<任务名> · <stage>；stage 文案本身在 EN_TEXT / 下方映射
    match = /^(.+?) · (正在提交…|排队中…|启动中…|连接供应商…|等待供应商响应…|结果已生成，等待结束字幕编辑…|正在应用结果…|处理中…|完成|已取消)$/.exec(text);
    if (match) return `${translateText(match[1], EN)} · ${translateText(match[2], EN)}`;
    match = /^(.+?) · 对齐中 (\d+)\/(\d+)$/.exec(text);
    if (match) return `${translateText(match[1], EN)} · aligning ${match[2]}/${match[3]}`;
    match = /^(.+?) · loading_model$/.exec(text);
    if (match) return `${translateText(match[1], EN)} · loading model`;
    // 测试连接 / 拉取模型的状态行
    match = /^正在用 (.+) 测试连接…$/.exec(text);
    if (match) return `Testing connection with ${translateText(match[1], EN)}…`;
    match = /^连接成功：(.+)$/.exec(text);
    if (match) return `Connected: ${translateText(match[1], EN)}`;
    match = /^已拉取 (\d+) 个模型，输入模型时可从下拉列表选择。$/.exec(text);
    if (match) return `Fetched ${match[1]} models; pick one from the dropdown when entering a model.`;
    match = /^(\d+) 条字幕的字词时间码文字未随文本更新，请按需检查$/.exec(text);
    if (match) return `Word timing text on ${match[1]} cues was not updated with the text; review if needed`;
    // 写回成功提示：<任务名>已更新 N 条字幕（<备注>）
    match = /^(.+?)已更新 (\d+) 条字幕$/.exec(text);
    if (match) return `${translateText(match[1], EN)} updated ${match[2]} cues`;
    match = /^(.+?)已更新 (\d+) 条字幕（(.+)）$/.exec(text);
    if (match) return `${translateText(match[1], EN)} updated ${match[2]} cues (${translateAiNoteGroup(match[3]).trim()})`;
    match = /^已按 AI 建议拆分 (\d+) 条字幕$/.exec(text);
    if (match) return `Split ${match[1]} cues by AI suggestion`;
    match = /^已按 AI 建议拆分 (\d+) 条字幕（(.+)）$/.exec(text);
    if (match) return `Split ${match[1]} cues by AI suggestion (${translateAiNoteGroup(match[2]).trim()})`;
    match = /^已为 (\d+) 条字幕写入字词时间码$/.exec(text);
    if (match) return `Wrote word timing for ${match[1]} cues`;
    match = /^已为 (\d+) 条字幕写入字词时间码（(.+)）$/.exec(text);
    if (match) return `Wrote word timing for ${match[1]} cues (${translateAiNoteGroup(match[2]).trim()})`;
    match = /^合并已完成；AI 润色未应用（(模型未返回结果|字幕已被修改)，可撤销合并）$/.exec(text);
    if (match) {
      return `Merge complete; AI polish not applied (${translateText(match[1], EN)}; the merge can be undone)`;
    }
    // <任务名>：<主体分段[；、]｜无变更>[（<备注>）][；已自动开启双语字幕]
    match = /^(AI 加粗关键词|AI 翻译为副字幕|AI Emoji 点缀|AI 文本任务|AI 拆分建议|时间码→字词)：(.+)$/.exec(text);
    if (match) {
      let body = match[2];
      let autoEnabled = '';
      if (body.endsWith('；已自动开启双语字幕')) {
        autoEnabled = '; bilingual subtitles were enabled automatically';
        body = body.slice(0, -'；已自动开启双语字幕'.length);
      }
      return `${translateText(match[1], EN)}: ${translateAiNoteGroup(body)}${autoEnabled}`;
    }
    // 备注分段（整行不会独立出现，供上方规则逐段递归调用）
    match = /^(\d+) 条已符合目标$/.exec(text);
    if (match) return `${match[1]} already match the target`;
    match = /^(\d+) 条在任务期间被修改，已跳过$/.exec(text);
    if (match) return `${match[1]} changed during the task and were skipped`;
    match = /^(\d+) 条期间被修改已跳过$/.exec(text);
    if (match) return `${match[1]} changed during the task and were skipped`;
    match = /^(\d+) 条模型未返回结果$/.exec(text);
    if (match) return `${match[1]} had no model result`;
    match = /^(\d+) 条模型未返回$/.exec(text);
    if (match) return `${match[1]} had no model result`;
    match = /^(\d+) 条副字幕已是该译文$/.exec(text);
    if (match) return `${match[1]} secondary cues already carry this translation`;
    match = /^(\d+) 条已是该译文$/.exec(text);
    if (match) return `${match[1]} already carry this translation`;
    match = /^(\d+) 条副字幕在任务期间被修改，已跳过$/.exec(text);
    if (match) return `${match[1]} secondary cues changed during the task and were skipped`;
    match = /^(\d+) 条绑定多条副字幕，已跳过$/.exec(text);
    if (match) return `${match[1]} bound to multiple secondary cues and were skipped`;
    match = /^(\d+) 条对齐失败$/.exec(text);
    if (match) return `${match[1]} failed to align`;
    match = /^(\d+) 条断点不可用$/.exec(text);
    if (match) return `${match[1]} had an unusable break point`;
    match = /^(\d+) 条结果修改了原文或格式不符，已跳过$/.exec(text);
    if (match) return `${match[1]} changed the original or had an invalid format and were skipped`;
    match = /^(\d+) 条已绑定副字幕，请逐条联动拆分$/.exec(text);
    if (match) return `${match[1]} have bound secondary subtitles; split them one at a time`;
    match = /^更新 (\d+) 条$/.exec(text);
    if (match) return `Updated ${match[1]}`;
    match = /^新建 (\d+) 条$/.exec(text);
    if (match) return `Created ${match[1]}`;
    match = /^没有需要更新的字幕$/.exec(text);
    if (match) return 'No subtitles need updating';
    match = /^没有需要处理的字幕$/.exec(text);
    if (match) return 'No subtitles to process';
    return text;
  }

  function validateTranslationKeys(keys) {
    const values = Array.from(keys, (key) => String(key));
    return {
      zh: values.filter((key) => !(key in EN_TEXT) && !(key in EN_ATTR)),
      en: values.filter((key) => translateText(key, EN) === key),
    };
  }

  function translateTextNode(node) {
    // Chinese is the UI source language. New nodes only need a write for
    // platform modifier labels. Capture their source when first translating.
    if (!textOriginals.has(node)) {
      if (language === ZH && !node.nodeValue.includes('{')) return;
      // Clock labels and cue numbers are identical in both UI languages.
      if (/^\s*\d[\d:.]*(?:\s*→\s*[\d:.]+)?\s*$/.test(node.nodeValue)) return;
    }
    const parent = node.parentElement;
    if (!parent || parent.closest(SKIP_SELECTOR)) return;
    if (!textOriginals.has(node)) textOriginals.set(node, node.nodeValue);
    const original = textOriginals.get(node);
    const leading = original.match(/^\s*/)?.[0] || '';
    const trailing = original.match(/\s*$/)?.[0] || '';
    const core = original.trim();
    if (core) {
      const next = leading + translateText(core) + trailing;
      // Even assigning the same value can reset a live text selection.
      if (node.nodeValue !== next) node.nodeValue = next;
    }
  }

  function translateAttributes(element) {
    if (element.matches?.('[data-marker-project-reason]')) return;
    // The preview containers have a UI label; their descendants contain project text.
    const previewLabel = element.matches?.('#overlay, #sticker-overlay-layer');
    if (!previewLabel && element.closest?.(ATTRIBUTE_SKIP_SELECTOR)) return;
    if (!attributeOriginals.has(element)) attributeOriginals.set(element, {});
    const originals = attributeOriginals.get(element);
    // data-title 是共享 tooltip 的转存属性：语言切换时气泡文本需同步跟随。
    ['title', 'placeholder', 'aria-label', 'data-title'].forEach((name) => {
      if (previewLabel && name !== 'aria-label') return;
      if (!element.hasAttribute?.(name)) return;
      const current = element.getAttribute(name);
      if (!(name in originals)) {
        originals[name] = current;
      } else {
        const original = originals[name];
        const translated = translateText(original, EN);
        if (current !== original && current !== translated && current !== translateText(original, ZH)) {
          originals[name] = current;
        }
      }
      const original = originals[name];
      const next = translateText(original);
      if (current !== next) element.setAttribute(name, next);
    });
  }

  function translateTree(root) {
    if (!root) return;
    if (root.nodeType === Node.TEXT_NODE) {
      translateTextNode(root);
      return;
    }
    if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_NODE) return;
    const selector = '[title], [placeholder], [aria-label], [data-title]';
    if (root.nodeType === Node.ELEMENT_NODE && root.matches(selector)) translateAttributes(root);
    root.querySelectorAll(selector).forEach(translateAttributes);
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) translateTextNode(node);
  }

  function refreshToggle() {
    const button = document.getElementById('language-toggle');
    if (!button) return;
    button.textContent = language === ZH ? '🌐English' : '🌐中文';
    const hint = language === ZH ? 'Switch to English' : '切换为中文';
    button.title = hint;
    button.setAttribute('aria-label', hint);
  }

  function applyLanguage(nextLanguage, persist = true) {
    language = normalizeLanguage(nextLanguage);
    if (persist) {
      persistLanguage(language);
    }
    document.documentElement.lang = language === EN ? 'en' : 'zh-CN';
    translateTree(document.body);
    refreshToggle();
    document.dispatchEvent(new CustomEvent('mawe:languagechange', { detail: { language } }));
  }

  function start() {
    applyLanguage(language, false);
    document.getElementById('language-toggle')?.addEventListener('click', () => {
      applyLanguage(language === ZH ? EN : ZH);
    });
    const observer = new MutationObserver((records) => {
      records.forEach((record) => {
        record.addedNodes.forEach(translateTree);
        if (record.type === 'attributes') translateAttributes(record.target);
      });
    });
    observer.observe(document.body, {
      childList: true, subtree: true, attributes: true,
      attributeFilter: ['title', 'placeholder', 'aria-label', 'data-title'],
    });
  }

  MAWE_I18N = {
    get language() { return language; },
    applyLanguage,
    exportTag,
    start,
    translateText,
    validateTranslationKeys,
  };

  if (typeof document === 'undefined') return;
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }
}
