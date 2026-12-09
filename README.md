# opencode-skill-loader

An OpenCode plugin that installs skills from pinned git sources and registers them with the agent. You list sources in a JSONC manifest; the plugin fetches each one once, installs the skills you named, and makes them available at startup.

It works, but it is still a proof of concept. Good enough to share with a coworker who reads this page first; not yet something to roll out across an organization.

## Why we built it

We kept installing skills by hand. Someone would find a useful one, add it, and the next person had to remember the same command against the same source. It was never clear what the team was actually running.

What we wanted was a file. Commit an `opencode-skills.jsonc` to a repository, and anyone who opens that repository gets the skills that repository needs, without remembering a single command. The personal baseline goes in your global config; each repository only adds what it needs on top.

Because the file is shared, it has to pin. Every remote entry names a commit, so a coworker gets the version you reviewed instead of whatever upstream has today. Your global manifest also wins on a name clash, so a repository can add skills but cannot quietly replace one you already trust.

A coworker installs the plugin once. After that, a manifest in the repo is the whole setup.

It is not a catalog and not a vendoring tool. It does not host skill repositories, and it does not clone them into your project; only the selected skills are copied.

## Requirements

Node.js 22.20 or later.

## Install

### 1. Install the plugin once

```sh
opencode plugin add git+ssh://git@github.com/cloudmatt/opencode-skill-loader.git#v1.0.0
```

Pin a tag rather than `main`, so the plugin does not change under a coworker without a deliberate bump. This writes the plugin to your global config, which is what makes it available in every project.

Until the repository is public, use a local checkout instead:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["/absolute/path/to/opencode-skill-loader"]
}
```

The local path is what runs today. The git install has not been tried against a real OpenCode yet, so report it if it misbehaves.

### 2. Add a manifest, globally or per repo

The same file format works in two places:

| Scope | Manifest path | Skills installed to | Use it for |
| --- | --- | --- | --- |
| Global | `$XDG_CONFIG_HOME/opencode/opencode-skills.jsonc`, default `~/.config/opencode/` | `~/.agents/skills` | The skills you want in every project |
| Repository | `<repo>/opencode-skills.jsonc` | `<repo>/.agents/skills` | The skills that one repo needs |

Global is your personal baseline. A repository manifest is committed with the code, so a coworker who clones the repo gets the same skills without running anything.

Both scopes are additive. The repo manifest adds to whatever your global manifest already installs, and global wins if the two name the same skill. Missing manifests are ignored, so a repo without one just uses your global set.

OpenCode reads `.agents/skills` even in global scope, so global installs land there rather than beside the manifest.

### 3. Start OpenCode

Skills install during plugin setup on each start and are registered with the agent. A coworker needs step 1 once, then a checked-in manifest is the rest of the setup.

## Manifest

Each key is a source and each value lists the skills you want from it:

```jsonc
{
  // Remote sources need a full 40-character commit SHA after @.
  "github/awesome-copilot@1683f50e94c9fd489191f73d7c8f7e2bd871bd0c": [
    "conventional-commit",
    "conventional-branch"
  ],
  // Local paths need no ref.
  "../shared-skills": ["humanizer"]
}
```

Remote and local sources both work, and both repository layouts are supported: a collection with `skills/<name>/SKILL.md`, and a single-skill repository with `SKILL.md` at its root. Supporting files and scripts are copied with the skill.

### Merge rules

- Global declarations win. A project source cannot replace a global skill of the same name, and the plugin logs the declaration it ignored.
- The same source and skill declared in both scopes counts as one selection.
- Skill names compare case-insensitively, so `Review` and `review` are one skill.
- Each source is fetched once per scope, with all of its selected names passed to a single install call.
- Different commits of one repository stay separate installs.

The `skills` package writes `skills-lock.json` in the project root. Commit it to share the resolved state, or ignore it.

## Safety rules

The plugin enforces these before it writes anything:

- Remote sources must pin a full commit SHA. The resolved commit is checked against the pin before install, so the files match the commit you declared.
- Wildcard selections (`"*"`) are rejected. So are source names with leading or trailing whitespace.
- Plaintext `http` and `git+http` sources are rejected, and credentials embedded in a URL are refused.
- An install destination that is a symlink, is not a directory, or resolves outside the project is refused.
- An existing skill from a different source, or one with untracked local edits, is refused rather than overwritten.
- Console output redacts URL credentials, query strings, fragments, and terminal control characters.

The `skills` package handles the fetch, copy, and lockfile. This plugin adds the trust checks above and the registration with OpenCode.

## Development

```sh
npm ci --ignore-scripts
npm test
```

The tests run against temporary directories and a local git repository, so they need no network access. To try the plugin without touching your real configuration, point a scratch project's `opencode.json` at the checkout and give that project its own manifest.

```
index.js            plugin entry point, logging
src/manifest.js     manifest parsing, source policy, merge and grouping
src/loader.js       destination checks, overwrite guard, install, registration
src/diagnostics.js  redaction for console output
test/               node:test suites
```

## Limits

Known gaps, in rough order of how much they matter:

- The pinned `skills` package depends on `tar@7`, and `npm audit` reports open high-severity advisories against `tar` up to 8.0.1, mostly archive-extraction escapes. `tar@8` fixes them but is outside that package's supported range, so it needs an override upstream has not tested.
- The installer checks symlinks inside a skill but not in directories above it, so a fetched repository can point a skill folder at content outside the verified commit. Only pin sources you trust.
- No cross-process lock. Two OpenCode instances can write the same skill directory at once.
- A skill rejected after install is not removed, and deleting a manifest entry does not uninstall anything.
- Worktree sessions read and write the canonical checkout, not the worktree.
- Tags and branches are not supported; only full commit SHAs are accepted. `~` paths are rejected.
- `git://` sources are not rejected, only `http` and `git+http`. A pinned `git://` URL still travels unencrypted.
- Fetching happens during plugin setup, so a slow or offline source delays startup. There is no background refresh.
- Private repositories are untested.

