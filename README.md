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

Pin a tag rather than `main`, so the plugin does not change under a coworker without a deliberate bump. This writes the plugin to your global config, which is what makes it available in every project. OpenCode resolves the tag, caches the package under `~/.cache/opencode/npm`, and installs the plugin's dependencies, so there is no separate `npm install` step and no checkout to manage.

For development, point at a working copy instead:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["/absolute/path/to/opencode-skill-loader"]
}
```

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
- Plaintext `http`, `git+http`, and `git://` sources are rejected, and credentials embedded in a URL are refused.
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

Known gaps, worst first.

Upstream:

- The pinned `skills` package depends on `tar@7`, and `npm audit` reports open high-severity advisories against `tar` up to 8.0.1, mostly archive-extraction escapes. `tar@8` fixes them but is outside that package's supported range, so it needs an override upstream has not tested.
- The installer checks symlinks inside a skill but not in directories above it, so a fetched repository can point a skill folder at content outside the verified commit. Only pin sources you trust.

Installer behaviour:

- No cross-process lock. Two OpenCode instances can write the same skill directory at once.
- A skill rejected after install stays on disk, and deleting a manifest entry does not uninstall anything.
- Worktree sessions read and write the canonical checkout, not the worktree.
- Fetching happens during plugin setup, so a slow or offline source delays startup. There is no background refresh.

Scope:

- Tags and branches are not supported; only full commit SHAs are accepted. `~` paths are rejected.
- Private repositories are untested.

## Releasing

Merging to `main` is the release; the version comes from the commit type. The pipeline, the commit matrix, and the app setup are in [docs/RELEASE.md](docs/RELEASE.md).
