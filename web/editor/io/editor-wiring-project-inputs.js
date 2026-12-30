import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { MaweShortcuts } from '../cues/editor-shortcuts.js';
import { editorDialogs } from '../../shared/editor-dialogs.js';
import { MaweDom } from '../ui/editor-dom.js';
import { MaweHint } from '../ui/editor-hint.js';
import { MaweDragDrop } from './editor-drag-drop.js';
import { bindFileInputAction } from './editor-file-input-action.js';
import { MaweMultiImport } from './editor-multi-import.js';
import { MaweProjectLoad } from './editor-project-load.js';
import { MaweProjectMediaInputs } from './editor-project-media-inputs.js';
import { MaweServerSave } from './editor-server-save.js';
export function initMaweProjectInputsWiring() {
// === 打开工程 ===



  // 跟踪 blob URL，便于切换时 revoke 防泄漏






MaweDom.projectMediaLaterButton.addEventListener('click', () => {
  MaweProjectMediaInputs.closeProjectMediaModal(true);
  MaweHint.flashHint(MAWE_I18N.t('ui.you.can.link.the.media.later.using.import.media'), 'invalid');
});

MaweDom.projectMediaModal.addEventListener('click', (event) => {
  if (event.target === MaweDom.projectMediaModal) MaweDom.projectMediaLaterButton.click();
});

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || MaweShortcuts.isNativeDialogOpen() || !MaweDom.projectMediaModal.classList.contains('show')) return;
  event.preventDefault();
  event.stopPropagation();
  MaweDom.projectMediaLaterButton.click();
}, true);











// 新建工程：浏览器原生保存对话框选择位置，页面持有句柄持续写回。
// 不再经过服务器 helper；服务器绑定的旧工程在创建成功后解除保存，避免串写。


// 浏览器自行管理的工程（句柄或下载创建）不能再写回服务器绑定的旧工程文件，
// 便携表情包 OTIO 也随之退回引用原始素材（服务器已不跟踪当前工程）。
















































function newProject() {
  if (MaweServerSave.hasUnsavedProjectChanges()
      && !editorDialogs.confirm(MAWE_I18N.t('ui.there.are.unsaved.changes.create.a.new.project.and'))) return false;
  return MaweProjectLoad.createProjectCheckpoint(MaweProjectLoad.buildBlankProject(), MaweProjectLoad.suggestedProjectName());
}

const pickProjectFile = bindFileInputAction(MaweProjectMediaInputs.openProjectFileInput, e => {
  const file = e.target.files?.[0];
  if (!file || !MaweDragDrop.isJsonFile(file)) {
    MaweHint.flashHint(MAWE_I18N.t('ui.choose.a.mosp.or.json.project.file'), 'invalid');
    return false;
  }
  // The toolbar and command palette share this picker. WebView2 accepts its
  // native File objects through the same bridge as a drag-and-drop operation.
  return MaweMultiImport.openProjectFile(file, { picked: true });
});

const openProject = waitForResult => pickProjectFile(waitForResult, () => !MaweServerSave.hasUnsavedProjectChanges()
  || editorDialogs.confirm(MAWE_I18N.t('ui.open.a.new.project.and.discard.the.current.unsaved')));
document.getElementById('new-project')?.addEventListener('click', newProject);
document.getElementById('open-project')?.addEventListener('click', () => openProject(false));
return { newProject, openProject: () => openProject(true) };
}