## Releasing

Merging to `main` is the release. There is nothing to type.

`.github/workflows/release.yml` runs the tests, then `semantic-release` reads the commits since the last tag, picks the next version, writes it into `package.json`, commits that bump, tags the commit, and opens a GitHub Release with generated notes. The first release is `1.0.0`; after that, nobody types a version number.

The bump commit goes back to `main`, which a protected branch will refuse unless the pusher is allowed through. The workflow pushes as a GitHub App rather than the built-in token, because a ruleset can name an app as a bypass actor and cannot name the built-in token. The app token is minted per run and revoked afterwards, so there is no long-lived credential.

Only two commit types release, plus any breaking change. Everything else lands on `main` without touching the version:

| Commit | Version |
| --- | --- |
| `feat: ...` | minor |
| `fix: ...` | patch |
| `perf: ...` | patch |
| `feat!: ...`, or a `BREAKING CHANGE:` footer | major |
| `docs:`, `chore:`, `ci:`, `test:`, `refactor:`, `style:`, `build:`, `revert:` | no release |

So a README edit, a workflow tweak, or a test-only change ships nothing. The rules are listed explicitly in the `commit-analyzer` config rather than inherited from a preset, so a commit type nobody thought about is a no-op instead of a surprise release. Filtering is by commit type, not by which files changed: a commit that touches only docs still releases if you label it `feat:`.

With squash merges the commit message is the PR title, so the title carries the prefix. A PR titled `Update the parser` releases nothing.

Set the app up once, before the first `feat:` merge:

1. Personal settings → Developer settings → GitHub Apps → New GitHub App. No webhook, no callback URL.
2. Repository permissions: Contents read and write, Metadata read. Nothing else.
3. Install it on this repository only.
4. Add the app as a bypass actor on the ruleset that protects `main`.
5. Save the app's client ID as a repository variable named `RELEASE_APP_CLIENT_ID`, and a generated private key as a repository secret named `RELEASE_APP_PRIVATE_KEY`.

Leave Settings → Actions → General → Workflow permissions at the restricted default. The job token stays read-only; only the app token can write.

Also protect `v*` tags against updates and deletion under Settings → Rules. A tag that can move is not a pin.

The tag is what consumers pin, and a commit works too:

```sh
opencode plugin add git+ssh://git@github.com/cloudmatt/opencode-skill-loader.git#v1.0.0
opencode plugin add git+ssh://git@github.com/cloudmatt/opencode-skill-loader.git#<commit>
```

`package.json` stays `"private": true`, so an accidental `npm publish` still fails.

## Before publishing

- `git init` and make the first commit using a Conventional Commit message, or the first release will not run. This checkout has no history yet.
- Pick a license. None is declared.
- Add a ruleset for `v*` tags that blocks updates and deletion.
- Run the git install once against the hosted repository and remove the "has not been tried" note.
- Confirm the install honours the ref: add `#v1.0.0`, check `opencode plugin list` shows that version, then change it and check again. If refs are ignored, the pin in the install command is decorative and needs another mechanism.

