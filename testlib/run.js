// テスト共通: HOME と PATH を一時フォルダーに差し替えて bin/cli.js を動かす。
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../bin/cli.js", import.meta.url));

export function sandbox(t, { codexbar = "exit 1", curl = "exit 1" } = {}) {
  const home = mkdtempSync(join(tmpdir(), "statusline-"));
  const bin = join(home, "bin");
  const cache = join(home, ".cache");
  for (const dir of [bin, cache, join(home, ".claude")]) mkdirSync(dir);
  // 偽コマンドは起動のたびに <名前>.log へ 1 行足す
  for (const [name, body] of Object.entries({ codexbar, curl })) {
    writeFileSync(join(bin, name), `#!/bin/sh\necho run >> "$HOME/${name}.log"\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  // 裏の取得がまだ書き込んでいることがあるので、削除は再試行する
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

  const age = (path, ms) => {
    const at = new Date(Date.now() - ms);
    utimesSync(path, at, at);
  };
  return {
    home,
    cache,
    age,
    write(path, data, ageMs = 0) {
      const file = join(home, path);
      writeFileSync(file, JSON.stringify(data));
      if (ageMs) age(file, ageMs);
    },
    launches(name) {
      try { return readFileSync(join(home, `${name}.log`), "utf8").trim().split("\n").length; }
      catch { return 0; }
    },
    tmpFiles: () => readdirSync(cache).filter((f) => f.endsWith(".tmp")),
    render(theme, input = {}, { raw = false } = {}) {
      return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [CLI, theme], {
          env: { HOME: home, PATH: `${bin}:/usr/bin:/bin` },
        });
        let out = "";
        child.stdout.on("data", (c) => (out += c));
        child.on("error", reject);
        child.on("close", (code) => {
          if (code !== 0) return reject(new Error(`exit ${code}`));
          resolve(raw ? out : out.replace(/\x1b\[[0-9;]*m/g, ""));
        });
        child.stdin.end(typeof input === "string" ? input : JSON.stringify(input));
      });
    },
  };
}

// 裏で動く取得が終わるのを待つ
export const settle = () => new Promise((r) => setTimeout(r, 700));
