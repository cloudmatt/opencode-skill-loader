import os from "node:os";
import path from "node:path";
import { lstat, readFile, realpath } from "node:fs/promises";
import { parse as parseYaml } from "yaml";
import { installSkills, listSkills, resolveSource } from "skills";
import { groupActions, mergeDeclarations, readManifest, skillKey } from "./manifest.js";

const CONFIG_FILE = "opencode-skills.jsonc";

export async function syncSkills(ctx) {
  const configHome = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
  const project = ctx.location.project?.canonical || ctx.location.directory;
  const files = [
    { file: path.join(configHome, "opencode", CONFIG_FILE), scope: "global" },
    { file: path.join(project, CONFIG_FILE), scope: "project" },
  ];

  const declarations = [];
  const errors = [];
  const warnings = [];
  for (const { file, scope } of files) {
    try {
      declarations.push(...(await readManifest(file, scope)));
    } catch (error) {
      errors.push(error.message);
    }
  }
  if (declarations.length === 0) return { skills: [], errors, warnings, overrides: [] };

  const { actions, overrides } = mergeDeclarations(declarations);
  const skills = [];
  for (const group of groupActions(actions)) {
    try {
      const installed = await installGroup(group);
      skills.push(...installed.skills);
      errors.push(...installed.errors);
      warnings.push(...installed.warnings);
    } catch (error) {
      errors.push(`${group.source}: ${error.message}`);
    }
  }

  if (skills.length > 0) {
    await ctx.skill.transform((editor) => {
      for (const skill of skills) editor.add(skill);
    });
  }

  return { skills, errors, warnings, overrides };
}

async function installGroup(group) {
  // shortcut: no cross-process target lock; add file locking before team rollout.
  await assertInstallDestination(group);

  const warnings = [];
  const note = (warning) => warnings.push(warning.message);
  // Resolve before installing: the pinned commit and the real skill IDs are
  // checked before anything is written to the discovery directory.
  const handle = await resolveSource(group.source, {
    cwd: group.cwd,
    fullDepth: Boolean(group.ref),
    // Explicit selections may live below the shallow scan depth.
    includeInternal: group.skills.length > 0,
    ...(group.ref ? { ref: group.ref } : {}),
    onWarning: note,
  });

  try {
    const commit = handle.source?.commit;
    if (group.ref && commit !== group.ref) {
      throw new Error(`resolved commit ${commit ?? "unknown"} instead of pinned ${group.ref}`);
    }

    await assertNoOverwrite(group, resolvedNames(handle, group.skills));

    const result = await installSkills(handle, {
      cwd: group.cwd,
      scope: group.scope,
      agents: ["opencode"],
      skills: group.skills,
      mode: "copy",
      lockfile: true,
      duplicates: "error",
      symlinks: "reject",
      telemetry: false,
      onWarning: note,
    });

    const skills = [];
    const errors = result.failed.map((failure) => `${failure.skill}: ${failure.message}`);
    for (const skipped of result.skipped) {
      errors.push(`${skipped.skill}: ${skipped.reason}`);
    }
    for (const target of result.installed) {
      if (target.agent !== "opencode") continue;
      skills.push(await readSkill(path.join(target.path, "SKILL.md")));
    }
    return { skills, errors, warnings };
  } finally {
    await handle.dispose();
  }
}

/** Names the installer will actually use, which can differ from the selector. */
function resolvedNames(handle, requested) {
  const normalize = (name) => name.toLowerCase().replace(/[\s_]+/g, "-");
  const names = handle.skills
    .filter((skill) =>
      requested.some(
        (want) =>
          skill.name.toLowerCase() === want.toLowerCase() ||
          normalize(skill.name) === normalize(want),
      ),
    )
    .map((skill) => skill.name);
  return names.length > 0 ? names : requested;
}

