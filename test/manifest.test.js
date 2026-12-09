import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { groupActions, mergeDeclarations, readManifest } from "../src/manifest.js";

async function manifestFile(t, contents) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "skill-loader-manifest-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, "opencode-skills.jsonc");
  await writeFile(file, contents);
  return file;
}

test("reads JSONC and deduplicates names within a source", async (t) => {
  const sha = "1683f50e94c9fd489191f73d7c8f7e2bd871bd0c";
  const file = await manifestFile(t, `{
    // A project-owned source list.
    "github/awesome-copilot@${sha}": [
      "conventional-commit",
      "conventional-branch",
      "conventional-commit",
    ],
  }`);
  assert.deepEqual(await readManifest(file, "project"), [
    {
      source: "github/awesome-copilot",
      skills: ["conventional-commit", "conventional-branch"],
      scope: "project",
      cwd: path.dirname(file),
      ref: sha,
    },
  ]);
});

test("returns no declarations for a missing manifest", async (t) => {
  const file = await manifestFile(t, "{}");
  const missing = path.join(path.dirname(file), "missing.jsonc");
  assert.deepEqual(await readManifest(missing, "global"), []);
});

test("rejects invalid selections", async (t) => {
  const file = await manifestFile(t, '{"example/source": []}');
  await assert.rejects(readManifest(file, "project"), /at least one skill/);
});

test("rejects a remote source without a full commit SHA", async (t) => {
  const branch = await manifestFile(t, '{"acme/skills@main": ["review"]}');
  await assert.rejects(readManifest(branch, "project"), /40-character commit SHA/);
  const short = await manifestFile(t, '{"acme/skills@abc1234": ["review"]}');
  await assert.rejects(readManifest(short, "project"), /40-character commit SHA/);
  const unpinned = await manifestFile(t, '{"acme/skills": ["review"]}');
  await assert.rejects(readManifest(unpinned, "project"), /40-character commit SHA/);
});

test("rejects a source name with leading or trailing whitespace", async (t) => {
  const file = await manifestFile(t, '{"http://example.invalid/skills ": ["review"]}');
  await assert.rejects(readManifest(file, "project"), /must not start or end with whitespace/);
});

test("rejects a tilde home path before the installer misreads it", async (t) => {
  const file = await manifestFile(t, '{"~/shared-skills": ["review"]}');
  await assert.rejects(readManifest(file, "project"), /must be an absolute path/);
});

test("keeps a local path that contains a space", async (t) => {
  const file = await manifestFile(t, '{"/Users/example/My Skills": ["review"]}');
  assert.deepEqual(
    (await readManifest(file, "global")).map(({ source, ref }) => ({ source, ref })),
    [{ source: "/Users/example/My Skills", ref: undefined }],
  );
});

test("rejects a wildcard skill selection", async (t) => {
  const file = await manifestFile(t, '{"acme/skills": ["*"]}');
  await assert.rejects(readManifest(file, "project"), /instead of selecting "\*"/);
});

test("refuses credentials embedded in source URLs", async (t) => {
  const file = await manifestFile(t, '{"https://token@github.example.com/acme/skills": ["review"]}');
  await assert.rejects(readManifest(file, "project"), /use Git credentials/);
});

test("rejects plaintext HTTP before fetching", async (t) => {
  const file = await manifestFile(t, '{"http://example.invalid/skills.git": ["review"]}');
  await assert.rejects(readManifest(file, "project"), /plaintext HTTP/);
});

test("rejects plaintext git:// before fetching", async (t) => {
  const sha = "1683f50e94c9fd489191f73d7c8f7e2bd871bd0c";
  const file = await manifestFile(t, `{"git://example.invalid/skills.git@${sha}": ["review"]}`);
  await assert.rejects(readManifest(file, "project"), /plaintext git:\/\//);
});

test("deduplicates identical global and project selections", () => {
  const result = mergeDeclarations([
    { source: "acme/skills", skills: ["review", "write"], scope: "global", cwd: "/global" },
    { source: "acme/skills", skills: ["review"], scope: "project", cwd: "/project" },
    { source: "acme/skills", skills: ["diagram"], scope: "project", cwd: "/project" },
  ]);
  assert.deepEqual(
    result.actions.map(({ skill, scope }) => ({ skill, scope })),
    [
      { skill: "review", scope: "global" },
      { skill: "write", scope: "global" },
      { skill: "diagram", scope: "project" },
    ],
  );
  assert.deepEqual(result.overrides, []);
});

test("a project source cannot override a global skill", () => {
  const result = mergeDeclarations([
    { source: "acme/team-skills", skills: ["review"], scope: "global", cwd: "/global" },
    { source: "acme/repo-skills@abc", skills: ["review"], scope: "project", cwd: "/project" },
  ]);
  assert.equal(result.actions[0].source, "acme/team-skills");
  assert.equal(result.actions[0].scope, "global");
  assert.deepEqual(result.overrides, [
    { skill: "review", from: "acme/repo-skills@abc", to: "acme/team-skills", ignored: true },
  ]);
});

test("case variants of one skill ID merge into one selection", () => {
  const result = mergeDeclarations([
    { source: "acme/team-skills", skills: ["review"], scope: "global", cwd: "/global" },
    { source: "acme/repo-skills", skills: ["Review"], scope: "project", cwd: "/project" },
  ]);
  assert.equal(result.actions.length, 1);
  assert.equal(result.actions[0].skill, "review");
  assert.equal(result.overrides[0].ignored, true);
});

test("keeps different pins of one repository in separate groups", () => {
  const groups = groupActions([
    { source: "acme/skills", ref: "a".repeat(40), skill: "review", scope: "global", cwd: "/global" },
    { source: "acme/skills", ref: "b".repeat(40), skill: "write", scope: "global", cwd: "/global" },
  ]);
  assert.deepEqual(
    groups.map(({ ref, skills }) => ({ ref: ref.slice(0, 1), skills })),
    [
      { ref: "a", skills: ["review"] },
      { ref: "b", skills: ["write"] },
    ],
  );
});

test("groups one fetch per source and carries its pinned ref", () => {
  const groups = groupActions([
    { source: "acme/skills@abc", skill: "review", scope: "global", cwd: "/global", ref: "abc" },
    { source: "acme/skills@abc", skill: "write", scope: "global", cwd: "/global", ref: "abc" },
  ]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].ref, "abc");
  assert.deepEqual(groups[0].skills, ["review", "write"]);
});

test("groups one fetch per source and keeps global registration first", () => {
  const groups = groupActions([
    { source: "project/skills", skill: "write", scope: "project", cwd: "/project" },
    { source: "acme/skills", skill: "review", scope: "global", cwd: "/global" },
    { source: "project/skills", skill: "diagram", scope: "project", cwd: "/project" },
  ]);
  assert.deepEqual(
    groups.map(({ source, scope, skills }) => ({ source, scope, skills })),
    [
      { source: "acme/skills", scope: "global", skills: ["review"] },
      { source: "project/skills", scope: "project", skills: ["write", "diagram"] },
    ],
  );
});
