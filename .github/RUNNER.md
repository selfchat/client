# CI on a self-hosted runner

The Linux jobs in `ci.yml` (What changed, Rust tests, UI typecheck and
build) and `security.yml` (Dependency audit, Secret scan, Code scan) run on
the machine the `CI_RUNNER` repository variable names:

```sh
gh variable set CI_RUNNER -R selfchat/client --body '["self-hosted","ARM64"]'
```

Delete the variable to move them back to GitHub's runners, with no commit:

```sh
gh variable delete CI_RUNNER -R selfchat/client
```

Pull requests from forks always run on GitHub's runners, never on this
machine.

These stay on GitHub's runners, so they never share a machine or user
with pull request code:
- releases (`release-on-merge.yml`), which hold the deploy key for
  selfchat/client-releases and a token that writes tags and packages;
- the Windows UI tests, nightly or not;
- removing stale branches, which can push;
- everything in selfchat/client-releases. It's public, so a self-hosted runner
  there would run strangers' pull request code, and GitHub's runners are
  free for it anyway.

## The machine

The organisation's runner is `oracle-ft--node1`: Linux ARM64 (Neoverse-N1,
2 cores, 12 GB). It runs one job at a time, so jobs queue behind each other.
The jobs install Rust, Node, pnpm, Python, cargo-audit, gitleaks and
Semgrep themselves, and pick the ARM64 builds.

Install these once, as an administrator (the runner's user may not be able
to use sudo):

```sh
sudo apt-get update
sudo apt-get install -y build-essential cmake pkg-config libssl-dev libdbus-1-dev git curl ca-certificates
```

- `build-essential`: a C compiler, for the encrypted database (SQLCipher)
  and other crates with C code.
- `pkg-config`, `libssl-dev`: SQLCipher uses the system's OpenSSL on Linux.
- `libdbus-1-dev`: the OS key store (Secret Service) on Linux.
- `cmake`: builds Opus, the codec calls use.

The jobs can install these themselves (the runner user has sudo), but do
it once by hand anyway, and reboot after kernel updates: a pending kernel
upgrade makes apt ask a question, which the jobs now skip.

The Tauri desktop shell isn't built on Linux in CI, so WebKitGTK and
`libasound2-dev` (the microphone and speakers) aren't needed.

## Safety

The Rust tests job reads the private selfchat/server with
`SERVER_DEPLOY_KEY`. The key and GitHub's host key go in the job's temp
folder and are used through `GIT_SSH_COMMAND`; https is rewritten to SSH
through `GIT_CONFIG_*` variables for that job only. The key is only used
by `cargo fetch`, and deleted before the tests (the pull request's own
code) run, even when the job fails. The Windows UI tests do the same.

Workflows that run pull request code get `permissions: contents: read`. No job writes `~/.ssh`, `~/.gitconfig`,
`~/.npmrc` or `~/.cargo/config.toml`: on a self-hosted machine those stay
for the next job, and the next repository's.

Don't attach this runner to a public repository.

## Releases

Releases run on GitHub's runners unless the `RELEASE_RUNNER` variable
names another runner (a JSON label or list, like `CI_RUNNER`):

```sh
gh variable set RELEASE_RUNNER -R selfchat/client --body '["self-hosted","release"]'
```

That runner must never run pull request jobs: a separate machine (for
example a second cloud instance), registered with its own `release`
label, whose user nothing else uses. Never point `RELEASE_RUNNER` at the
machine `CI_RUNNER` names: pull request code that runs there could reach
the release keys.
