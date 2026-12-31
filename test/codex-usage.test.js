import { test } from "node:test";
import assert from "node:assert/strict";
import { sandbox } from "../testlib/run.js";

const MIN = 60_000;
const AGENT = ".cache/cc-statusline-fable.json";
const CODEXBAR = ".cache/cc-statusline-codex.json";
const at = (agoMs) => new Date(Date.now() - agoMs).toISOString();
const win = (used_percent, agoMs = 0) => ({ used_percent, observed_at: at(agoMs) });
const agent = (windows) => ({ providers: [{ provider: "codex", account: "user@example.com", ...windows }] });
const codexbar = (session, week) => [{
  usage: {
    primary: { usedPercent: session },
    secondary: { usedPercent: week },
    accountEmail: "fallback@example.com",
  },
}];

test("古い codexbar キャッシュは出さない", async (t) => {
  const s = sandbox(t);
  s.write(CODEXBAR, codexbar(1, 8), 31 * MIN);
  const out = await s.render("slave");
  assert.match(out, /cdx —/);
  assert.doesNotMatch(out, /1%\/8%|fallback/);
});

test("30 分以内の codexbar キャッシュは出す", async (t) => {
  const s = sandbox(t);
  s.write(CODEXBAR, codexbar(0, 8), 29 * MIN);
  assert.match(await s.render("slave"), /cdx 0%\/8% fallback/);
});

test("agent の codex を codexbar より優先する", async (t) => {
  const s = sandbox(t);
  s.write(AGENT, agent({ primary: win(5), secondary: win(12) }));
  s.write(CODEXBAR, codexbar(1, 8));
  assert.match(await s.render("slave"), /cdx 5%\/12% user/);
});

test("片方の枠が無い時はその枠だけ —", async (t) => {
  const s = sandbox(t);
  s.write(AGENT, agent({ secondary: win(12) }));
  assert.match(await s.render("slave"), /cdx —\/12% user/);
  s.write(AGENT, agent({ primary: win(5) }));
  assert.match(await s.render("slave"), /cdx 5%\/— user/);
});

test("2 時間より前に観測した枠は出さない", async (t) => {
  const s = sandbox(t);
  s.write(AGENT, agent({ primary: win(5, 121 * MIN), secondary: win(12) }));
  assert.match(await s.render("slave"), /cdx —\/12%/);
});

test("agent の値が古ければ codexbar を使う", async (t) => {
  const s = sandbox(t);
  s.write(CODEXBAR, codexbar(1, 8));
  s.write(AGENT, agent({ secondary: win(12, 121 * MIN) }));
  assert.match(await s.render("slave"), /cdx 1%\/8% fallback/);
  s.write(AGENT, agent({ secondary: win(12) }), 31 * MIN);
  assert.match(await s.render("slave"), /cdx 1%\/8% fallback/);
});

test("どちらも古ければ cdx —", async (t) => {
  const s = sandbox(t);
  s.write(AGENT, agent({ secondary: win(12) }), 31 * MIN);
  s.write(CODEXBAR, codexbar(1, 8), 31 * MIN);
  const out = await s.render("slave");
  assert.match(out, /cdx —/);
  assert.doesNotMatch(out, /12%|1%\/8%|@|user|fallback/);
});
