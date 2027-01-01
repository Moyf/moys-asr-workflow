import { test, expect } from "@playwright/test";

test("series review keeps lifetime changes explicit and only exports selected corrections", async ({
  page,
}, info) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    const terms = ["禅院真希", "五条老师", "五条悟", "画面提示"].map((n, i) => ({
      id: i + 1,
      n,
      g: ["ask", "ask", "known", "no"][i],
      t: "人物",
      why: "同音歧义",
      note: "根据原句判断。",
      a: i ? [] : ["真希", "小黑"],
      b: i ? [] : ["珍惜"],
      pic: [],
      asr: [{ start: 12500, choices: { 1: "这里珍惜出场了", 2: "这里真希出场了" } }],
    }));
    let proof = 0;
    let retry = false;
    let source = "";
    window.calls = [];
    window.pywebview = {
      api: {
        call: async (action, data) => {
          window.calls.push({ action, data: structuredClone(data) });
          switch (action) {
            case "info":
              return {
                ok: true,
                media: "episode.mp4",
                source,
                library: { text: "全局词\n[系列]\n人物 | 误写\n[旁支]旁支\n[]\n另一词", revision: "1" },
                model: "Qwen",
                models: ["MOSS"],
                track: 0,
                linked: {},
                providers: [{ id: "test", label: "本地模型", model: "测试", baseUrl: "local" }],
                profiles: [{ title: "系列", asr: "multi", topics: ["系列"], global: false }],
                topics: ["系列"],
                history: [],
                cache: true,
              };
            case "choose":
              source = "episode.srt";
              return { ok: true, source, scope: null };
            case "start":
              source = "episode.mosp";
              return { ok: true };
            case "retryAnalysis":
              retry = true;
              return { ok: true };
            case "status":
              return {
                ok: true,
                steps: {},
                busy: false,
                partial: proof === 1 || !retry,
                warnings: !proof && !retry ? ["字幕术语分析仅完成 1/5 批，已保留通过校验的结果。服务授权失败（HTTP 401），已停止后续请求；请核对密钥或模型权限后重试。"] : [],
                terms,
                source: "episode.mosp",
                changes: proof
                  ? [
                      { id: "1", text: "珍惜出场", after: "真希出场", start: 0 },
                      { id: "2", text: "之后", after: "稍后", start: 5000 },
                    ]
                  : [],
              };
            case "proof":
              proof++;
              return { ok: true };
            case "save":
              return { ok: true, additions: { 系列: ["真希"] }, words: "", library: { revision: "2" } };
            case "export":
              return { ok: true, project: "example.mosp", srt: "example.srt" };
            default:
              return { ok: true };
          }
        },
      },
    };
  });
  await page.goto(new URL("../../web/series/index.html", import.meta.url).href);
  const action = (k) =>
    page
      .locator('[data-act="' + k + '"]:visible')
      .first()
      .click();
  await page.locator("#multi").uncheck();
  await expect(page.locator("#plan")).toHaveText("手动整理 → 确认热词 → 仅保存词表");
  await page.locator("#ocr").check();
  await expect(page.locator("#plan")).toHaveText("画面提取 → 确认热词 → 仅保存词表");
  await action("manage");
  await page.locator("#libraryScope").selectOption(":系列");
  await page.locator("#librarySearch").fill("误写");
  await page.locator("#librarySearch").press("Enter");
  await expect(page.locator("#libraryCount")).toHaveText("1 / 1");
  expect(await page.locator("#library").evaluate((el) => el.value.slice(el.selectionStart, el.selectionEnd)))
    .toBe("人物 | 误写");
  await expect(page.locator("#libraryScope option").filter({ hasText: "全局" })).toHaveText("全局 · 2");
  const gap = await page.evaluate(() => {
    const box = (id) => document.getElementById(id).getBoundingClientRect();
    return [box("librarySearch").left - box("libraryScope").right, box("library").top - box("libraryTools").bottom];
  });
  expect(Math.min(...gap)).toBeGreaterThanOrEqual(8);
  await page.screenshot({ path: info.outputPath("manage.png"), fullPage: true });
  await page.locator("#libraryScope").selectOption(":旁支");
  await page.locator("#librarySearch").fill("旁支");
  await page.locator("#libraryNext").click();
  expect(await page.locator("#library").evaluate((el) => el.value[el.selectionStart - 1])).toBe("]");
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await page.locator("#analyze").uncheck();
  await page.locator("#cache").uncheck();
  await page.getByText("本期补充词", { exact: true }).click();
  await page.locator("#words").fill("旧工程词");
  await action("choose");
  await expect(page.locator("#words")).toHaveValue("");
  await expect(page.locator("#analyze")).not.toBeChecked();
  await expect(page.locator("#cache")).not.toBeChecked();
  await page.locator("#profile").selectOption("0");
  await expect(page.locator("#multi")).not.toBeChecked();
  await expect(page.locator("#analyze")).not.toBeChecked();
  await expect(page.locator("#cache")).not.toBeChecked();
  await page.locator("#ocr").check();
  await page.locator("#multi").check();
  await page.locator("#single").check();
  await expect(page.locator("#sourceSummary")).toContainText("可能再次计费");
  await page.screenshot({ path: info.outputPath("start.png"), fullPage: true });
  for (const name of ["返回", "关闭"]) {
    await action("start");
    await page.getByRole("dialog").getByRole("button", { name, exact: true }).click();
    await expect(page.getByRole("dialog")).not.toBeVisible();
  }
  expect(await page.evaluate(() => window.calls.some((c) => c.action === "start"))).toBe(false);
  await action("start");
  await action("launch");
  await expect(page.locator("#notice")).toContainText("HTTP 401");
  await expect(page.locator("#notice")).toContainText("已停止后续请求");
  await page.screenshot({ path: info.outputPath("retry.png"), fullPage: true });
  const buttonGap = () => page.locator("#modal .foot").evaluate(el =>
    el.lastElementChild.getBoundingClientRect().left - el.firstElementChild.getBoundingClientRect().right);
  expect(await buttonGap()).toBeGreaterThanOrEqual(8);
  await action("retryAnalysis");
  await expect(page.locator("#notice")).toBeHidden();
  expect(await page.evaluate(() => window.calls.filter(c => c.action === "start").length)).toBe(1);
  await expect(page.locator(".candidate")).toHaveCount(2);
  expect(await page.evaluate(() => window.calls.find((c) => c.action === "start").data.options)).toMatchObject({
    asr: "both",
    ocr: true,
    analyze: false,
    cache: false,
  });
  for (const width of [1210, 760]) {
    await page.setViewportSize({ width, height: 800 });
    await page.screenshot({ path: info.outputPath("review-" + width + ".png"), fullPage: true });
    const spacing = await page.evaluate(() => {
      const rect = (k) => document.querySelector(k).getBoundingClientRect();
      return [document.body.scrollWidth, rect('[data-act="accept"]').left - rect('[data-act="later"]').right];
    });
    expect(spacing[0]).toBeLessThanOrEqual(width);
    expect(spacing[1]).toBeGreaterThanOrEqual(8);
  }
  await page.getByText("小黑", { exact: true }).click();
  await action("split");
  await expect(page.locator("#detail h2")).toHaveText("小黑");
  await action("undo");
  await page.locator("#detail .dest").selectOption("topic:系列");
  await action("accept");
  await action("merge");
  await action("submit");
  await action("accept");
  await action("preview");
  await expect(page.locator("#previewRows tbody tr")).toHaveCount(2);
  await action("allRows");
  await page.locator("#batchDest").selectOption("topic:系列");
  await action("assign");
  await page.screenshot({ path: info.outputPath("preview.png") });
  await action("planSave");
  expect(
    await page.evaluate(() => window.calls.filter((c) => c.action === "save").every((c) => c.data.preview)),
  ).toBe(true);
  await action("commit");
  await action("proof");
  await page.locator("[name=change]").first().check();
  expect(await page.locator("#stage [data-act=proof]").evaluate(el =>
    el.nextElementSibling.getBoundingClientRect().left - el.getBoundingClientRect().right)).toBeGreaterThanOrEqual(8);
  await page.screenshot({ path: info.outputPath("partial.png"), fullPage: true });
  await action("proof");
  await expect(page.locator("[name=change]").first()).toBeChecked();
  await expect(page.getByText(/重试未完成批次/)).toHaveCount(0);
  await action("export");
  await expect(page.locator("#stage")).toContainText("example.mosp");
  expect(await page.evaluate(() => window.calls.at(-1).data.ids)).toEqual(["1"]);
  await action("home");
  await expect(page.locator("#single")).not.toBeChecked();
  await expect(page.locator("#multi")).not.toBeChecked();
  await expect(page.locator("#sourceSummary")).toContainText("复用原稿 episode.mosp");
  expect(errors).toEqual([]);
});

