import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import plugin from "../index.js";
import { sanitizeDiagnostic } from "../src/diagnostics.js";

function useCapturedOutput(t, directory) {
  const captured = { log: [], warn: [], error: [] };
  for (const method of ["log", "warn", "error"]) {
    const original = console[method];
    console[method] = (...args) => captured[method].push(args.join(" "));
    t.after(() => { console[method] = original; });
  }
  const previousConfig = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = path.join(directory, "config");
  t.after(() => {
    if (previousConfig === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = previousConfig;
  });
  return captured;
}

function context(project) {
  return {
    location: { directory: project, project: { canonical: project } },
    skill: {
      async transform(callback) {
        callback({ add() {} });
      },
    },
  };
}

test("does nothing cleanly when no manifests exist", async (t) => {
  const project = await mkdtemp(path.join(os.tmpdir(), "skill-loader-no-op-"));
  t.after(() => rm(project, { recursive: true, force: true }));
  const output = useCapturedOutput(t, project);
  await plugin.setup(context(project));
  assert.deepEqual(output, { log: [], warn: [], error: [] });
});

test("redacts rejected URL credentials while allowing another valid scope", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "skill-loader-redaction-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const project = path.join(directory, "project");
  const skill = path.join(directory, "source", "fixture-skill");
  await mkdir(skill, { recursive: true });
  await mkdir(path.join(project, "config", "opencode"), { recursive: true });
  await writeFile(path.join(skill, "SKILL.md"), `---
name: fixture-skill
description: Fixture used to check diagnostic redaction.
---
Use only this harmless fixture.
`);
  await writeFile(path.join(project, "opencode-skills.jsonc"), JSON.stringify({
    [path.join(directory, "source")]: ["fixture-skill"],
  }));
  await writeFile(
    path.join(project, "config", "opencode", "opencode-skills.jsonc"),
    '{"https://dummy-user:test-secret@example.invalid/private.git?token=log-secret#other-secret": ["ignored"]}',
  );
  const output = useCapturedOutput(t, project);

  await plugin.setup(context(project));
  const errors = output.error.join("\n");
  assert.match(errors, /use Git credentials/);
  assert.doesNotMatch(errors, /dummy-user|test-secret|log-secret|other-secret/);
});

test("sanitizes URL credentials and terminal controls at the console boundary", () => {
  const value = sanitizeDiagnostic(
    "https://user:password@example.invalid/repo.git?token=canary#private\r\nforged\u001b[31m",
  );
  assert.match(value, /https:\/\/example\.invalid\/repo\.git/);
  assert.doesNotMatch(value, /user|password|token|canary|private/);
  assert.doesNotMatch(value, /[\r\n\u001b]/);
  assert.match(value, /\\u000d\\u000aforged\\u001b\[31m/);
});
