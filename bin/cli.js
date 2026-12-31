#!/usr/bin/env node

import { execSync, spawn } from "node:child_process";
import { readFileSync, writeFileSync, renameSync, unlinkSync, mkdirSync, statSync } from "node:fs";
import { homedir } from "node:os";

const RST = "\x1b[0m";
const BOLD = "\x1b[1m";
const S = ""; // badge間スペーサーなし
const THEME = process.argv[2] || "default";

// --- Color utils ---

function gradient(pct) {
  const p = Math.round(Math.min(100, Math.max(0, pct)));
  let r, g;
  if (p <= 50) { r = Math.round(255 * p / 50); g = 255; }
  else { r = 255; g = Math.round(255 * (100 - p) / 50); }
  return [r, g, 0];
}

function ctxGradient(pct) {
  const p = Math.round(Math.min(100, Math.max(0, pct)));
  let r, g;
  if (p <= 50) { r = 0; g = 255; }
  else if (p <= 85) { r = Math.round(255 * (p - 50) / 35); g = 255; }
  else { r = 255; g = Math.round(255 * (1 - (p - 85) / 15)); }
  return [r, g, 0];
}

// --- Badge builders ---

function badge(pct, label, value) {
  const [r, g, b] = gradient(pct);
  const tag = `\x1b[48;2;${r*0.3|0};${g*0.3|0};${b*0.3|0}m\x1b[38;2;${r};${g};${b}m${BOLD} ${label} ${RST}`;
  const val = `\x1b[48;2;${r*0.15|0};${g*0.15|0};${b*0.15|0}m\x1b[38;2;${r};${g};${b}m ${value} ${RST}`;
  return tag + val;
}

function ctxBar(pct, totalTokens) {
  const width = 16;
  const filled = Math.round(width * pct / 100);
  const [r, g, b] = ctxGradient(pct);
  const tk = totalTokens != null ? `(${totalTokens >= 1000 ? Math.round(totalTokens / 1000) + "k" : totalTokens})` : "";
  const text = `${Math.round(pct)}%${tk}`;
  const pad = Math.max(0, width - text.length);
  const full = " ".repeat(pad / 2 | 0) + text + " ".repeat(Math.ceil(pad / 2));
  const fBg = `\x1b[48;2;${r*0.5|0};${g*0.5|0};0m`;
  const eBg = `\x1b[48;2;${r*0.12|0};${g*0.12|0};0m`;
  const fg = `\x1b[38;2;${r};${g};${b}m`;
  let bar = "";
  for (let i = 0; i < width; i++) {
    bar += (i < filled ? fBg : eBg) + (i === 0 ? `${fg}${BOLD}` : "") + full[i];
  }
  return `\x1b[48;2;${r*0.3|0};${g*0.3|0};0m${fg}${BOLD} ctx ${RST}${bar}${RST}`;
}

function staticBadge(emoji, label, bg, fg) {
  return `\x1b[48;2;${bg}m\x1b[38;2;${fg}m${BOLD} ${emoji}${label} ${RST}`;
}

// --- Helpers ---

function timeUntil(ts) {
  const s = Math.max(0, Math.floor(ts - Date.now() / 1000));
  if (s === 0) return "now";
  const d = s / 86400 | 0, h = (s % 86400) / 3600 | 0, m = (s % 3600) / 60 | 0;
  if (d > 0) return `${d}d${h}h`;
  if (h > 0) return `${h}h${String(m).padStart(2, "0")}m`;
  return `${m}m`;
}

function gitBranch(cwd) {
  if (!cwd) return "";
  try {
    return execSync("git --no-optional-locks symbolic-ref --short HEAD 2>/dev/null || git --no-optional-locks rev-parse --short HEAD 2>/dev/null", {
      cwd, encoding: "utf8", timeout: 2000,
    }).trim();
  } catch { return ""; }
}

function fmt(n) { return n >= 1000 ? (n / 1000).toFixed(1) + "k" : String(n); }

// 取得を起動してよいかを決める。成否に関係なく、前の起動から 60 秒は false。
// 並行セッションが同時に起動しないよう、排他作成 (wx) のロックの中で判定する。
function claimRefresh(cacheFile) {
  const stamp = `${cacheFile}.attempt`; // mtime = 前に起動した時刻
  const lock = `${cacheFile}.lock`;
  const recent = (file) => {
    try { return Math.abs(Date.now() - statSync(file).mtimeMs) < 60_000; } catch { return false; }
  };
  try {
    if (recent(stamp)) return false;
    mkdirSync(`${homedir()}/.cache`, { recursive: true });
    try {
      writeFileSync(lock, "", { flag: "wx" });
    } catch {
      if (!recent(lock)) unlinkSync(lock); // 異常終了で残ったロックは次の描画のために消す
      return false;
    }
    try {
      if (recent(stamp)) return false;
      writeFileSync(stamp, "");
      return true;
    } finally {
      unlinkSync(lock);
    }
  } catch { return false; }
}

