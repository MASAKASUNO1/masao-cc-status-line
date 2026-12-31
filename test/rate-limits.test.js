import { test } from "node:test";
import assert from "node:assert/strict";
import { sandbox } from "../testlib/run.js";

for (const theme of ["simple-1", "simple-2", "slave"]) {
  test(`${theme}: 無い枠は 0% ではなく —`, async (t) => {
    const s = sandbox(t);
    const none = await s.render(theme, {});
    assert.match(none, /5h —/);
    assert.match(none, /7d —/);

    const onlySeven = await s.render(theme, { rate_limits: { seven_day: { used_percentage: 8 } } });
    assert.match(onlySeven, /5h —/);
    assert.match(onlySeven, /7d 8%/);

    const onlyFive = await s.render(theme, { rate_limits: { five_hour: { used_percentage: 12 } } });
    assert.match(onlyFive, /5h 12%/);
    assert.match(onlyFive, /7d —/);
  });

  test(`${theme}: 本当に 0 の時は 0%`, async (t) => {
    const s = sandbox(t);
    const out = await s.render(theme, {
      rate_limits: { five_hour: { used_percentage: 0 }, seven_day: { used_percentage: 0 } },
    });
    assert.match(out, /5h 0%/);
    assert.match(out, /7d 0%/);
  });
}

test("壊れた入力でも異常終了しない", async (t) => {
  const s = sandbox(t);
  for (const theme of ["default", "simple-1", "simple-2", "slave"]) {
    for (const input of ["", "not json", "null", "[]", '{"rate_limits":null,"effort":null}', '{"effort":{"level":5}}']) {
      assert.ok(await s.render(theme, input));
    }
  }
});

test("used_percentage が数でなければ、無い枠と同じ扱い", async (t) => {
  const s = sandbox(t);
  for (const bad of ["abc", "12", {}, [], true]) {
    const input = { rate_limits: { five_hour: { used_percentage: bad }, seven_day: { used_percentage: bad } } };
    for (const theme of ["default", "simple-1", "simple-2", "slave"]) {
      const raw = await s.render(theme, input, { raw: true });
      const text = raw.replace(/\x1b\[[0-9;]*m/g, "");
      const mark = theme === "default" ? "-" : "—";
      const label = `${theme} ${JSON.stringify(bad)}`;
      assert.match(text, new RegExp(`5h +${mark}`), label);
      assert.match(text, new RegExp(`7d +${mark}`), label);
      assert.doesNotMatch(raw, /NaN/, label);
    }
  }
});
