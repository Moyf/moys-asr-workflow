import type { Lang } from './home';

export const trialCopy: Record<Lang, {
  title: string; launch: string; standalone: string; back: string; close: string;
  instructions: string; loading: string; unavailable: string; noScript: string;
}> = {
  zh: {
    title: 'MAW 字幕编辑试玩',
    launch: '试玩字幕编辑',
    standalone: '打开大窗口',
    back: '返回官网',
    close: '结束试玩',
    instructions: '第一条字幕收得有点早。向右拖它的边缘，再点播放听听。可以撤销或导出 SRT。样片是合成英语口播，关闭后不保留改动。',
    loading: '正在加载示例工程…',
    unavailable: '示例暂时没加载成功。可以重试，或打开空白在线编辑器。',
    noScript: '试玩需要启用 JavaScript。',
  },
  en: {
    title: 'MAW subtitle editing trial',
    launch: 'Try subtitle editing',
    standalone: 'Open larger editor',
    back: 'Back to the homepage',
    close: 'End trial',
    instructions: 'The first subtitle ends a little early. Drag its right edge, then play it back. You can undo or export an SRT. The clip uses synthetic narration; edits are discarded when you close it.',
    loading: 'Loading the sample project…',
    unavailable: 'The sample could not load. Retry or open the blank online editor.',
    noScript: 'The trial requires JavaScript.',
  },
};
