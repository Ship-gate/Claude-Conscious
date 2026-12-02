# Contributing

Changes to Engram should be reproducible from public, synthetic fixtures.

```sh
npm ci
npm run typecheck
npm test
npm run build
node dist/cli.js demo
```

For CLI changes, run the package smoke check. It installs the archive in an isolated directory and exercises both command names.

```sh
npm run verify:npm
```

When reporting a problem, include your OS, Node.js version, `engram --version`, the command, and the expected and actual result. Use a small synthetic reproduction or redact local paths and session details. Keep raw transcripts, saved decision graphs, and credentials out of issues and pull requests. [Open an issue](https://github.com/Ship-gate/Claude-Conscious/issues/new)

See [release instructions](RELEASING.md) for the exact tarball verification and npm promotion steps.
