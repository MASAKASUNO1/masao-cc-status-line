# masao-cc-status-line

Minimal & refined status line for [Claude Code](https://docs.anthropic.com/en/docs/claude-code).

## Themes

### Default — full badge UI (2 lines)

```
[🔮 Opus/h][📁 myproject → main][$] 3.45 [↑120/↓30]
[ctx]   25%(250k)   [5h] 12%(3h42m) [7d] 8%(5d12h) [⏱45m]
```

### `simple-2` — low cognitive load (2 lines)

![simple-2](assets/simple-2.png)

```
🔮 Opus/h │ myproject → main │ ctx 25%
5h 12%(3h42m) │ 7d 8% │ $ 3.45 │ 1h00m
```

### `simple-1` — low cognitive load (1 line)

```
🔮 Opus/h │ myproject → main │ ctx 25% │ 5h 12%(3h42m) │ 7d 8% │ $ 3.45 │ 1h00m
```

The `simple` themes use a uniform dark background with muted colors (teal/amber/rose) to minimize visual noise while keeping all essential info.

### `slave` — Codex usage + account emails (2 lines)

Based on `simple-2`, but shows your Claude & Codex accounts alongside Codex usage (from the macker agent, or [`codexbar`](https://github.com/) as a fallback):

```
🔮 Opus/h │ myproject → main · develop
ctx 25% │ 5h 12%(3h42m) │ 7d 8% │ cdx 1%/8% masanari.takigawa
```

Differences from `simple-2`:

- **`ctx` moves to line 2** (first segment), making room on line 1.
- **Claude email prefix** (`@` 前) is shown after the git branch on line 1, sourced from `~/.claude.json` → `oauthAccount.emailAddress`.
- **`cdx <session%>/<week%>`** replaces the `$ cost │ duration` segment, followed by the **Codex email prefix**. It is preceded by the Claude model-specific weekly limit as **remaining** % (`—` if unavailable).

`cdx` uses the first of these sources that has a current value:

| Part | 1. macker agent (`provider: "codex"`) | 2. `codexbar usage --provider codex` |
|---|---|---|
| session (left, 5h window) | `primary.used_percent` | `usage.primary.usedPercent` |
| week (right, 7d window) | `secondary.used_percent` | `usage.secondary.usedPercent` |
| email | `account` | `usage.accountEmail` |

Old values are never shown as current:

- The agent response (cached at `~/.cache/cc-statusline-fable.json`) is ignored once the file is more than 30 minutes old, and each window once its `observed_at` is more than 2 hours old.
- The `codexbar` cache (`~/.cache/cc-statusline-codex.json`) is ignored once the file is more than 30 minutes old.
- A window that is missing shows as `—` (e.g. `cdx —/12%`). If neither source has a current value, it shows `cdx —`.

Caches are read instantly and refreshed by a detached background process once they are more than 60s old, so rendering never waits. `codexbar` is only run when the agent has no current Codex value. A refresh is started at most once per 60s across all sessions, whether it succeeds or fails. The `codexbar` fallback requires the `codexbar` binary on `PATH` (`/opt/homebrew/bin` and `/usr/local/bin` are auto-appended); if it's missing, nothing errors.

## Features

- **4 themes** — `default` (rich badges), `simple-2` (2-line flat), `simple-1` (1-line flat), `slave` (simple-2 + Codex usage & account emails)
- **TrueColor badge UI** (default) — label + value with 2-tone background colors
- **Context bar** (default) — visual progress indicator with centered percentage & token count
- **Rate limits** — 5-hour / 7-day usage with remaining time until reset (a window that is missing or not a number shows as `—`, or `-` in `default`)
- **Color gradient** — green → yellow → red based on usage
  - ctx: green ≤50%, yellow ≤85%, red >85%
  - 5h/7d: green ≤50%, red >50%
- **Model badge** — per-model emoji & color (🔮 Opus / ✨ Sonnet / 🍃 Haiku) with effort level (the session's `effort.level`, falling back to `effortLevel` in `settings.json`)
- **Git branch** — `dir → branch` display
- **Session cost** — running total in USD
- **Line diff** (default) — `↑added/↓removed` with k-notation for large numbers
- **Session duration** — elapsed time
- **Zero dependencies** — pure Node.js, no external packages

## Install

```bash
npm install -g masao-cc-status-line
```

## Setup

Add to `~/.claude/settings.json`:

```json
{
  "statusLine": {
    "type": "command",
    "command": "npx -y masao-cc-status-line"
  }
}
```

To use a simple theme:

```json
{
  "statusLine": {
    "type": "command",
    "command": "npx -y masao-cc-status-line simple-2"
  }
}
```

> **Note:** If `npx` or `node` doesn't work in your environment, use the absolute path:
> ```json
> "command": "/path/to/node /path/to/masao-cc-status-line/bin/cli.js simple-2"
> ```

## How it works

Claude Code pipes session data as JSON to stdin. The script parses it and outputs ANSI-colored text to stdout.

```
stdin (JSON) → masao-cc-status-line [theme] → stdout (ANSI)
```

### Input fields used

| Field | Description |
|---|---|
| `model.display_name` | Model name (Opus/Sonnet/Haiku) |
| `effort.level` | Effort level (`low`=l, `medium`=m, `high`=h, `xhigh`=xh, `max`=mx) |
| `workspace.current_dir` | Working directory |
| `cost.total_cost_usd` | Session cost |
| `cost.total_lines_added` | Lines added |
| `cost.total_lines_removed` | Lines removed |
| `cost.total_duration_ms` | Session duration |
| `context_window.used_percentage` | Context usage % |
| `context_window.total_input_tokens` | Input token count |
| `rate_limits.five_hour` | 5-hour rate limit (used_percentage, resets_at) |
| `rate_limits.seven_day` | 7-day rate limit (used_percentage, resets_at) |

### Preview locally

```bash
# Default theme
echo '{"model":{"display_name":"Claude Opus 4.6"},"workspace":{"current_dir":"/tmp/myproject"},"cost":{"total_cost_usd":3.45,"total_duration_ms":3600000,"total_lines_added":120,"total_lines_removed":30},"context_window":{"used_percentage":25,"total_input_tokens":250000},"rate_limits":{"five_hour":{"used_percentage":12,"resets_at":'$(($(date +%s)+13420))'},"seven_day":{"used_percentage":8,"resets_at":'$(($(date +%s)+475200))'}}}' | npx masao-cc-status-line

# Simple theme (2-line)
echo '...' | npx masao-cc-status-line simple-2

# Simple theme (1-line)
echo '...' | npx masao-cc-status-line simple-1
```

## License

MIT
