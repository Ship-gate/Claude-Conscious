# Changelog

## 0.5.0

- Try Engram in seconds with `engram demo`, or score recall directly on recent local transcripts with `engram backtest --scan`.
- Automatic memory is opt-in per repository. It supplies task-matched suggestions backed by distinct sessions. Use `engram memory` to inspect evidence and mute strategies.
- Export a strategy as a reviewable Agent Skills draft with `engram playbook`. Share aggregate activity through `engram recap --share`.
- Read-only `engram doctor` checks storage, enrollment, and installed hook launchers. Use `--format json` in scripts.
- Both `engram` and `claude-conscious` remain available. After upgrading, run `engram init` in each repository you want to enroll. It rebuilds the local strategy index and migrates older Engram hooks.
- Added a public quick start, user guide, and contribution instructions.
