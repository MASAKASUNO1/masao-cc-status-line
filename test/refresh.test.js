import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { sandbox, settle } from "../testlib/run.js";

const NAMES = ["codexbar", "curl"];
const ageAll = (s, ms) => {
  for (const f of readdirSync(s.cache)) s.age(join(s.cache, f), ms);
};

test("取得に失敗しても 60 秒は起動し直さず、一時ファイルも残さない", async (t) => {
  const s = sandbox(t, { codexbar: "echo partial; exit 1", curl: "echo partial; exit 22" });
  for (let i = 0; i < 5; i++) await s.render("slave");
  await settle();
  for (const name of NAMES) assert.equal(s.launches(name), 1, name);
  assert.deepEqual(s.tmpFiles(), []);

  ageAll(s, 61_000);
  await s.render("slave");
  await settle();
  for (const name of NAMES) assert.equal(s.launches(name), 2, name);
});

test("成功した後も 60 秒は起動し直さない", async (t) => {
  const s = sandbox(t, { codexbar: "echo '[]'", curl: "echo '{}'" });
  await s.render("slave");
  await settle();
  // キャッシュだけ古くしても、前の起動から 60 秒以内なら起動しない
  for (const f of ["cc-statusline-codex.json", "cc-statusline-fable.json"]) s.age(join(s.cache, f), 61_000);
  await s.render("slave");
  await settle();
  for (const name of NAMES) assert.equal(s.launches(name), 1, name);
});

test("同時に描画しても取得は 1 回", async (t) => {
  const s = sandbox(t);
  await Promise.all(Array.from({ length: 12 }, () => s.render("slave")));
  await settle();
  for (const name of NAMES) assert.equal(s.launches(name), 1, name);
});

test("取得の完了を待たずに描画する", async (t) => {
  const s = sandbox(t, { codexbar: "sleep 3", curl: "sleep 3" });
  const start = Date.now();
  await s.render("slave");
  assert.ok(Date.now() - start < 2500);
});

test("agent の Codex の値が使える間は codexbar を起動しない", async (t) => {
  const s = sandbox(t);
  const agent = (agoMs) => ({
    providers: [{
      provider: "codex",
      secondary: { used_percent: 12, observed_at: new Date(Date.now() - agoMs).toISOString() },
    }],
  });
  const file = ".cache/cc-statusline-fable.json";

  s.write(file, agent(0));
  assert.match(await s.render("slave"), /cdx —\/12%/);
  await settle();
  assert.equal(s.launches("codexbar"), 0);

  // 値が古くなって予備に回る時は起動する (60 秒の制限つき)
  s.write(file, agent(3 * 3600_000));
  await s.render("slave");
  await s.render("slave");
  await settle();
  assert.equal(s.launches("codexbar"), 1);
});
