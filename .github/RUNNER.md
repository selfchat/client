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

These stay on GitHub's runners:
- the Windows UI tests, nightly or not;
- releases (`release-on-merge.yml`), which hold the deploy key;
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
through `GIT_CONFIG_*` variables for that job only. A last step deletes
the key, even when the job fails. No job writes `~/.ssh`, `~/.gitconfig`,
`~/.npmrc` or `~/.cargo/config.toml`: on a self-hosted machine those stay
for the next job, and the next repository's.

Don't attach this runner to a public repository.
