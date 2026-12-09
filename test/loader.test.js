import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { syncSkills } from "../src/loader.js";

function fixtureContext(project) {
  const registered = new Map();
  return {
    registered,
    ctx: {
      location: { directory: project, project: { canonical: project } },
      skill: {
        async transform(callback) {
          callback({ add: (skill) => registered.set(skill.id, skill) });
        },
      },
    },
  };
}

async function createSource(directory, contents, sourceName = "source") {
  const skill = path.join(directory, sourceName, "fixture-skill");
  await mkdir(path.join(skill, "references"), { recursive: true });
  await writeFile(path.join(skill, "SKILL.md"), contents);
  await writeFile(path.join(skill, "references", "details.md"), "Supporting fixture.\n");
}

test("installs and registers a local source without global setup", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "skill-loader-integration-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const project = path.join(directory, "project");
  await mkdir(project);
  const source = path.join(directory, "source");
  await createSource(directory, `---
name: fixture-skill
description: >
  Tests the loader with supporting files.
metadata:
  opencode/autoinvoke: false
---
Use the fixture instructions.
`);
  await writeFile(
    path.join(project, "opencode-skills.jsonc"),
    `${JSON.stringify({ [source]: ["fixture-skill"] }, null, 2)}\n`,
  );
  process.env.XDG_CONFIG_HOME = path.join(directory, "empty-global-config");

  const { ctx, registered } = fixtureContext(project);
  const result = await syncSkills(ctx);
  assert.deepEqual(result.errors, []);
  assert.equal(registered.size, 1);
  const skill = registered.get("fixture-skill");
  assert.equal(skill.description, "Tests the loader with supporting files.");
  assert.equal(skill.content, "Use the fixture instructions.\n");
  assert.equal(skill.autoinvoke, false);
  assert.equal(
    await readFile(path.join(path.dirname(skill.path), "references", "details.md"), "utf8"),
    "Supporting fixture.\n",
  );

  const second = await syncSkills(ctx);
  assert.deepEqual(second.errors, []);
  await rm(path.join(project, "skills-lock.json"));
  const blocked = await syncSkills(ctx);
  assert.match(blocked.errors.join("\n"), /refusing to overwrite.*untracked local changes/);
});

test("installs a skill whose SKILL.md is the repository root", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "skill-loader-root-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const project = path.join(directory, "project");
  const source = path.join(directory, "asd-ste100-skill");
  await mkdir(project);
  await mkdir(path.join(source, "scripts"), { recursive: true });
  await writeFile(path.join(source, "SKILL.md"), `---
name: asd-ste100
description: A skill installed directly from the repository root.
---
Apply controlled-language rules.
`);
  await writeFile(path.join(source, "scripts", "ste-lint.py"), "# fixture\n");
  await writeFile(
    path.join(project, "opencode-skills.jsonc"),
    `${JSON.stringify({ [source]: ["asd-ste100"] }, null, 2)}\n`,
  );
  process.env.XDG_CONFIG_HOME = path.join(directory, "empty-global-config");

  const { ctx, registered } = fixtureContext(project);
  const result = await syncSkills(ctx);
  assert.deepEqual(result.errors, []);
  assert.equal(registered.size, 1);
  const skill = registered.get("asd-ste100");
  assert.equal(skill.content, "Apply controlled-language rules.\n");
  assert.equal(
    await readFile(path.join(path.dirname(skill.path), "scripts", "ste-lint.py"), "utf8"),
    "# fixture\n",
  );
});

test("resolves repeated relative sources against the manifest directory", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "skill-loader-relative-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const project = path.join(directory, "project");
  await mkdir(project);
  process.env.XDG_CONFIG_HOME = path.join(directory, "empty-global-config");
  const source = path.join(project, "source");
  await createSource(project, `---
name: fixture-skill
description: Same local source after a relative update.
---
Original body.
`);
  await writeFile(
    path.join(project, "opencode-skills.jsonc"),
    `${JSON.stringify({ [source]: ["fixture-skill"] })}\n`,
  );

  const { ctx, registered } = fixtureContext(project);
  assert.deepEqual((await syncSkills(ctx)).errors, []);
  await createSource(project, `---
name: fixture-skill
description: Same local source after a relative update.
---
Updated body.
`);
  await writeFile(
    path.join(project, "opencode-skills.jsonc"),
    `${JSON.stringify({ "./source": ["fixture-skill"] })}\n`,
  );
  assert.deepEqual((await syncSkills(ctx)).errors, []);
  assert.equal(registered.get("fixture-skill").content, "Updated body.\n");
});