// モデル名に添える強さ。セッションの実際の値 (effort.level) を優先し、
// 無い時 (非対応モデル / 古い Claude Code) だけ settings.json を見る。
function effortTag(d) {
  let level = d.effort?.level;
  if (!level) {
    try {
      level = JSON.parse(readFileSync(`${homedir()}/.claude/settings.json`, "utf8")).effortLevel;
    } catch {}
  }
  if (!level) return "";
  const short = { low: "l", medium: "m", high: "h", xhigh: "xh", max: "mx" };
  return `/${short[level] || level}`;
}

const MAX_CACHE_AGE = 30 * 60_000; // これより更新が古いキャッシュは使わない
const MAX_OBSERVED_AGE = 2 * 3600_000; // これより前の観測値は使わない

// agent の 1 枠分の使用率。無い/古い時は null。observed_at が無い/不正なら
// 旧 agent 互換で有効扱い (NaN 比較は false に落ちる)。
function agentPercent(w) {
  if (!Number.isFinite(w?.used_percent)) return null;
  if (Date.now() - Date.parse(w.observed_at) > MAX_OBSERVED_AGE) return null;
  return Math.round(w.used_percent);
}

// agent のキャッシュにある Codex の使用率。使える枠が 1 つも無ければ null。
function agentCodexUsage() {
  try {
    const file = `${homedir()}/.cache/cc-statusline-fable.json`;
    if (Date.now() - statSync(file).mtimeMs > MAX_CACHE_AGE) return null;
    const c = JSON.parse(readFileSync(file, "utf8")).providers.find((p) => p.provider === "codex");
    const session = agentPercent(c?.primary);
    const week = agentPercent(c?.secondary);
    if (session == null && week == null) return null;
    return { session, week, email: c.account || "" };
  } catch { return null; }
}

// codex のセッション(5h)/週(7d)使用率を取得。agent の値を優先し、無いか
// 古ければ codexbar のキャッシュを使う (codexbar を起動するのもこの時だけ)。
// codexbar 呼び出しは遅い(~0.5s)ため、キャッシュを即読みしつつ
// 古ければバックグラウンドで更新する。
function codexUsage() {
  const agent = agentCodexUsage();
  if (agent) return agent;

  const dir = `${homedir()}/.cache`;
  const cacheFile = `${dir}/cc-statusline-codex.json`;
  const TTL = 60_000; // 60秒

  let data = null, stale = true;
  try {
    const arr = JSON.parse(readFileSync(cacheFile, "utf8"));
    const age = Date.now() - statSync(cacheFile).mtimeMs;
    stale = age > TTL;
    const u = arr?.[0]?.usage;
    if (u && age <= MAX_CACHE_AGE) {
      const percent = (v) => (Number.isFinite(v) ? Math.round(v) : null);
      const session = percent(u.primary?.usedPercent);
      const week = percent(u.secondary?.usedPercent);
      if (session != null || week != null) {
        data = {
          session,
          week,
          email: u.accountEmail || u.identity?.accountEmail || arr?.[0]?.openaiDashboard?.signedInEmail || "",
        };
      }
    }
  } catch { stale = true; }

  if (stale && claimRefresh(cacheFile)) {
    try {
      const tmp = `${cacheFile}.${process.pid}.tmp`; // pid 付き tmp: 並行セッションの衝突回避
      const child = spawn("sh", ["-c",
        `PATH="$PATH:/opt/homebrew/bin:/usr/local/bin" codexbar usage --provider codex --source cli --json > "${tmp}" 2>/dev/null && mv "${tmp}" "${cacheFile}" || rm -f "${tmp}"`,
      ], { detached: true, stdio: "ignore" });
      child.on("error", () => {});
      child.unref();
    } catch {}
  }
  return data;
}

