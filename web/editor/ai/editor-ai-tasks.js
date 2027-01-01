// AI 后台任务：提交、轮询与进度浮条。
// 后端（serve.py /api/ai/task* + maw.editor_ai.AiTaskManager）维护
// queued → running → done/error/cancelled 状态机；前端提交后立即拿到
// queued 快照，700ms 轮询 /api/ai/tasks 刷新进度，done 后把 result 交给
// 调用方。同一时刻只跟踪一个任务，重复提交直接拒绝，避免进度 UI 混淆。
import { MaweBoot } from '../boot/editor-boot.js';
import { MaweHost } from '../boot/editor-host.js';
import { MaweProjectMediaInputs } from '../io/editor-project-media-inputs.js';
import { MaweContextMenus } from '../ui/editor-context-menus.js';
import { MaweDom } from '../ui/editor-dom.js';
import { MaweHint } from '../ui/editor-hint.js';
import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { MaweAiPreview } from './editor-ai-preview.js';
import { hasAiReview } from './editor-ai-review.js';
import { MaweAiSettings } from './editor-ai-settings.js';
import { MaweAiStructureTasks } from './editor-ai-structure-tasks.js';
import { MaweAiTextTasks } from './editor-ai-text-tasks.js';
import { projectAiContext } from './editor-project-context.js';
import { personalRevisions } from './editor-personal.js';
import { taskHotwordScope } from './editor-hotwords.js';
import { MaweAi } from './editor-wiring-ai.js';

export let MaweAiTasks;

