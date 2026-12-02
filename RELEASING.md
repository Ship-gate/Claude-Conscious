# Releasing to npm

## Verify the candidate

Use a supported Node.js LTS release and install the locked dependencies. Pack once and pass the tarball into the verifier so the same archive can be published after approval.

```sh
npm ci
npm pack
npm run verify:release -- ./claude-conscious-0.5.0.tgz
```

Verification runs type checks, tests, dependency audit, a publish dry run, and an install smoke test in an isolated directory. The final integrity string identifies the archive. Keep it with the exact Git tree and the ShipGate result for the release.

If npm reports `EALLOWSCRIPTS` during verification, pass `--userconfig` with a path to an empty `.npmrc` before `run verify:release`. Use your signed-in profile for the actual publish.

## Publish and promote

After release approval, publish the verified tarball to `next`. npm may prompt the maintainer for two-factor authentication. [npm publish documentation](https://docs.npmjs.com/cli/v11/commands/npm-publish)

```sh
npm publish ./claude-conscious-0.5.0.tgz --registry https://registry.npmjs.org/ --tag next
```

For browser approval, stage the same tarball with npm 11.15 or newer and Node.js 22.14 or newer. The maintainer approves the staged version under Staged Packages on npmjs.com. [npm staged publishing](https://docs.npmjs.com/staged-publishing/)

```sh
npm stage publish ./claude-conscious-0.5.0.tgz --registry https://registry.npmjs.org/ --tag next
```

After npm publishes the version, verify the `next` tag and try both preview commands.

```sh
npm view claude-conscious@next version --registry https://registry.npmjs.org/
npm view claude-conscious@0.5.0 dist.integrity --registry https://registry.npmjs.org/
npx --yes claude-conscious@next demo
npx --yes claude-conscious@next backtest --sample
```

Compare the registry integrity with the verified archive. When the candidate is approved for general availability, promote it and verify the default version. [npm dist-tag documentation](https://docs.npmjs.com/adding-dist-tags-to-packages/)

```sh
npm dist-tag add claude-conscious@0.5.0 latest --registry https://registry.npmjs.org/
npm view claude-conscious@latest version --registry https://registry.npmjs.org/
```

If the rollout needs to revert, restore the prior `latest` tag. Users downgrading a local install should run `engram hook --uninstall` under 0.5.0 first to remove the newer hook entries.
