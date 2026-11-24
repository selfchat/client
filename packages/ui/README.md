# @selfchat/ui

selfchat's design system: the colour tokens for Graphite (dark) and Paper
(light), fonts, our own components (`Button`, `Avatar`, `Switch`, `Dialog`,
the chat pieces, the logo) and the Motion presets. The app uses it from this
workspace; the website (selfchat/website) installs it from GitHub Packages.

## Releases

Every app release publishes it at the same version (the last step of
`.github/workflows/release-on-merge.yml`). The package ships its TypeScript
source; the website compiles it (`transpilePackages` in Next.js).

By hand, when that workflow can't run, from a checkout of the release tag:

```sh
gh auth refresh -s write:packages          # once
cd packages/ui
NODE_AUTH_TOKEN=$(gh auth token) npm publish --registry https://npm.pkg.github.com
```

## Using it outside this repository

```sh
# .npmrc
@selfchat:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=${NODE_AUTH_TOKEN}
```

`NODE_AUTH_TOKEN` is a GitHub token that can read packages (`read:packages`).
Then import the tokens after Tailwind, and set `data-theme="paper"` on
`<html>` for the light theme:

```css
@import "tailwindcss";
@import "@selfchat/ui/styles.css";
```

The main entry (`@selfchat/ui`) includes components that animate or keep
state, so in a server-rendered page import it from a `"use client"` file.
`@selfchat/ui/button` (`Button`, `buttonClass`), `@selfchat/ui/logo` and
`@selfchat/ui/cn` are plain and work anywhere.

Rules for changing the components are in `.claude/skills/ui-design/SKILL.md`.
