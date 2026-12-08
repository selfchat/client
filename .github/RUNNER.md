# CI on a self-hosted runner

While the repository is private, the Linux jobs in `ci.yml` (What
changed, Rust tests, UI typecheck and build) and `security.yml`
(Dependency audit, Secret scan, Code scan) run on the machine the
`CI_RUNNER` repository variable names:

```sh
gh variable set CI_RUNNER -R selfchat/client --body '["self-hosted","ARM64"]'
```

Delete the variable to move them back to GitHub's runners, with no commit:

```sh
gh variable delete CI_RUNNER -R selfchat/client
```

**Once the repository is public, these jobs always run on GitHub's
runners**, whatever `CI_RUNNER` says: they're free for public
repositories, and pull request code then never runs on our machine. Pull
requests from forks always run on GitHub's runners too.

Always on GitHub's runners:
- the Windows UI tests, nightly or not;
- everything in selfchat/client-releases. It's public, so a self-hosted
  runner there would run strangers' pull request code, and GitHub's
  runners are free for it anyway.

On the runner `RELEASE_RUNNER` names (GitHub's by default; see Releases
below):
- releases (`release-on-merge.yml`), which hold the deploy key for
  selfchat/client-releases and a token that writes tags and packages,
  with our machine (`RELEASE_FALLBACK_RUNNER`) as their fallback;
- removing stale branches, which can push.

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

The Rust tests job reads the private selfchat/mailbox-server with
`SERVER_DEPLOY_KEY`. The key and GitHub's host key go in the job's temp
folder and are used through `GIT_SSH_COMMAND`; https is rewritten to SSH
through `GIT_CONFIG_*` variables for that job only. The key is only used
by `cargo fetch`, and deleted before the tests (the pull request's own
code) run, even when the job fails. The Windows UI tests do the same.

Workflows that run pull request code get `permissions: contents: read`. No job writes `~/.ssh`, `~/.gitconfig`,
`~/.npmrc` or `~/.cargo/config.toml`: on a self-hosted machine those stay
for the next job, and the next repository's.

Once the repository is public, this machine runs only releases and
stale-branch cleanup, never pull request code.

## Releases

Releases run on GitHub's runners first, and on our own machine only if
GitHub can't run them at all (an outage, or a billing hold that stops the
job before it starts). The same steps (`release-steps.yml`) are called
twice by `release-on-merge.yml`: once on `RELEASE_RUNNER`, then, only if
that job failed without a runner ever taking it, on
`RELEASE_FALLBACK_RUNNER`. A release that started and then failed isn't
run again elsewhere, so nothing is released twice. selfchat/proto,
selfchat/community-server and selfchat/mailbox-server do the same in their
`release.yml`.

Both variables are JSON labels or lists, like `CI_RUNNER`, and both have
defaults, so neither needs setting:

```sh
# GitHub's runners first (the default; free for public repositories).
gh variable set RELEASE_RUNNER -R selfchat/client --body '"ubuntu-latest"'
# Our machine as the fallback (the default).
gh variable set RELEASE_FALLBACK_RUNNER -R selfchat/client --body '["self-hosted","ARM64"]'
```

A job that waits in GitHub's queue without failing doesn't fall back: if
releases sit queued for long, point `RELEASE_RUNNER` at our machine for a
while, then cancel and re-run them.

Now that the repositories are public, pull request checks always run on
GitHub's runners, so pull request code never runs on the machine that
falls back for releases.