// macker agent (:4477) のキャッシュ済み /v1/usage から Claude のモデル別 weekly
// (tertiary — 現行は Fable の 7d 上限。statusline stdin の rate_limits には
// five_hour/seven_day しか来ないのでここからしか取れない) を取得し、
// **残量% (100 - used)** を返す。agent が codexbar probe を集約キャッシュして
// いるので、読む分には usage endpoint への追加コストはゼロ。codexUsage() 同様、
// 即読み + stale ならバックグラウンド更新。agent 不在 / トークン無し / 観測が
// 古すぎるノードでは null (呼び側が — 表記に落とす)。
function fableWeekly() {
  const dir = `${homedir()}/.cache`;
  const cacheFile = `${dir}/cc-statusline-fable.json`;
  const TTL = 60_000; // 60秒

  let pct = null, stale = true;
  try {
    const snap = JSON.parse(readFileSync(cacheFile, "utf8"));
    const t = snap?.providers?.find((p) => p.provider === "claude")?.tertiary;
    if (Number.isFinite(t?.used_percent)) pct = Math.max(0, 100 - Math.round(t.used_percent));
    // agent は probe 飢餓中も最後の観測値を carry して返す (HTTP は成功し続ける
    // のでキャッシュ mtime では検出不能)。observed_at が古すぎる値は隠す —
    // weekly は動きが遅いので 2h までは現在値扱い。observed_at 不在/不正は
    // 旧 agent 互換で表示継続 (NaN 比較は false に落ちる)。
    if (pct != null && Date.now() - Date.parse(t.observed_at) > MAX_OBSERVED_AGE) pct = null;
    const age = Date.now() - statSync(cacheFile).mtimeMs;
    stale = age > TTL;
    // 隣の 5h/7d は stdin 由来で常に新鮮 — agent が死んで更新が止まった古い
    // 値をあたかも現在値のように並べない (30分で — 表記に落とす)
    if (age > MAX_CACHE_AGE) pct = null;
  } catch { stale = true; }

  if (stale && claimRefresh(cacheFile)) {
    try {
      const tmp = `${cacheFile}.${process.pid}.tmp`; // pid 付き tmp: 並行セッションの衝突回避
      const child = spawn("sh", ["-c",
        `curl -sf -m 5 -H "Authorization: Bearer $(cat "$HOME/.local/state/macker/agent.token")" http://127.0.0.1:4477/v1/usage > "${tmp}" 2>/dev/null && mv "${tmp}" "${cacheFile}" || rm -f "${tmp}"`,
      ], { detached: true, stdio: "ignore" });
      child.on("error", () => {}); // spawn の非同期エラーで statusline を道連れにしない
      child.unref();
    } catch {}
  }
  return pct;
}

// Claude アカウントのメールアドレスの prefix (@より前) を取得。
function claudeEmailPrefix() {
  try {
    const d = JSON.parse(readFileSync(`${homedir()}/.claude.json`, "utf8"));
    return (d.oauthAccount?.emailAddress || "").split("@")[0];
  } catch { return ""; }
}

// --- Simple theme utils ---

function simpleStatusColor(pct) {
  if (pct <= 50) return "\x1b[38;2;110;185;165m"; // muted teal
  if (pct <= 80) return "\x1b[38;2;195;175;105m"; // muted amber
  return "\x1b[38;2;195;115;115m";                 // muted rose
}

