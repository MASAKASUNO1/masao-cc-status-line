import { test } from "node:test";
import assert from "node:assert/strict";
import { sandbox } from "../testlib/run.js";

const model = { display_name: "Claude Opus 4.6" };
const THEMES = ["default", "simple-1", "simple-2", "slave"];

test("effort.level を settings.json より優先し、略称で出す", async (t) => {
  const s = sandbox(t);
  s.write(".claude/settings.json", { effortLevel: "low" });
  for (const theme of THEMES) {
    for (const [level, short] of [["low", "l"], ["medium", "m"], ["high", "h"], ["xhigh", "xh"], ["max", "mx"]]) {
      const out = await s.render(theme, { model, effort: { level } });
      assert.match(out, new RegExp(`Opus4\\.6/${short}(?![a-z])`), `${theme} ${level}`);
    }
  }
});

test("effort が無い時は settings.json を使う", async (t) => {
  const s = sandbox(t);
  s.write(".claude/settings.json", { effortLevel: "xhigh" });
  for (const theme of THEMES) {
    assert.match(await s.render(theme, { model }), /Opus4\.6\/xh(?![a-z])/, theme);
  }
});
