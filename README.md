# Claude Conscious

**Local memory for Claude Code.**

Claude Conscious ships `engram`, a CLI that learns from repeated detours in your Claude Code sessions. When a new task resembles past work, Engram suggests where to look first and lets you inspect the sessions behind the suggestion.

[User guide](https://github.com/Ship-gate/Claude-Conscious/blob/main/docs/guide.md) · [Changelog](https://github.com/Ship-gate/Claude-Conscious/blob/main/CHANGELOG.md) · [npm](https://www.npmjs.com/package/claude-conscious)

## Try the demo

```sh
npx --yes claude-conscious@next demo
```

Six synthetic sessions teach Engram which file to check for checkout rounding. The next checkout task gets a suggestion. An unrelated task gets zero matches. The demo generates its own sample history.

![Engram learns that checkout discount edits belong in src/cart/discounts.ts and returns zero matches for an unrelated task.](https://raw.githubusercontent.com/Ship-gate/Claude-Conscious/main/docs/assets/engram-demo.gif)

The npm commands on this page use the `next` preview tag. Use the [source quick start](#run-from-source) if the tag is still pending.

## Quick start

Use Node.js 20 or newer. Automatic recall uses Claude Code command hooks. [Node.js release schedule](https://nodejs.org/en/about/previous-releases) · [Claude Code hooks](https://code.claude.com/docs/en/hooks#exec-form-and-shell-form)

```sh
npm install -g claude-conscious@next
cd /path/to/your/repo
engram backtest --scan
engram init --dry-run
engram init
```

`backtest --scan` previews what recall would have suggested from this repo’s history. `init --dry-run` previews what setup would learn. Both are read-only. `init` saves memory and enables automatic recall for this repo. Start a new Claude Code session after setup.

## Inspect, test, and share

| Command | What it gives you |
| --- | --- |
| `engram recall "Fix checkout rounding"` | Matching strategies and the reasons each one matched. |
| `engram memory` | Evidence behind your learned strategies, with controls to mute them. |
| `engram backtest --scan` | A report of which suggestions pointed to files edited on later tasks. |
| `engram playbook <id> --out ./skill-drafts` | A reviewable `SKILL.md` draft from one strategy. |
| `engram recap --share` | A Markdown recap with aggregate counts. |
| `engram doctor --strict` | Read-only diagnostics for storage and hook setup. |

In the synthetic backtest, memory points to a later edit on two of seven scored tasks where the prompt named no edit target. On one of the four tasks with recall, it misses every later edit target. The score measures file overlap. [How the backtest works](https://github.com/Ship-gate/Claude-Conscious/blob/main/docs/guide.md#backtest-recall)

## Privacy

Learning and matching run locally by default. Each repo opts in separately, and Engram stores memory under `~/.claude-conscious`. Recalled suggestions become part of what Claude Code sends to its configured provider. The optional `extract --deep` command sends decision graph excerpts to Anthropic. Use `recap --share` for aggregate counts. [Storage and controls](https://github.com/Ship-gate/Claude-Conscious/blob/main/docs/guide.md#privacy-and-storage)

## Run from source

```sh
git clone https://github.com/Ship-gate/Claude-Conscious.git
cd Claude-Conscious
npm ci
npm run build
node dist/cli.js demo
```

Both `engram` and `claude-conscious` invoke the same CLI. The package also exports a TypeScript API for parsing transcripts, building strategy indexes, and analyzing sessions. [Contributing](https://github.com/Ship-gate/Claude-Conscious/blob/main/CONTRIBUTING.md) · [MIT license](https://github.com/Ship-gate/Claude-Conscious/blob/main/LICENSE)