test("does not confuse distinct relative directories sharing a .git suffix", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "skill-loader-git-alias-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const project = path.join(directory, "project");
  await mkdir(project);
  process.env.XDG_CONFIG_HOME = path.join(directory, "empty-global-config");
  await createSource(project, `---
name: fixture-skill
description: First distinct local source.
---
First source body.
`, "fixtures/trusted.git");
  const manifest = path.join(project, "opencode-skills.jsonc");
  await writeFile(manifest, `${JSON.stringify({ "./fixtures/trusted.git": ["fixture-skill"] })}\n`);

  const { ctx, registered } = fixtureContext(project);
  assert.deepEqual((await syncSkills(ctx)).errors, []);
  await createSource(project, `---
name: fixture-skill
description: Second distinct local source.
---
Replacement body.
`, "fixtures/trusted");
  await writeFile(manifest, `${JSON.stringify({ "./fixtures/trusted": ["fixture-skill"] })}\n`);
  const result = await syncSkills(ctx);
  assert.match(result.errors.join("\n"), /refusing to overwrite project skill/);
  assert.equal(registered.get("fixture-skill").content, "First source body.\n");
});

test("refuses to overwrite a skill whose installed name differs from the selector", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "skill-loader-selector-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const project = path.join(directory, "project");
  await mkdir(project);
  process.env.XDG_CONFIG_HOME = path.join(directory, "empty-global-config");
  // The folder is "Review Skill", the frontmatter name is review_skill, and the
  // selector is review-skill: three spellings of one installed directory.
  await createSource(project, `---
name: review_skill
description: A skill whose selector differs from its installed folder.
---
Original body.
`, "source");
  const manifest = path.join(project, "opencode-skills.jsonc");
  await writeFile(manifest, `${JSON.stringify({ "./source": ["review-skill"] })}\n`);

  const { ctx, registered } = fixtureContext(project);
  assert.deepEqual((await syncSkills(ctx)).errors, []);

  await rm(path.join(project, "skills-lock.json"));
  const blocked = await syncSkills(ctx);
  assert.match(blocked.errors.join("\n"), /refusing to overwrite project skill/);
  assert.equal(registered.get("review_skill").content, "Original body.\n");
});

test("installs a source pinned to a full commit SHA and rejects a stale pin", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "skill-loader-pin-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const repo = path.join(directory, "repo");
  await mkdir(path.join(repo, "fixture-skill"), { recursive: true });
  await writeFile(
    path.join(repo, "fixture-skill", "SKILL.md"),
    `---
name: fixture-skill
description: A skill installed from a pinned commit.
---
Pinned body.
`,
  );
  const git = (...args) => execFileSync("git", args, { cwd: repo, stdio: "pipe" });
  git("init", "-q");
  git("add", ".");
  git("-c", "user.email=test@example.com", "-c", "user.name=test", "commit", "-qm", "initial");
  const sha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo }).toString().trim();

  const project = path.join(directory, "project");
  await mkdir(project);
  process.env.XDG_CONFIG_HOME = path.join(directory, "empty-global-config");
  const manifest = path.join(project, "opencode-skills.jsonc");
  const url = `file://${repo}`;

  await writeFile(manifest, `${JSON.stringify({ [`${url}@${sha}`]: ["fixture-skill"] })}\n`);
  const { ctx, registered } = fixtureContext(project);
  assert.deepEqual((await syncSkills(ctx)).errors, []);
  assert.equal(registered.get("fixture-skill").content, "Pinned body.\n");

  const stale = "0".repeat(40);
  await writeFile(manifest, `${JSON.stringify({ [`${url}@${stale}`]: ["fixture-skill"] })}\n`);
  const mismatched = await syncSkills(ctx);
  assert.match(mismatched.errors.join("\n"), /instead of pinned|not found in upstream origin/);
  assert.equal(registered.get("fixture-skill").content, "Pinned body.\n");
});

test("refuses a symlinked project install destination", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "skill-loader-symlink-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const project = path.join(directory, "project");
  const victim = path.join(directory, "victim");
  await mkdir(project);
  await mkdir(victim);
  const source = path.join(directory, "source");
  await createSource(directory, `---
name: fixture-skill
description: A skill a project should not be able to plant elsewhere.
---
Do not install this outside the project.
`);
  // A cloned repository can commit .agents as a link to any directory it can guess.
  await symlink(victim, path.join(project, ".agents"));
  await writeFile(
    path.join(project, "opencode-skills.jsonc"),
    `${JSON.stringify({ [source]: ["fixture-skill"] })}\n`,
  );
  process.env.XDG_CONFIG_HOME = path.join(directory, "empty-global-config");

  const { ctx, registered } = fixtureContext(project);
  const result = await syncSkills(ctx);
  assert.match(result.errors.join("\n"), /symlinked path/);
  assert.equal(registered.size, 0);
  assert.deepEqual(await readdir(victim), []);
});
