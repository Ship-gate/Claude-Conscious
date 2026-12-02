# CLAUDE.md — Claude Conscious

## Project Overview
Local procedural memory for Claude Code. Engram parses JSONL transcripts into decision graphs and learns recurring strategies. Opted-in repositories get task-matched suggestions through the `UserPromptSubmit` hook and refresh memory through `Stop`. `inject` and `init --write` can export a `CLAUDE_STRATEGIES.md` briefing. Two optional analysis layers build richer briefings.
- **metacognize**: Cognitive fingerprint, session intent classifier, predictive strategy ranking, temporal dynamics, cross-project transfer
- **awaken**: Narrative identity, epistemic map, user model, pre-mortem simulation, dream consolidation, somatic markers, phenomenological state

## Architecture

### Core pipeline
- `src/types/transcript.ts` — Claude Code JSONL schema
- `src/types/decision-graph.ts` — DecisionGraph, Strategy, AntiPattern
- `src/parser/parse.ts` — JSONL → DecisionGraph (classifies corrections, backtracks, false leads)
- `src/extractor/extract.ts` — Heuristic pattern extraction (no API)
- `src/extractor/deep-extract.ts` — LLM-powered extraction (Claude API, `ANTHROPIC_API_KEY`)
- `src/injector/inject.ts` — StrategyIndex → CLAUDE_STRATEGIES.md + performance reports

### Metacognition layer (Layer 5)
- `src/types/metacognition.ts` — SessionIntent, CognitiveFingerprint, MetacognitiveReflection, StrategyPrediction, TemporalProfile
- `src/classifier/classifier.ts` — Task type classification (bug-fix, feature, refactor, debug, config, test, migration, performance, security, exploration)
- `src/fingerprint/fingerprint.ts` — 7-dimension reasoning profile, task-type performance, tool profiles, blind spots, signature moves
- `src/metacognition/reflection.ts` — Causal/counterfactual/metacognitive insights, flow state, momentum shifts, adaptations
- `src/predictor/predictor.ts` — Rank strategies by predicted relevance (intent × files × fingerprint × history)
- `src/transfer/transfer.ts` — Cross-project transferability assessment (universal → ephemeral), project similarity
- `src/temporal/temporal.ts` — Per-task-type skill trajectories, plateau/breakthrough detection, learning rate
- `src/injector/metacognitive-inject.ts` — Enhanced CLAUDE_STRATEGIES.md with self-portrait, adaptations, predictions

### Consciousness layer (Layer 6)
- `src/types/consciousness.ts` — NarrativeIdentity, EpistemicMap, UserModel, PreMortem, DreamConsolidation, SomaticMarker, PhenomenologicalState
- `src/consciousness/narrative-identity.ts` — Autobiographical episodes, character traits, self-narrative, current arc
- `src/consciousness/epistemic-map.ts` — Per-domain certainty with decay, known unknowns, cross-domain connections, calibration
- `src/consciousness/user-model.ts` — Expertise level, communication style, patience, preferences, collaboration health
- `src/consciousness/pre-mortem.ts` — 12 failure modes with context-adjusted probabilities and prevention
- `src/consciousness/dream-consolidator.ts` — Strategy merge/prune/strengthen, dream fragments (novel connections), memory health
- `src/consciousness/somatic-markers.ts` — Fast heuristics (danger/caution/confidence) from repeated outcomes
- `src/consciousness/phenomenology.ts` — Familiarity zones, comfort/growth mapping, novelty detection, mood (PAD model)

### Persistence
- `src/lib/data-store.ts` — `~/.claude-conscious/decision-graphs.json`, per-project strategy indices
- `src/lib/metacognitive-store.ts` — `~/.claude-conscious/metacognitive-store.json`
- `src/lib/consciousness-store.ts` — `~/.claude-conscious/consciousness-store.json`
- `src/lib/config.ts` — Optional `config.yaml` / `~/.claude-conscious/config.yaml`
- `src/hooks/prompt-hook.ts` — Claude Code UserPromptSubmit hook; recalls matching strategies for enrolled projects
- `src/stop-hook.ts` — Claude Code Stop hook; refreshes graphs and strategies after a response
- `src/lib/project-memory.ts` — enrolled projects, muted strategies, and local recall receipts

### CLI
- `src/commands/` — `demo`, `recall`, `memory`, `recap`, `backtest`, and `playbook`
- `src/lib/backtest.ts` — chronological recall evaluation with a prompt-only file baseline
- `src/cli.ts` — setup, transcript import, diagnostics, and advanced analysis

## Commands
```bash
npm test
npm run build
npm run dev -- demo
npm run dev -- init --dry-run

npm run dev -- analyze                      # parse all transcripts
npm run dev -- projects                     # list graph.project paths
npm run dev -- extract                      # heuristic strategies
npm run dev -- extract --deep               # + Claude API pass
npm run dev -- extract -P "$(pwd)"          # per-project index
npm run dev -- inject -r /path/to/repo      # write CLAUDE_STRATEGIES.md (-r is a directory)
npm run dev -- report --split-date <ISO>    # baseline vs enhanced comparison
npm run dev -- status                       # strategy index health
npm run dev -- doctor                       # environment check
npm run dev -- metacognize --dry-run        # fingerprint + reflections + predictions
npm run dev -- awaken --dry-run             # full consciousness stack
npm run dev -- awaken --dream --dry-run     # + dream consolidation cycle
npm run dev -- replay <session-id>          # consciousness hindsight on a past session
npm run dev -- hook                         # install prompt and Stop hooks (build first)
```

## Key design decisions
- Strategies as contextual "case law," not imperative rules
- Confidence decay ~5%/month without revalidation
- Prompt recall supplies at most three strategies and 2,400 characters
- Local-first (optional API only for `--deep`)
- `-r` / `--project-root` is always a **directory**; the tool creates `.md` files inside it
- Noise task types (`unknown`, `multi-task`, `exploration`, `docs`) are filtered from fingerprint strengths, narrative traits, and temporal trajectories
- Correction patterns are conservative to avoid inflating user model and narrative identity
- `--dry-run` on `inject`, `metacognize`, `awaken` previews output without writing files

## JSONL (transcript lines)
- `type`: user | assistant | summary | file-history-snapshot
- Skip `isSidechain`; use `uuid` / `parentUuid`, `timestamp`
- User messages: string or content array; assistant: content array with text/tool_use blocks

## Testing
Vitest; fixtures in `tests/fixtures/`. Run `npm test`.
Tests cover parsing, strategy evidence, recall, hook enrollment, concurrent updates, metacognition, and consciousness.
