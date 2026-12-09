# Our own runner

**Pull request checks never run on our machine.** Every job in `ci.yml`,
`security.yml` and `e2e-nightly.yml` runs on GitHub's runners, which are
free for public repositories. Our machine only runs:

- releases, as the fallback when GitHub can't run them (see Releases
  below), which hold a token that writes tags and packages and starts
  the installer build;
- removing stale branches, when `RELEASE_RUNNER` points there.

So code from a pull request (its tests, build scripts and package
scripts) never runs where a release later runs, and can't leave
something behind for it. `CI_RUNNER` is no longer read; delete it:

```sh
gh variable delete CI_RUNNER -R selfchat/client
```

The installer builds (`build.yml`) run on GitHub's runners too: Windows
and Mac need GitHub's machines. Everything in selfchat/client-releases,
which only copies releases now, runs on GitHub's runners as well. It's
public, so a self-hosted runner there would run strangers' pull request
code.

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

Every repository the app depends on (selfchat/proto,
selfchat/mailbox-server, selfchat/gif-relay) is public, so CI fetches them
over https with no key. No CI job holds a deploy key; only the installer
build (`build.yml`, always on GitHub's runners) does, to push the tag to
selfchat/client-releases. It keeps the key in the job's temp folder,
checks GitHub's published host key, and deletes it even when the job
fails.

Workflows that run pull request code get `permissions: contents: read`.
No job writes `~/.ssh`, `~/.gitconfig`, `~/.npmrc` or
`~/.cargo/config.toml`: on a self-hosted machine those would stay for the
next job, and the next repository's.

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

Both variables are JSON labels or lists, and both have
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

Pull request checks always run on GitHub's runners, so pull request code
never runs on the machine that falls back for releases.