test("audio disables OCR and close waits for the latest acknowledged draft", async ({ page }, info) => {
  await page.addInitScript(() => {
    window.drafts = [];
    window.closedByBridge = false;
    window.pywebview = { api: { call: async (action, data) => {
      if (action === "info") return {
        ok: true, media: "episode.wav", video: false, model: "mock", models: [], providers: [],
        topics: [], profiles: [], history: [], linked: {}, library: { text: "", revision: "1" },
      };
      if (action === "status") return {
        ok: true, steps: {}, terms: ["甲", "乙"].map((n, i) => ({
          id: i + 1, g: "ask", n, t: "人物", a: [], b: [], pic: [], asr: [], why: "", note: "",
        })),
      };
      if (action === "draft") {
        window.drafts.push(data);
        if (window.drafts.length === 1) await new Promise(resolve => { window.releaseDraft = resolve; });
        if (window.drafts.length === 2) return { ok: false, detail: "写入失败" };
      }
      if (action === "close") window.closedByBridge = true;
      return { ok: true };
    } } };
  });
  await page.goto(new URL("../../web/series/index.html", import.meta.url).href);
  const action = k => page.locator(`[data-act="${k}"]:visible`).first().click();
  await expect(page.locator("#ocr")).toBeDisabled();
  await expect(page.getByText(/音频没有画面/)).toBeVisible();
  await expect(page.locator("#single")).toBeEnabled();
  await page.screenshot({ path: info.outputPath("audio.png"), fullPage: true });
  await action("start");
  await action("launch");
  await action("accept");
  await page.waitForFunction(() => !!window.releaseDraft);
  await action("accept");
  await page.evaluate(() => { window.closingDraft = window.flushSeriesAndClose(); });
  expect(await page.evaluate(() => window.closedByBridge)).toBe(false);
  await page.evaluate(() => { window.releaseDraft(); return window.closingDraft; });
  expect(await page.evaluate(() => window.drafts.map(d => d.terms.map(t => t.g))))
    .toEqual([["yes", "ask"], ["yes", "yes"]]);
  await expect(page.getByText(/草稿保存失败/)).toBeVisible();
  expect(await page.evaluate(() => window.closedByBridge)).toBe(false);
  await page.evaluate(() => window.flushSeriesAndClose());
  expect(await page.evaluate(() => window.closedByBridge && window.drafts.length === 3)).toBe(true);
});
