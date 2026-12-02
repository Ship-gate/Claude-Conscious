# Engram user guide

Engram learns project-specific strategies from Claude Code transcripts. This guide covers setup, recall, evaluation, and controls.

## Set up a repository

Install the CLI from the `next` preview tag or build it using the [source quick start](../README.md#run-from-source).

```sh
cd /path/to/your/repo
engram backtest --scan
engram init --dry-run
engram init
```

`backtest --scan` evaluates recent history without creating the memory store. `init --dry-run` shows what the CLI would learn, including up to three strategies. `init` saves the index and turns on automatic memory for this repo. A repo with no history can start collecting as soon as it is enrolled. A recurring strategy needs observations from at least two distinct sessions.

Start a new Claude Code session after setup. To use Engram manually, run `engram init --no-hook`. To select another directory, pass `-r <dir>`.

## Inspect recall

```sh
engram recall "Fix cart discounts" --format context
engram memory
engram memory <strategy-id>
engram memory <strategy-id> --mute
engram memory <strategy-id> --unmute
```

`recall` explains which strategies match. `--format context` prints the briefing Claude would get on the first match. `--format json` includes machine-readable match details. `memory` shows source session IDs and observation dates. Mute a strategy to keep its evidence while excluding it from future recall.

The `UserPromptSubmit` hook adds up to three strategies and 2,400 characters per prompt. It skips strategies already recalled in the session while its receipt is retained. The `Stop` hook updates memory after a response. For short `claude -p` runs, use `engram hook --sync` so Claude waits for the update. [Claude Code hooks](https://code.claude.com/docs/en/hooks#userpromptsubmit)

## Backtest recall

```sh
engram backtest --sample
engram backtest --scan
engram backtest --limit 30 --format markdown
engram backtest --details --format json
```

Each trial uses the opening prompt excerpt from a later session and learns only from sessions that ended before it started. A suggestion counts as a hit when it names a file edited before the next task. The report counts files the prompt already named, additional hits from memory, and misses when recall fires.

Use `--scan` for recent transcripts in this repo’s Claude history folder. The default reads the existing Engram store. To load transcripts stored elsewhere, run `engram analyze --project <transcript-dir> --repo "$PWD"`. Default reports contain aggregate counts. Use `--details` with text or JSON for session IDs, strategy IDs, and paths.

The score captures file overlap. Use a controlled comparison with and without recall to measure speed or whether Claude completed the task.

## Export and share

```sh
engram playbook <strategy-id> --out ./skill-drafts
engram recap --days 7 --share
```

`playbook` prints an Agent Skills draft. `--out` writes `engram-<strategy-id>/SKILL.md` and keeps any existing draft intact. The draft includes repo-relative suggestions and an evidence count. Review it before moving it to a skill directory. [Agent Skills format](https://agentskills.io/specification)

`recap --share` produces Markdown with aggregate counts. A recall receipt records what the hook prepared for Claude. Engram keeps up to 500 session receipts per repo.

## Privacy and storage

By default, Engram reads Claude Code’s local transcripts and stores decision graphs, strategy indexes, enrollments, and recall receipts under `~/.claude-conscious`. Saved graphs can include session excerpts. Keep the store private. Standard learning and matching run locally without telemetry. Recalled suggestions follow the Claude Code prompts they are added to.

The optional `engram extract --deep` sends decision graph excerpts to Anthropic. It requires `ANTHROPIC_API_KEY`. The [example configuration](../config.example.yaml) shows paths and other defaults. Hook commands are registered in Claude Code’s user settings and each repository opts in separately.

## Manage hooks

| Command | Action |
| --- | --- |
| `engram hook --status` | Show installed hooks and the current repo’s enrollment. |
| `engram hook --pause` | Pause automatic memory for the current repo while keeping saved memory. |
| `engram hook` | Enable the current repo and install or migrate hooks. |
| `engram hook --uninstall` | Remove Engram hooks from user settings while keeping enrollments and memory. |
| `engram doctor --strict` | Diagnose storage and hook launchers without writes. Add `--format json` for tooling. |
| `engram status` | Show the current project’s strategy index. |

## Advanced workflows

```sh
engram analyze --repo "$PWD"
engram extract -P "$PWD"
engram inject -r "$PWD" --dry-run
engram report --split-date 2026-03-01T00:00:00Z -P "$PWD"
engram replay <session-id> -P "$PWD"
engram audit -P "$PWD"
engram metacognize -P "$PWD" --dry-run
engram awaken -P "$PWD" --dry-run
```

`analyze` can import all projects or a specific transcript directory. `init --all-projects` builds an index for manual use. `init --write` and `inject` can export `CLAUDE_STRATEGIES.md` and `.claude-strategies.json`. Use `init --awaken` or `awaken` for an expanded briefing. [Loading a Markdown briefing in Claude Code](https://code.claude.com/docs/en/memory#import-additional-files)

## Upgrade

Run `engram init` in each repo you want to enroll. It rebuilds the heuristic index from saved sessions and replaces older Engram startup hooks with task-matched recall. Existing manual strategies survive the refresh.