function renderSimple(d) {
  const BG  = "\x1b[48;2;28;28;34m";
  const DIM = "\x1b[38;2;85;85;100m";
  const TXT = "\x1b[38;2;165;165;178m";
  const YEL = "\x1b[38;2;220;200;110m"; // muted yellow (email)
  const SEP = ` ${BG}${DIM}│ `;

  const L1 = [];
  const L2 = [];

  // Model — バージョン込み ("Fable 5" → "Fable5")。色/絵文字は系列名で引く
  const raw = d.model?.display_name || d.model?.id || "";
  const words = raw.replace(/^Claude\s*/i, "").replace(/\s*\(.*\)/, "").trim().split(/\s+/).filter(Boolean);
  const name = words[0] || "";
  const label = words.join("");
  const mc = { Opus: "\x1b[38;2;190;150;170m", Sonnet: "\x1b[38;2;190;170;130m", Haiku: "\x1b[38;2;130;190;160m" };
  const me = { Opus: "🔮", Sonnet: "✨", Haiku: "🍃" };
  if (name) L1.push(`${mc[name] || TXT}${me[name] || "●"} ${BOLD}${label}${RST}${BG}${mc[name] || TXT}${effortTag(d)}`);

  // Dir + Branch
  const cwd = d.workspace?.current_dir || d.cwd || "";
  const branch = gitBranch(cwd);
  const dir = cwd.split("/").pop() || "";
  if (dir) {
    let br = branch ? ` ${DIM}→ ${TXT}${branch}` : "";
    if (THEME === "slave") {
      const ep = claudeEmailPrefix();
      if (ep) br += ` ${DIM}· ${YEL}${ep}`;
    }
    L1.push(`${TXT}${dir}${br}`);
  }

  // Context — slave は 2行目の先頭、それ以外は 1行目
  const ctxPct = Math.round(d.context_window?.used_percentage ?? 0);
  const ctxSeg = `ctx ${simpleStatusColor(ctxPct)}${BOLD}${ctxPct}%`;
  if (THEME === "slave") L2.push(`${RST}${BG}${DIM}${ctxSeg}`);
  else L1.push(`${DIM}${ctxSeg}`);

  // 5h / 7d — 枠は片方だけ無いことがある。無い枠は 0% ではなく — にする
  for (const [tag, limit] of [["5h", d.rate_limits?.five_hour], ["7d", d.rate_limits?.seven_day]]) {
    if (!Number.isFinite(limit?.used_percentage)) {
      L2.push(`${RST}${BG}${DIM}${tag} —`);
      continue;
    }
    const p = Math.round(limit.used_percentage);
    let v = `${p}%`;
    if (limit.resets_at) v += `${RST}${BG}${DIM}(${timeUntil(limit.resets_at)})`;
    L2.push(`${RST}${BG}${DIM}${tag} ${simpleStatusColor(p)}${BOLD}${v}`);
  }

  if (THEME === "slave") {
    // Fable weekly の残量% (Claude モデル別 7d 上限) — cdx の前に素の数字だけ
    // 置く。取れない/古すぎる時は隠さず — 表記 (cdx の fallback と同じ流儀)。
    // 色は使用率基準に戻して評価 (残量が少ないほど rose)。
    const fb = fableWeekly();
    L2.push(fb != null
      ? `${RST}${BG}${simpleStatusColor(100 - fb)}${BOLD}${fb}%`
      : `${RST}${BG}${DIM}—`);

    // Codex 使用率 (session 5h / week 7d)。コスト・継続時間の代わり。
    const cdx = codexUsage();
    if (cdx) {
      const part = (p) => (p == null ? `${DIM}—` : `${simpleStatusColor(p)}${BOLD}${p}%`);
      let seg = `${RST}${BG}${DIM}cdx ${part(cdx.session)}${RST}${BG}${DIM}/${part(cdx.week)}`;
      const cep = (cdx.email || "").split("@")[0];
      if (cep) seg += ` ${YEL}${cep}`;
      L2.push(seg);
    } else {
      L2.push(`${RST}${BG}${DIM}cdx ${TXT}—`);
    }
  } else {
    // Cost
    const cost = d.cost?.total_cost_usd;
    if (cost != null) L2.push(`${RST}${BG}${DIM}$ ${TXT}${cost.toFixed(2)}`);

    // Duration
    const dur = d.cost?.total_duration_ms;
    if (dur != null) {
      const s = dur / 1000 | 0;
      const h = s / 3600 | 0, m = (s % 3600) / 60 | 0;
      const t = h > 0 ? `${h}h${String(m).padStart(2, "0")}m` : `${m}m`;
      L2.push(`${RST}${BG}${DIM}${t}`);
    }
  }

  if (THEME === "simple-1") {
    process.stdout.write(`${BG} ${[...L1, ...L2].join(SEP)} ${RST}\n`);
  } else {
    let out = `${BG} ${L1.join(SEP)} ${RST}`;
    if (L2.length) out += `\n${BG} ${L2.join(SEP)} ${RST}`;
    process.stdout.write(out + "\n");
  }
}

// --- Claude rate-limits tee ---
// Claude Code はアカウントの 5h/7d 使用率を statusline stdin で渡してくる
// (Messages API 応答由来 — 稼働中のセッションが常に最新値を持つ)。これを
// ~/.cache/cc-statusline-claude.json へ書き出し、macker agent の usage
// collector が codexbar probe の 429 時に代替ソースとして読む (bd macker-6dr2:
// 忙しいノードほど usage endpoint の per-account 予算が枯れて外部 probe が
// 全滅する — この tee は endpoint への追加リクエストゼロで逆転させる)。
// statusline は描画のたびに走るので mtime で 10s に絞る。失敗しても
// statusline 本体は絶対に壊さない。
function teeRateLimits(d) {
  try {
    const rl = d.rate_limits;
    if (!rl || (rl.five_hour == null && rl.seven_day == null)) return;
    const file = `${homedir()}/.cache/cc-statusline-claude.json`;
    try {
      if (Date.now() - statSync(file).mtimeMs < 10_000) return;
    } catch {}
    mkdirSync(`${homedir()}/.cache`, { recursive: true });
    let email = "";
    try {
      email = JSON.parse(readFileSync(`${homedir()}/.claude.json`, "utf8")).oauthAccount?.emailAddress || "";
    } catch {}
    const payload = JSON.stringify({
      v: 1,
      written_at: new Date().toISOString(),
      email,
      rate_limits: rl,
    });
    const tmp = `${file}.${process.pid}.tmp`; // pid 付き tmp: 並行セッションの衝突回避、rename は原子的
    try {
      writeFileSync(tmp, payload);
      renameSync(tmp, file);
    } catch (e) {
      try { unlinkSync(tmp); } catch {} // rename 失敗時の残骸を残さない
      throw e;
    }
  } catch {}
}

