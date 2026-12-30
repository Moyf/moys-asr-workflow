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
    let proof = false;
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
                source: "",
                library: { text: "", revision: "1" },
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
              return { ok: true, source: "episode.srt", scope: null };
            case "start":
              return { ok: true };
            case "status":
              return {
                ok: true,
                steps: {},
                busy: false,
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
              proof = true;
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
  await page.locator("#analyze").uncheck();
  await page.locator("#cache").uncheck();
  await page.getByText("本期补充词", { exact: true }).click();
  await page.locator("#words").fill("旧工程词");
  await action("choose");
  await expect(page.locator("#words")).toHaveValue("");
  await expect(page.locator("#analyze")).not.toBeChecked();
  await expect(page.locator("#cache")).not.toBeChecked();
  await page.locator("#profile").selectOption("0");
  await expect(page.locator("#analyze")).not.toBeChecked();
  await expect(page.locator("#cache")).not.toBeChecked();
  await page.locator("#ocr").check();
  await page.locator("#single").check();
  await page.screenshot({ path: info.outputPath("start.png"), fullPage: true });
  await action("start");
  await action("launch");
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
  await action("export");
  await expect(page.locator("#stage")).toContainText("example.mosp");
  expect(await page.evaluate(() => window.calls.at(-1).data.ids)).toEqual(["1"]);
  expect(errors).toEqual([]);
});