async function assertNoOverwrite(group, names) {
  const existing = await listSkills({
    cwd: group.cwd,
    scope: group.scope,
    agents: ["opencode"],
  });
  const targets = new Set(names.map(skillKey));
  for (const skill of existing.skills) {
    if (!targets.has(skillKey(skill.name)) && !targets.has(skillKey(path.basename(skill.path)))) {
      continue;
    }
    if (skill.source && sameRepository(skill.source, group.source, group.cwd)) continue;
    throw new Error(
      `refusing to overwrite ${group.scope} skill "${skill.name}"` +
        (skill.source ? ` from ${skill.source}` : " with untracked local changes"),
    );
  }
}

/**
 * Refuse an install that would follow a symlink or escape its root. Universal
 * agents such as OpenCode read ~/.agents/skills even in global scope.
 */
async function assertInstallDestination(group) {
  const global = group.scope === "global";
  const projectRoot = global ? undefined : await realpath(group.cwd);
  let current = global ? os.homedir() : group.cwd;
  for (const part of [".agents", "skills"]) {
    current = path.join(current, part);
    const info = await lstat(current).catch((error) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (!info) return;
    if (info.isSymbolicLink()) {
      throw new Error(`refusing to install into symlinked path ${current}`);
    }
    if (!info.isDirectory()) {
      throw new Error(`refusing to install into non-directory ${current}`);
    }
    if (projectRoot) {
      const resolved = await realpath(current);
      if (resolved !== projectRoot && !resolved.startsWith(projectRoot + path.sep)) {
        throw new Error(`refusing to install outside the project via ${current}`);
      }
    }
  }
}

async function readSkill(file) {
  const text = await readFile(file, "utf8");
  const match = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  if (!match) throw new Error(`${file}: missing YAML frontmatter`);

  const metadata = parseYaml(match[1]) ?? {};
  if (typeof metadata.name !== "string" || !metadata.name.trim()) {
    throw new Error(`${file}: "name" must be a non-empty string`);
  }
  if (typeof metadata.description !== "string" || !metadata.description.trim()) {
    throw new Error(`${file}: "description" must be a non-empty string`);
  }

  let autoinvoke;
  const auto = metadata.metadata?.["opencode/autoinvoke"];
  const disabled = metadata["disable-model-invocation"];
  if (auto !== undefined) {
    if (typeof auto !== "boolean") throw new Error(`${file}: opencode/autoinvoke must be boolean`);
    autoinvoke = auto;
  } else if (disabled !== undefined) {
    if (typeof disabled !== "boolean") {
      throw new Error(`${file}: disable-model-invocation must be boolean`);
    }
    if (disabled) autoinvoke = false;
  }

  return {
    id: path.basename(path.dirname(file)),
    name: metadata.name.trim(),
    description: metadata.description.trim(),
    path: file,
    content: text.slice(match[0].length),
    ...(autoinvoke === undefined ? {} : { autoinvoke }),
  };
}

function sameRepository(installed, requested, cwd) {
  return repositoryIdentity(installed, cwd) === repositoryIdentity(requested, cwd);
}

function repositoryIdentity(source, cwd) {
  const value = source.trim();
  if (path.isAbsolute(value) || /^\.{1,2}[\\/]/.test(value)) {
    return path.resolve(cwd, value);
  }

  const shorthand = /^([a-z0-9_.-]+\/[a-z0-9_.-]+)(?:@.+)?$/i.exec(value);
  if (shorthand) return `github:${shorthand[1].toLowerCase()}`;

  const ssh = /^git@([^:]+):(.+)$/.exec(value);
  const normalized = ssh
    ? `https://${ssh[1]}/${ssh[2]}`
    : value.replace(/^git\+/, "");
  try {
    const url = new URL(normalized);
    url.hash = "";
    url.search = "";
    const pathname = url.pathname.replace(/\.git\/?$/, "").replace(/\/$/, "");
    // A GitHub URL and the owner/repo shorthand must share one identity, or a
    // repeat install cannot tell that the tracked source is the same.
    if (url.hostname.toLowerCase() === "github.com") {
      return `github:${pathname.toLowerCase().replace(/^\/+/, "")}`;
    }
    return `${url.hostname.toLowerCase()}:${url.port}${pathname}`;
  } catch {
    return path.resolve(cwd, value);
  }
}