export function initMaweAiTasks() {



  const TASK_URL = '/api/ai/task';
  const TASK_CANCEL_URL = '/api/ai/task/cancel';
  const TASKS_URL = '/api/ai/tasks';
  const POLL_INTERVAL_MS = 700;
  const POLL_TIMEOUT_MS = 10000;
  const POLL_RETRY_DELAYS_MS = [1000, 2000, 4000];
  const DONE_HIDE_DELAY_MS = 1600;
  const ERROR_HIDE_DELAY_MS = 8000;
  const CANCELLED_HIDE_DELAY_MS = 1600;

  // 后端 stage → 进度条文案；未知 stage 直接展示原文，空 stage 用通用文案。
  function taskName(task) {
    switch (task.kind) {
      case 'ai-combo': return MAWE_I18N.t('ui.ai.lab.combo');
      case 'ai-chat': return MAWE_I18N.t('ui.ai.lab.assistant');
      case 'ai-spoken': return MAWE_I18N.t('ui.ai.spoken.tab');
      case 'asr-range': return MAWE_I18N.t('ui.ai.lab.range');
      case 'ai-proofread': return MAWE_I18N.t('ui.ai.lab.proofread');
      case 'ai-terms': return MAWE_I18N.t('ui.ai.lab.unify');
      case 'ai-instruct': return MAWE_I18N.t('ui.ai.lab.instructions');
      case 'ai-bold': return MAWE_I18N.t('ui.ai.bold.keywords');
      case 'ai-translate': return MAWE_I18N.t('ui.ai.translate.to.secondary.subtitles');
      case 'ai-emoji': return MAWE_I18N.t('ui.ai.emoji.decoration');
      case 'ai-smart-merge': return MAWE_I18N.t('ui.ai.smart.merge.2');
      case 'jev-spacing': return MAWE_I18N.t('ui.ai.jev.task');
      case 'ai-suggest-split': return MAWE_I18N.t('ui.ai.split.suggestion.2');
      case 'ai-timecode-items': return MAWE_I18N.t('ui.timecodes.word.items.2');
      default: return task.label;
    }
  }

  const STAGE_LABELS = Object.freeze({
    submitting: () => MAWE_I18N.t('ui.submitting'),
    cancel_pending: () => MAWE_I18N.t('ui.cancel.requested.waiting.for.submission.confirmation'),
    queued: () => MAWE_I18N.t('ui.queued'),
    starting: () => MAWE_I18N.t('ui.starting'),
    connecting: () => MAWE_I18N.t('ui.connecting.to.provider'),
    extract: () => MAWE_I18N.t('ui.ai.lab.extracting'),
    transcribe: () => MAWE_I18N.t('ui.ai.lab.transcribing'),
    waiting_provider: () => MAWE_I18N.t('ui.waiting.for.provider'),
    waiting_edit: () => MAWE_I18N.t('ui.result.ready.waiting.for.subtitle.editing.to.finish'),
    applying: () => MAWE_I18N.t('ui.applying.result'),
    done: () => MAWE_I18N.t('ui.done.2'),
    cancelled: () => MAWE_I18N.t('editor.agent.record.cancelled'),
  });



  // 当前跟踪的任务：{ id, kind, label, settled, timer, hideTimer, resolve, reject }。
  let active = null;



  const element = (id) => document.getElementById(id);


  function stopTimer() {
    if (active?.timer) clearInterval(active.timer);
    if (active?.timer) active.timer = 0;
  }


  function scheduleHide(delayMs) {
    if (active?.hideTimer) clearTimeout(active.hideTimer);
    if (active) {
      active.hideTimer = setTimeout(hideProgress, delayMs);
    }
  }


  function hideProgress() {
    const box = element('ai-task-progress');
    if (box) {
      box.hidden = true;
      box.classList.remove('is-error');
    }
    const bar = element('ai-task-progress-bar');
    if (bar) bar.setAttribute('value', '0');
    if (active?.hideTimer) {
      clearTimeout(active.hideTimer);
      active.hideTimer = 0;
    }
  }


  // A provider wait has no meaningful percentage. Only show measurable progress.
  function renderTask(task) {
    const box = element('ai-task-progress');
    if (!box || !active) return;
    // Quick merges finish with a toast. Keep cancellation available for slower requests.
    if (active.quickMerge && (active.phase === 'applying' ||
        (active.phase === 'running' && performance.now() < active.showAfter))) return;
    box.hidden = false;
    box.classList.remove('is-error');
    box.classList.remove('is-connection-issue');
    const retry = element('ai-task-progress-retry');
    if (retry) retry.hidden = true;
    const stage = STAGE_LABELS[task.stage]?.() || task.stage || MAWE_I18N.t('ui.working');
    const label = element('ai-task-progress-label');
    const model = element('ai-task-progress-model');
    const name = taskName(active);
    const waiting = ['submitting', 'queued', 'starting', 'connecting', 'waiting_provider'].includes(task.stage);
    if (label) {
      const title = [name, active.model, stage].filter(Boolean).join(' · ');
      const action = active.kind === 'ai-proofread' ? MAWE_I18N.t('ui.ai.lab.assistant.proofreading') : name;
      const summary = waiting || !task.stage ? action : [name, stage].filter(Boolean).join(' · ');
      if (label.textContent !== summary) label.textContent = summary;
      label.title = title;
    }
    if (model && model.textContent !== active.model) model.title = model.textContent = active.model;
    const percentText = element('ai-task-progress-percent');
    const bar = element('ai-task-progress-bar');
    box.classList.toggle('is-finished', task.stage === 'done');
    box.classList.toggle('is-complete', task.stage === 'done');
    const cancel = element('ai-task-progress-cancel');
    if (cancel) {
      const discard = ['waiting_edit', 'applying'].includes(task.stage);
      const translated = discard ? MAWE_I18N.t('ui.discard.the.unapplied.ai.result') : MAWE_I18N.t('ui.cancel.this.ai.task');
      cancel.title = translated;
      cancel.setAttribute('aria-label', translated);
      const caption = (discard ? MAWE_I18N.t('ui.discard') : MAWE_I18N.t('ui.cancel'));
      if (cancel.textContent !== caption) cancel.textContent = caption;
    }
    const batch = active.batchProgress;
    const percent = waiting || ['cancel_pending', 'waiting_edit', 'applying'].includes(task.stage)
      ? NaN : Number(task.percent);
    const counting = batch && task.stage !== 'done';
    const value = counting ? 100 * batch.completed / batch.total : Math.min(100, percent);
    const measured = counting || (Number.isFinite(percent) && percent > 0);
    const caption = counting ? batch.completed + ' / ' + batch.total : measured ? String(value) + '%' : '';
    if (percentText && percentText.textContent !== caption) percentText.textContent = caption;
    if (measured) bar?.setAttribute('value', String(value));
    else bar?.removeAttribute('value');
  }


  function showError(message) {
    const box = element('ai-task-progress');
    if (!box) return;
    box.hidden = false;
    box.classList.remove('is-connection-issue');
    box.classList.add('is-error', 'is-finished');
    box.classList.remove('is-complete');
    const retry = element('ai-task-progress-retry');
    if (retry) retry.hidden = true;
    const label = element('ai-task-progress-label');
    if (label) label.title = label.textContent = message;
    const percentText = element('ai-task-progress-percent');
    if (percentText) percentText.textContent = '';
    const bar = element('ai-task-progress-bar');
    if (bar) bar.setAttribute('value', '0');
    scheduleHide(ERROR_HIDE_DELAY_MS);
  }


  function settle() {
    stopTimer();
    if (active) {
      if (active.retryTimer) clearTimeout(active.retryTimer);
      active.retryTimer = 0;
      active.settled = true;
    }
  }


  function fail(message) {
    const reject = active?.reject;
    settle();
    showError(message);
    reject?.(new Error(message));
  }


  async function succeed(task) {
    const current = active;
    if (!current || current.settled || current.phase !== 'running') return;
    stopTimer();
    if (current.beforeComplete) {
      current.phase = 'applying';
      renderTask({ ...task, stage: 'applying', percent: 0 });
      try {
        const ready = await current.beforeComplete(
          () => active === current && !current.settled,
          task.result || {},
          () => {
            if (active !== current || current.settled) return;
            current.phase = 'waiting_edit';
            renderTask({ ...task, stage: 'waiting_edit', percent: 0 });
          },
        );
        if (active !== current || current.settled) return;
        if (!ready) { fail('工程或媒体已切换，已丢弃本次 AI 结果'); return; }
      } catch (error) {
        if (active === current && !current.settled) fail(error?.message || String(error));
        return;
      }
    }
    if (active !== current || current.settled) return;
    const resolve = current.resolve;
    settle();
    if (current.quickMerge) hideProgress();
    else {
      renderTask({ ...task, stage: 'done', percent: 100 });
      scheduleHide(DONE_HIDE_DELAY_MS);
    }
    resolve?.(task.result || {});
  }


  function markCancelled() {
    const reject = active?.reject;
    settle();
    const box = element('ai-task-progress');
    if (box) { box.classList.remove('is-error'); box.classList.remove('is-connection-issue'); }
    const retry = element('ai-task-progress-retry');
    if (retry) retry.hidden = true;
    const label = element('ai-task-progress-label');
    box?.classList.add('is-finished');
    if (label && active) label.title = label.textContent = taskName(active) + ' · ' + MAWE_I18N.t('ui.cancelled');
    const percentText = element('ai-task-progress-percent');
    if (percentText) percentText.textContent = '';
    scheduleHide(CANCELLED_HIDE_DELAY_MS);
    reject?.(new Error('AI 任务已取消'));
  }



  async function pollOnce(taskId, signal) {
    const response = await MaweHost.server.fetch(TASKS_URL, { cache: 'no-store', signal });
    const body = await response.json();
    if (!response.ok || !body?.ok) {
      throw new Error(MAWE_I18N.feedback(body) || `获取任务状态失败（HTTP ${response.status}）`);
    }
    return (Array.isArray(body.tasks) ? body.tasks : []).find((task) => task.id === taskId) || null;
  }


  async function tick() {
    const current = active;
    if (!current || current.settled || !current.id || current.phase !== 'running' || current.inFlight) return;
    const version = current.pollVersion;
    const controller = new AbortController();
    const flight = { controller };
    current.inFlight = flight;
    let timeout = 0;
    let task = null;
    try {
      task = await Promise.race([
        pollOnce(current.id, controller.signal),
        new Promise((_, reject) => {
          timeout = setTimeout(() => { controller.abort(); reject(new Error('进度查询超时')); }, POLL_TIMEOUT_MS);
        }),
      ]);
    } catch (error) {
      // await 期间任务可能已切换或终结：迟到的旧响应直接作废（#6）。
      if (active !== current || current.settled || current.phase !== 'running' || current.pollVersion !== version) return;
      stopTimer();
      current.pollVersion += 1;
      if (current.retryCount >= POLL_RETRY_DELAYS_MS.length) {
        current.phase = 'disconnected';
        renderConnectionState(current);
        return;
      }
      const delay = POLL_RETRY_DELAYS_MS[current.retryCount];
      current.retryCount += 1;
      current.phase = 'retrying';
      renderConnectionState(current);
      current.retryTimer = setTimeout(() => {
        if (active !== current || current.settled || current.phase !== 'retrying') return;
        current.retryTimer = 0;
        current.phase = 'running';
        void tick();
      }, delay);
      return;
    } finally {
      if (timeout) clearTimeout(timeout);
      if (current.inFlight === flight) current.inFlight = null;
    }
    if (active !== current || current.settled || current.phase !== 'running' || current.pollVersion !== version) return;
    current.retryCount = 0;
    if (!task) {
      fail('AI 任务不存在或已过期');
      return;
    }
    if (current.onParts && task.result?.parts) {
      try { current.onParts(task.result.parts); }
      catch (error) {
        if (!['done', 'error', 'cancelled'].includes(task.status)) requestCancellation(current.id).catch(() => {});
        fail(error.message);
        return;
      }
    }
    if (task.status === 'done') succeed(task);
    else if (task.status === 'error') fail(MAWE_I18N.feedback(task) || 'AI 任务失败');
    else if (task.status === 'cancelled') markCancelled();
    else {
      renderTask(task);
      if (!current.timer) current.timer = setInterval(() => { tick(); }, POLL_INTERVAL_MS);
    }
  }

  function renderConnectionState(current, cancellationFailed = false) {
    current.cancellationFailed = cancellationFailed;
    const box = element('ai-task-progress');
    if (box) {
      box.hidden = false;
      box.classList.add('is-connection-issue');
      box.classList.toggle('is-error', current.phase === 'disconnected');
    }
    const label = element('ai-task-progress-label');
    if (label) {
      const detail = cancellationFailed
        ? MAWE_I18N.t('ui.cancel.failed.reconnect.to.check.the.task')
        : current.phase === 'retrying'
          ? MAWE_I18N.t('ui.connection.lost.retrying.0.3', current.retryCount)
          : MAWE_I18N.t('ui.connection.not.restored.please.take.over');
      const taskLabel = taskName(current);
      label.title = label.textContent = `${taskLabel} · ${detail}`;
    }
    element('ai-task-progress-bar')?.removeAttribute('value');
    const percent = element('ai-task-progress-percent');
    if (percent) percent.textContent = '';
    const retry = element('ai-task-progress-retry');
    if (retry) {
      retry.hidden = current.phase !== 'disconnected';
      retry.textContent = MAWE_I18N.t('ui.reconnect');
    }
  }

  function retryCurrent() {
    const current = active;
    if (!current || current.settled || current.phase !== 'disconnected') return;
    current.retryCount = 0;
    current.cancellationFailed = false;
    current.phase = 'running';
    renderTask({ stage: 'connecting', percent: 0 });
    void tick();
  }


  async function requestCancellation(id) {
    const controller = new AbortController();
    let timeout = 0;
    try {
      await Promise.race([
        (async () => {
          const response = await MaweHost.server.fetch(TASK_CANCEL_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ requestToken: MaweBoot.SERVER_CONFIG.requestToken, id }),
            signal: controller.signal,
          });
          const body = await response.json().catch(() => null);
          if (!response.ok || !body?.ok) throw new Error(MAWE_I18N.feedback(body) || '取消 AI 任务失败');
        })(),
        new Promise((_, reject) => {
          timeout = setTimeout(() => { controller.abort(); reject(new Error('取消请求超时')); }, POLL_TIMEOUT_MS);
        }),
      ]);
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }

  function cancelCurrent() {
    const current = active;
    if (!current || current.settled) return Promise.resolve();
    if (!current.id) {
      // Keep ownership until the late task ID can be cancelled on the server.
      current.cancelRequested = true;
      renderTask({ stage: 'cancel_pending', percent: 0 });
      return Promise.resolve();
    }
    if (current.phase === 'applying' || current.phase === 'waiting_edit') {
      markCancelled();
      return Promise.resolve();
    }
    if (current.phase === 'cancelling') return Promise.resolve();
    stopTimer();
    current.inFlight?.controller.abort();
    current.inFlight = null;
    if (current.retryTimer) clearTimeout(current.retryTimer);
    current.retryTimer = 0;
    current.pollVersion += 1;
    current.phase = 'cancelling';
    return requestCancellation(current.id).then(() => {
      if (active === current && !current.settled) markCancelled();
    }).catch(() => {
      if (active !== current || current.settled) return;
      current.phase = 'disconnected';
      renderConnectionState(current, true);
    });
  }



  /**
   * 提交一个 AI 后台任务并跟踪进度。
   * @param {string} kind 后端 TASK_RUNNERS 注册的任务类型
   * @param {Record<string, unknown>} payload 任务负载（仅提交时发送，不回传）
   * @param {string} label 进度浮条标题
   * @returns {Promise<Record<string, unknown>>} resolve 为任务 result
   */
  function begin(kind, payload = {}, label = 'AI 任务', { beforeComplete = null, includeContext = true, batchProgress = null, onParts = null } = {}) {
    MaweAiSettings.ensureServerAvailable();
    if (active && !active.settled) {
      return Promise.reject(new Error(MAWE_I18N.t('ui.an.ai.task.is.already.running.wait.for.it')));
    }
    if (kind !== 'ai-chat' && (MaweAiPreview?.hasPending() || hasAiReview())) {
      return Promise.reject(new Error('请先处理或丢弃已有的 AI 建议'));
    }
    if (includeContext && kind.startsWith('ai-') && !['ai-timecode-items', 'ai-chat', 'ai-memory'].includes(kind) && MaweBoot.DATA?.ai_context) {
      const context = projectAiContext();
      if (context) payload = { ...payload, projectContext: context };
    }
    hideProgress();
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    active = { id: '', kind, label, batchProgress, onParts, model: '', settled: false, timer: 0, retryTimer: 0, hideTimer: 0, resolve, reject, beforeComplete,
      quickMerge: kind === 'jev-spacing' && payload.automatic, showAfter: performance.now() + 500,
      phase: 'running', retryCount: 0, pollVersion: 0 };
    const current = active;
    renderTask({ stage: 'submitting', percent: 0 });
    async function submit() {
      if (kind === 'jev-spacing') {
        const settings = await MaweAiSettings.fetchSettings({ force: true });
        if (current.cancelRequested) { markCancelled(); return; }
        if ((payload.automatic && (!MaweAiSettings.aiEnabled() || !settings?.jev?.autoSpacing)) ||
            !(settings?.jev?.ready ?? settings?.jev?.hasApiKey) ||
            settings.jev.baseUrl !== payload.expectedBaseUrl || settings.jev.reasoningMode !== payload.expectedReasoningMode ||
            settings.jev.model !== payload.expectedModel ||
            (settings.jev.provider || 'typesafe') !== payload.expectedProvider ||
            (payload.expectedProvider === 'bailian' && settings.jev.bailianHost !== payload.expectedHost)) {
          throw new Error(MAWE_I18N.t('ui.ai.jev.changed'));
        }
        current.model = MaweAiSettings.decisionLabel(settings.jev);
        renderTask({ stage: 'submitting', percent: 0 });
      }
      if (kind.startsWith('ai-') && kind !== 'ai-timecode-items') {
        const purpose = kind === 'ai-chat' ? 'chat' : kind === 'ai-memory' ? 'memory' : 'edit';
        const previous = MaweAiSettings.selectedProvider(undefined, purpose);
        const settings = await MaweAiSettings.fetchSettings({ force: true });
        if (current.cancelRequested) { markCancelled(); return; }
        const item = MaweAiSettings.selectedProvider(settings, purpose);
        const model = item && MaweAiSettings.modelLabel(item);
        if (!model) throw new Error(MAWE_I18N.t('ui.ai.lab.check.settings'));
        if (previous && (previous.id !== item.id || previous.model !== item.model || previous.baseUrl !== item.baseUrl ||
            previous.reasoningMode !== item.reasoningMode)) {
          throw new Error(MAWE_I18N.t('ui.ai.settings.changed') + ' ' + model);
        }
        current.model = model;
        renderTask({ stage: 'submitting', percent: 0 });
        payload = { ...payload, providerId: item.id, expectedModel: item.model, expectedBaseUrl: item.baseUrl,
          expectedReasoningMode: item.reasoningMode };
        const revisions = kind === 'ai-memory' ? {} : personalRevisions(item);
        if (Object.keys(revisions).length) payload.personalRevisions = revisions;
        if (revisions.hotwords) payload.hotwordScope = taskHotwordScope(item);
      }
      const response = await MaweHost.server.fetch(TASK_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestToken: MaweBoot.SERVER_CONFIG.requestToken, kind, payload }),
      });
      const body = await response.json();
      if (!response.ok || !body?.ok || !body?.task?.id) {
        throw new Error(MAWE_I18N.feedback(body) || `提交 AI 任务失败（HTTP ${response.status}）`);
      }
      if (active !== current || current.settled) return;
      current.id = body.task.id;
      if (current.cancelRequested) {
        // Reuse the recoverable cancellation path, including network errors/timeouts.
        await cancelCurrent();
        return;
      }
      renderTask(body.task);
      current.timer = setInterval(() => { tick(); }, kind === 'jev-spacing' ? 150 : POLL_INTERVAL_MS);
    }
    submit().catch((error) => {
      if (active !== current || current.settled) return;
      const message = error?.message || String(error);
      if (!current.id) {
        // 提交阶段失败：没有可跟踪的任务，直接收起浮条并拒绝。
        settle();
        hideProgress();
        reject?.(new Error(message));
        return;
      }
      fail(message);
    });
    return promise;
  }



  // 右键菜单「AI 处理」子菜单。targets 是选中的字幕下标；文本任务在
  // MaweAiTextTasks 内构建快照并回写，这里只负责入口与可用性标注。
  function appendContextMenu(container, targets = []) {
    const { wrapper, list } = MaweContextMenus.createContextSubmenu('AI 处理', 'ai-actions');
    const closeMenu = () => MaweDom.ctxmenu.classList.remove('show');
    const addEntry = (label, fn, { disabled = false, hint = '' } = {}) => {
      const entry = document.createElement('button');
      entry.type = 'button';
      entry.className = 'item' + (disabled ? ' disabled' : '');
      const text = document.createElement('span');
      text.textContent = label;
      entry.appendChild(text);
      if (hint) entry.title = hint;
      if (!disabled) {
        entry.addEventListener('click', () => {
          closeMenu();
          fn(targets);
        });
      }
      list.appendChild(entry);
    };
    const addSeparator = () => {
      const separator = document.createElement('div');
      separator.className = 'sep';
      list.appendChild(separator);
    };
    const textTask = (kind) => (selected) => MaweAiTextTasks.runTextTask(kind, selected);
    const hasTargets = targets.length > 0;
    addEntry('AI 助手 小墨同学…', selected => MaweAi.openAssistant(selected), { disabled: !hasTargets });
    addEntry('校对错字…', textTask('ai-proofread'), { disabled: !hasTargets, hint: '核对识别错误、专名和错别字，逐条预览' });
    addEntry('组合处理…', selected => MaweAi.openAssistant(selected, 'combo'), { disabled: !hasTargets });
    addSeparator();
    addEntry('加粗关键词…', textTask('ai-bold'), {
      disabled: !hasTargets,
      hint: 'AI 为每条字幕的核心词添加 ** 强调标记（可撤销）',
    });
    const customTranslation = Boolean(MaweAiTextTasks.customPrompts?.['ai-translate']);
    const suggestedLanguage = hasTargets ? MaweAiTextTasks.translationSuggestion(targets) : 'zh';
    if (customTranslation) {
      addEntry('按自定义提示词翻译…', textTask('ai-translate'), { disabled: !hasTargets, hint: '目标语言由自定义翻译提示词决定' });
    } else {
      const hint = '优先按副轨的中英文语言翻译；否则中日韩译英文，其他译中文。可自定义提示词';
      addEntry(suggestedLanguage === 'zh' ? '译为中文副字幕（建议）' : '译为中文副字幕',
        (selected) => MaweAiTextTasks.runTextTask('ai-translate', selected, { targetLanguage: 'zh' }), { disabled: !hasTargets, hint });
      addEntry(suggestedLanguage === 'en' ? '译为英文副字幕（建议）' : '译为英文副字幕',
        (selected) => MaweAiTextTasks.runTextTask('ai-translate', selected, { targetLanguage: 'en' }), { disabled: !hasTargets, hint });
    }
    addEntry('Emoji 点缀…', textTask('ai-emoji'), {
      disabled: !hasTargets,
      hint: 'AI 为每条字幕开头添加一个贴切的 emoji（可撤销）',
    });
    addSeparator();
    const structure = MaweAiStructureTasks;
    const jev = MaweAiSettings.serverSettings?.jev;
    const adjacent = targets.length === 2 && Math.abs(targets[0] - targets[1]) === 1;
    const destination = jev && [MaweAiSettings.decisionLabel(jev), jev.baseUrl || (jev.provider === 'bailian' && jev.bailianHost)]
      .filter(Boolean).join(' · ');
    addEntry('智能判断合并…', () => structure?.runSmartMerge(targets, true), {
      disabled: !adjacent,
      hint: adjacent && destination
        ? destination + '\n' + MAWE_I18N.t('ui.ai.jev.ask')
        : '请选择相邻两句含文字的主字幕。',
    });
    const timecodeReady = Boolean(MaweBoot.SERVER_CONFIG?.sourceMediaId && !MaweProjectMediaInputs?.currentMediaBlobUrl);
    addEntry('AI 拆分建议…', () => structure?.runSuggestSplit(targets), {
      disabled: !hasTargets,
      hint: '先预览 AI 建议的断句位置，确认后拆分（可撤销）',
    });
    addEntry('AI 智能合并…', () => structure?.runSmartMerge(targets), {
      disabled: targets.length < 2,
      hint: '预览连续字幕合并及润色结果，确认后一次应用（可撤销）',
    });
    addEntry('仅补缺失的字词时间码…', () => structure?.runTimecodeItems(targets, true), {
      disabled: !hasTargets || !timecodeReady || !structure?.missingTimingTargets?.(targets)?.length,
      hint: '用本地对齐模型补齐时间码，跳过已有字词时间码的字幕',
    });
    addEntry('时间码→字词…', () => structure?.runTimecodeItems(targets), {
      disabled: !hasTargets || !timecodeReady,
      hint: timecodeReady
        ? '用本地对齐模型为选中字幕生成字词级时间码'
        : '当前编辑器没有绑定媒体，无法做时间码对齐',
    });
    addSeparator();
    addEntry('AI 提示词设置…', () => {
      MaweAiTextTasks.openPromptsModal();
    });
    addEntry('打开 AI 设置…', () => {
      MaweAi?.openSettings();
    });
    container.appendChild(wrapper);
  }



  function batchLimit() {
    const item = MaweAiSettings.selectedProvider();
    return Math.max(1, Math.min(10, item?.providerParallelism || item?.defaultParallelism || 1));
  }

  async function runWindow(kind, payload, parts, label, completed, total, receive) {
    const sizes = parts.map(part => part.cues.filter(row => !row.contextOnly).length);
    const batchProgress = { completed, total };
    const handled = new Set();
    function onParts(results) {
      for (const [key, result] of Object.entries(results)) {
        const i = Number(key);
        if (!parts[i] || handled.has(i)) continue;
        receive(i, result);
        handled.add(i);
        batchProgress.completed += sizes[i];
      }
    }
    const single = parts.length === 1;
    const result = await begin(kind, { ...payload, ...(single ? parts[0] : { cueBatches: parts }) }, label, {
      includeContext: false, batchProgress: sizes[0] < total ? batchProgress : null, onParts,
    });
    onParts(single ? { 0: result } : result.parts || {});
    if (handled.size !== parts.length) throw new Error(MAWE_I18N.t('ui.ai.scan.partial'));
  }

  MaweAiTasks = Object.freeze({
    batchLimit, runWindow,
    begin,
    cancelCurrent,
    retryCurrent,
    appendContextMenu,
    get active() { return active && !active.settled ? active : null; },
  });
  document.addEventListener('mawe:languagechange', () => {
    if (active && !active.settled && ['retrying', 'disconnected'].includes(active.phase)) {
      renderConnectionState(active, active.cancellationFailed);
    }
  });
}