// --- Main ---

let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => (input += c));
process.stdin.on("end", () => {
  try {
    const d = JSON.parse(input);
    teeRateLimits(d);

    if (THEME.startsWith("simple") || THEME === "slave") { renderSimple(d); return; }

    const L1 = [];
    const L2 = [];

    // Model — バージョン込み ("Fable 5" → "Fable5")。スタイルは系列名で引く
    const raw = d.model?.display_name || d.model?.id || "";
    const words = raw.replace(/^Claude\s*/i, "").replace(/\s*\(.*\)/, "").trim().split(/\s+/).filter(Boolean);
    const name = words[0] || "";
    const label = words.join("");
    const styles = {
      Opus:   { e: "🔮", bg: "80;20;40",  fg: "255;140;180" },
      Sonnet: { e: "✨", bg: "70;30;10",  fg: "255;170;80" },
      Haiku:  { e: "🍃", bg: "15;50;40",  fg: "120;230;180" },
    };
    const ms = styles[name] || { e: "●", bg: "50;50;50", fg: "200;200;200" };
    if (name) L1.push(staticBadge(ms.e + " ", label + effortTag(d), ms.bg, ms.fg));

    // Dir + Branch
    const cwd = d.workspace?.current_dir || d.cwd || "";
    const branch = gitBranch(cwd);
    const dir = cwd.split("/").pop() || "";
    if (dir) {
      const inner = branch
        ? `${dir} \x1b[38;2;120;110;60m→\x1b[38;2;180;220;255m${BOLD} ${branch}`
        : dir;
      L1.push(`\x1b[48;2;50;45;20m\x1b[38;2;230;210;120m 📁 ${inner} ${RST}`);
    }

    // Cost
    const cost = d.cost?.total_cost_usd;
    if (cost != null) {
      L1.push(
        `\x1b[48;2;40;40;60m\x1b[38;2;180;180;255m${BOLD} $ ${RST}` +
        `\x1b[48;2;25;25;40m\x1b[38;2;180;180;255m ${cost.toFixed(2)} ${RST}`
      );
    }

    // Diff
    const added = d.cost?.total_lines_added;
    const removed = d.cost?.total_lines_removed;
    if (added != null || removed != null) {
      L1.push(`\x1b[48;2;30;30;30m\x1b[38;2;100;255;100m ↑${fmt(added||0)}\x1b[38;2;70;70;70m/\x1b[38;2;255;100;100m↓${fmt(removed||0)} ${RST}`);
    }

    // Context bar
    L2.push(ctxBar(d.context_window?.used_percentage ?? 0, d.context_window?.total_input_tokens));

    // 5h
    const five = d.rate_limits?.five_hour;
    {
      const known = Number.isFinite(five?.used_percentage);
      const p = known ? Math.round(five.used_percentage) : 0;
      let v = known ? `${p}%` : "-";
      if (five?.resets_at) v += `(${timeUntil(five.resets_at)})`;
      L2.push(badge(p, "5h", v));
    }

    // 7d
    const seven = d.rate_limits?.seven_day;
    {
      const known = Number.isFinite(seven?.used_percentage);
      const p = known ? Math.round(seven.used_percentage) : 0;
      let v = known ? `${p}%` : "-";
      if (seven?.resets_at) v += `(${timeUntil(seven.resets_at)})`;
      L2.push(badge(p, "7d", v));
    }

    // Session duration
    const dur = d.cost?.total_duration_ms;
    if (dur != null) {
      const s = dur / 1000 | 0;
      const h = s / 3600 | 0, m = (s % 3600) / 60 | 0;
      const t = h > 0 ? `${h}h${String(m).padStart(2, "0")}m` : `${m}m`;
      L2.push(staticBadge("⏱", t, "40;40;40", "180;180;180"));
    }

    // Output
    let out = L1.join(S);
    if (L2.length) out += "\n" + L2.join(S);
    process.stdout.write(out + "\n");
  } catch {
    process.stdout.write("statusline error\n");
  }
});
