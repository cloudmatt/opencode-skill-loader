# Releasing

Merging to `main` is the release. There is nothing to type.

## What the workflow does

`.github/workflows/release.yml` runs on every push to `main`:

1. Installs dependencies and runs the tests.
2. Mints a GitHub App token scoped to `contents: write`.
3. Runs `semantic-release`, which reads the commits since the last tag, picks the next version, writes it into `package.json`, commits the bump, tags that commit, and publishes a GitHub Release with generated notes.

The job's own token stays `contents: read`. Only the app token can write.

The bump commit carries `[skip ci]`, so the bot's push does not start another run and the pipeline cannot loop.

## What counts as a release

| Commit | Version |
| --- | --- |
| `feat: ...` | minor |
| `fix: ...` | patch |
| `perf: ...` | patch |
| `feat!: ...`, or a `BREAKING CHANGE:` footer | major |
| `docs:`, `chore:`, `ci:`, `test:`, `refactor:`, `style:`, `build:`, `revert:` | no release |

Filtering is by commit type, not by which files changed. A docs-only commit labelled `feat:` still releases.

Squash merges take the commit message from the PR title, so the title carries the prefix. A PR titled `Update the parser` releases nothing.

The rules are listed explicitly in the `commit-analyzer` config instead of inherited from a preset, so a commit type nobody thought about is a no-op rather than a surprise release.

## Why the bump commit needs an app

The bump commit is pushed back to `main`, which the `main` ruleset protects. A ruleset can name a GitHub App as a bypass actor; it cannot name the built-in `GITHUB_TOKEN`. The workflow therefore pushes as `Cloudmatt Robot` (App ID 5718982), the only bypass actor on that ruleset.

That bypass is `always`, and the admin role has none: on the current ruleset, `current_user_can_bypass` is `never`. Editing `main` means going through a pull request, or editing the ruleset.

The app token is minted per run and revoked when the job ends. The only stored credential is the app's private key.

## Settings this depends on

- Repository variable `RELEASE_APP_CLIENT_ID`.
- Repository secret `RELEASE_APP_PRIVATE_KEY`.
- App permissions: Contents read and write, Metadata read. Nothing else.
- The app installed on this repository.
- The app listed as a bypass actor on the `main` ruleset with `bypass_mode: always`.
- Actions → General → Workflow permissions left at the restricted default.
- A `v*` tag ruleset that blocks updates and deletion.

`package.json` stays `"private": true`, so an accidental `npm publish` still fails.

## Consumers

The tag is what people pin, and a full commit works too:

```sh
opencode plugin add git+ssh://git@github.com/cloudmatt/opencode-skill-loader.git#v1.0.0
opencode plugin add git+ssh://git@github.com/cloudmatt/opencode-skill-loader.git#<commit>
```

Tags are protected against updates and deletion, so a published tag does not move.

## When a release fails

The tag is created before the bump commit is pushed, so a failed push leaves a tag with no version commit behind it.

1. Temporarily allow the tag to be deleted: edit the `v*` ruleset, or add your account as a bypass actor.
2. Delete the tag, locally and on the remote.
3. Fix the cause, then re-run the workflow.

The usual cause is the app losing Contents write, the key being rotated without updating the secret, or the bypass actor being removed from the ruleset.
