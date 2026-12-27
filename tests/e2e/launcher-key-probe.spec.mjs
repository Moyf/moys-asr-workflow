import { test, expect } from '@playwright/test';
import { completeStaticLauncherDiscovery } from './launcher-ready.mjs';

import { launcherFixtureUrl } from '../helpers/launcher-browser-fixture.mjs';
const launcher = launcherFixtureUrl();

for (const lang of ['zh', 'en']) {
  test('test and save checks the entered ASR settings without leaking service responses (' + lang + ')', async ({ page }, testInfo) => {
    await page.addInitScript(() => sessionStorage.setItem("maw.new-features.launcher.session.v1", "done"));
    await page.setViewportSize({ width: 760, height: 880 });
    await page.goto(launcher);
    await completeStaticLauncherDiscovery(page);
    await page.waitForFunction(() => window.MAWLauncher?.config?.providers?.length);
    const config = await page.evaluate(() => window.MAWLauncher.config);
    await page.addInitScript(({ config, lang }) => {
      window.__probeCalls = [];
      window.__saves = [];
      window.pywebview = { api: new Proxy({}, { get(_, method) {
        if (method === 'then') return;
        if (method === 'get_config') return async () => ({ ...config, guiLang: lang });
        if (method === 'test_and_save_asr_settings') return payload => {
          window.__probeCalls.push(payload);
          return new Promise(resolve => { window.__finishProbe = resolve; });
        };
        if (method === 'save_settings') return async p => { window.__saves.push(p.apiKey); return { ok: true, maskedApiKey: 'manual…mask' }; };
        if (method === 'open_url') return async ({ url }) => { window.__openedDoc = url; return { ok: true }; };
        return async () => ({ ok: true });
      } }) };
    }, { config, lang });
    await page.reload();
    await completeStaticLauncherDiscovery(page);
    await page.locator('#asrConfigure').click();
    await page.locator('#asrProviders [data-provider="qwen"]').click();
    const button = page.locator('#testSaveSettings');
    const feedback = page.locator('#keyProbeFeedback');
    const key = page.locator('#apiKey');
    const save = page.locator('#saveSettings');
    await expect(button).toHaveText(lang === 'zh' ? '测试并保存' : 'Test and save');
    const gap = await button.evaluate(el => el.nextElementSibling.getBoundingClientRect().left - el.getBoundingClientRect().right);
    expect(gap).toBeGreaterThanOrEqual(8);
    await key.fill('');
    await button.click();
    await expect(key).toBeFocused();
    await expect(feedback).toContainText(lang === 'zh' ? '请先输入' : 'Enter the API key');
    expect(await page.evaluate(() => window.__probeCalls.length)).toBe(0);
    await key.fill('sk-fake-candidate');
    for (const [code, message] of [['probe_auth', /无效|rejected/], ['probe_unauthenticated', /401/],
      ['probe_inactive', /未开通|not activated/], ['probe_denied', /拒绝|denied/]]) {
      await button.click();
      await page.evaluate(errorCode => window.__finishProbe({ok:false, errorCode, detail:'SECRET PROVIDER BODY'}), code);
      await expect(feedback).toContainText(message);
      await expect(feedback).not.toContainText(/SECRET PROVIDER BODY|地区|地域|region/i);
      if (code === 'probe_auth') await page.locator('#apiKeyField').screenshot({path:testInfo.outputPath('auth-' + lang + '.png')});
    }
    await page.evaluate(() => { window.__probeCalls = []; });
    await button.click();
    await expect(button).toBeDisabled();
    await expect(save).toBeDisabled();
    expect(await page.evaluate(() => window.__probeCalls)).toEqual([expect.objectContaining({
      providerId: 'qwen', apiKey: 'sk-fake-candidate', modelId: await page.locator('#model').inputValue(),
      region: await page.locator('#region').inputValue(), workspaceId: await page.locator('#workspaceId').inputValue(),
    })]);
    await page.evaluate(() => window.__finishProbe({ ok: false, errorCode: 'probe_balance', detail: 'SECRET PROVIDER BODY', docsUrl: 'https://invalid.example/' }));
    await expect(feedback).toContainText(lang === 'zh' ? '欠费' : 'overdue');
    await expect(page.locator('body')).not.toContainText('SECRET PROVIDER BODY');
    await page.locator('#keyProbeDocs').click();
    expect(await page.evaluate(() => window.__openedDoc)).toBe('https://help.aliyun.com/zh/model-studio/error-code');
    // Changing the UI language cannot silently save the failed candidate.
    await page.locator('#asrModelDone').click();
    await page.locator('#settingsButton').click();
    await page.locator('#interfaceLanguage').selectOption(lang === 'zh' ? 'en' : 'zh');
    await expect(feedback).toContainText(lang === 'zh' ? 'overdue' : '欠费');
    await page.locator('#interfaceLanguage').selectOption(lang);
    await page.locator('#navTranscribe').click();
    await page.locator('#asrConfigure').click();
    expect(await page.evaluate(() => window.__saves)).toEqual([]);
    await page.locator('#apiKeyField').screenshot({ path: testInfo.outputPath('inline-' + lang + '.png') });
    await button.click();
    for (const id of ['apiKey', 'provider', 'model', 'region', 'workspaceId', 'saveDashscopeRegionSettings']) {
      await expect(page.locator('#' + id)).toBeDisabled();
    }
    // A host-driven edit can still arrive independently of the locked local controls.
    await key.evaluate(el => { el.value = 'sk-fake-replacement'; el.dispatchEvent(new Event('input')); });
    await page.evaluate(() => window.__finishProbe({ ok: false, errorCode: 'probe_auth' }));
    await expect(feedback).toBeHidden();
    await button.click();
    await page.evaluate(() => window.__finishProbe({ ok: true, maskedApiKey: 'repl…mask' }));
    await expect(page.locator('#keyProbeText')).toHaveText(lang === 'zh' ? '测试成功，已取得所选模型的上传凭证，密钥已保存。' : 'Test successful. Upload credentials obtained for the selected model; key saved.');
    await expect(page.locator('#keyStatus code')).toHaveText('repl…mask');
    await expect(page.locator('#keyStatus')).toHaveText(lang === 'zh' ? '当前加载密钥： repl…mask' : 'Currently loaded key: repl…mask');
    await page.locator('#asrProviders [data-provider="soniox"]').click();
    await page.locator('#asrProviders [data-provider="qwen"]').click();
    await expect(page.locator('#keyStatus code')).toHaveText('repl…mask');
    expect(await page.evaluate(() => window.__saves)).toEqual([]);
    await page.locator('#asrProviders [data-provider="openai"]').click();
    await page.locator('#openaiBaseUrl').fill('https://openrouter.ai/api/v1');
    await key.fill('sk-provider-fixture');
    await button.click();
    await page.evaluate(() => window.__finishProbe({ ok: true, maskedApiKey: 'open…mask' }));
    await expect(page.locator('#keyProbeText')).toHaveText(lang === 'zh'
      ? '测试成功，OpenRouter 已识别当前 Key，配置已保存。'
      : 'Test successful. OpenRouter recognized this key and settings were saved.');
    await page.locator('#keyProbeDocs').click();
    expect(await page.evaluate(() => new URL(window.__openedDoc).hostname)).toBe('openrouter.ai');
    await page.locator('#openaiBaseUrl').fill('https://api.openai.com/v1');
    for (const provider of ['soniox', 'moss', 'openai', 'doubao']) {
      await page.locator('#asrProviders [data-provider="' + provider + '"]').click();
      if (provider === 'openai') await page.locator('#openaiBaseUrl').fill('https://api.openai.com/v1');
      await expect(button).toBeEnabled();
      await key.fill('sk-provider-fixture');
      await button.click();
      await expect(button).toBeDisabled();
      await page.evaluate(() => window.__finishProbe({ ok: false, errorCode: 'probe_denied', docsUrl: 'https://not-this.invalid/' }));
      if (provider === 'moss') {
        await expect(page.locator('#keyProbeText')).toHaveText(lang === 'zh'
          ? '测试失败，错误码 403 ：可能是密钥无效、权限不足或安全策略拦截。请核对开放平台的 Key、模型权限和安全限制，不要只凭此提示充值。'
          : 'Test failed, error code 403: The key may be invalid, access may be missing, or a security policy may have blocked it. Check your Open Platform key, model permissions and security restrictions; do not add credit based on this message alone.');
      } else await expect(feedback).toContainText(({ soniox: 'Soniox', openai: 'OpenAI', doubao: lang === 'zh' ? '拒绝访问' : 'Access was denied' })[provider]);
      await page.locator('#keyProbeDocs').click();
      expect(await page.evaluate(() => new URL(window.__openedDoc).hostname)).toBe({
        soniox: 'docs.soniox.com', moss: 'platform.moss.cn', openai: 'platform.openai.com', doubao: 'docs.volcengine.com',
      }[provider]);
    }
    const count = await page.evaluate(() => window.__probeCalls.length);
    await button.click();
    await page.evaluate(() => window.__finishProbe({ ok:false, errorCode:'probe_consent' }));
    await expect(page.locator('#batchConfirmMessage')).toContainText(lang === 'zh' ? '可能计费' : 'may charge');
    await page.locator('#batchConfirmNo').click();
    await expect(button).toBeEnabled();
    expect(await page.evaluate(() => window.__probeCalls.length)).toBe(count + 1);
    await button.click();
    await page.evaluate(() => window.__finishProbe({ ok:false, errorCode:'probe_consent' }));
    await page.locator('#batchConfirmModal .modal-backdrop').click({ position: { x: 5, y: 5 } });
    await expect(page.locator('#batchConfirmModal')).toBeHidden();
    await expect(page.locator('#asrModelSheet')).toBeVisible();
    await expect(button).toBeEnabled();
    expect(await page.evaluate(() => window.__probeCalls.length)).toBe(count + 2);
    await button.click();
    await page.evaluate(() => window.__finishProbe({ ok:false, errorCode:'probe_consent' }));
    await page.locator('#batchConfirmYes').click();
    await expect.poll(() => page.evaluate(() => window.__probeCalls.at(-1)?.allowSampleRequest)).toBe(true);
    await page.evaluate(() => window.__finishProbe({ ok:true, maskedApiKey:'sample…mask' }));
    await expect(feedback).toContainText(lang === 'zh' ? '已接受静音样例' : 'accepted the generated sample');
    expect(await page.evaluate(() => window.__saves)).toEqual([]);
    await page.locator('#asrProviders [data-provider="local"]').click();
    await expect(page.locator('#apiKeyField')).toBeHidden();
    await page.locator('#asrProviders [data-provider="openai"]').click();
    await key.fill('sk-manual-fixture');
    await save.click();
    expect(await page.evaluate(() => window.__saves)).toEqual(['sk-manual-fixture']);
  });
}
