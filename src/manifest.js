import { readFile } from "node:fs/promises";
import path from "node:path";
import { parse, printParseErrorCode } from "jsonc-parser";
import { sanitizeDiagnostic } from "./diagnostics.js";

const COMMIT = /^[0-9a-f]{40}$/i;

/**
 * Matches the installer's folder naming so a resolved skill name and an
 * existing directory compare as the same skill.
 */
export function skillKey(name) {
  return (
    name.toLowerCase().replace(/[^a-z0-9._]+/g, "-").replace(/^[.\-]+|[.\-]+$/g, "") ||
    "unnamed-skill"
  );
}

function isLocalSource(nodePath) {
  return path.isAbsolute(nodePath) || /^\.{1,2}[\\/]/.test(nodePath);
}

/** @param {string} file @param {"global" | "project"} scope */
export async function readManifest(file, scope) {
  let text;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }

  const errors = [];
  const manifest = parse(text, errors, { allowTrailingComma: true });
  if (errors.length > 0) {
    const reason = printParseErrorCode(errors[0].error);
    throw new Error(`${file}: ${reason} at offset ${errors[0].offset}`);
  }
  if (!manifest || Array.isArray(manifest) || typeof manifest !== "object") {
    throw new Error(`${file}: expected an object of source-to-skill mappings`);
  }

  return Object.entries(manifest).map(([source, selected]) => {
    if (!source.trim()) throw new Error(`${file}: source names cannot be empty`);
    if (source !== source.trim()) {
      throw new Error(`${file}: source names must not start or end with whitespace`);
    }
    if (!Array.isArray(selected) || selected.length === 0) {
      throw new Error(`${file}: "${source}" must select at least one skill`);
    }
    for (const skill of selected) {
      if (typeof skill !== "string" || !skill.trim()) {
        throw new Error(`${file}: "${source}" contains an invalid skill name`);
      }
      if (skill.trim() === "*") {
        throw new Error(`${file}: "${source}" must name its skills instead of selecting "*"`);
      }
    }
    if (/^~[\\/]/.test(source)) {
      throw new Error(
        `${file}: "${sanitizeDiagnostic(source)}" must be an absolute path; the installer does not expand ~`,
      );
    }
    if (/^[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+$/i.test(source)) {
      const url = new URL(source);
      if (["http:", "git+http:", "git:"].includes(url.protocol)) {
        const scheme = url.protocol === "git:" ? "git://" : "HTTP";
        throw new Error(
          `${file}: use an authenticated HTTPS or SSH source instead of plaintext ${scheme}`,
        );
      }
      const userinfoAllowed = !["https:", "git+https:"].includes(url.protocol);
      if (!userinfoAllowed && (url.username || url.password)) {
        throw new Error(
          `${file}: use Git credentials instead of embedding them in "${sanitizeDiagnostic(source)}"`,
        );
      }
    }

    let ref;
    let base = source;
    if (!isLocalSource(source)) {
      if (/\s/.test(source)) {
        throw new Error(`${file}: remote source names must not contain whitespace`);
      }
      const at = source.lastIndexOf("@");
      const pin = at > 0 ? source.slice(at + 1) : "";
      if (!COMMIT.test(pin)) {
        throw new Error(
          `${file}: "${sanitizeDiagnostic(source)}" must pin a full 40-character commit SHA after @`,
        );
      }
      // Pass the pin as a ref: the installer only parses `@sha` on shorthand
      // sources, and leaves it inside URL paths.
      base = source.slice(0, at);
      ref = pin.toLowerCase();
    }

    return {
      source: base,
      skills: [...new Set(selected)],
      scope,
      cwd: path.dirname(file),
      ...(ref ? { ref } : {}),
    };
  });
}

/** Global declarations win; a project must never shadow a global skill ID. */
export function mergeDeclarations(declarations) {
  const selected = new Map();
  const overrides = [];

  for (const declaration of declarations) {
    for (const skill of declaration.skills) {
      const candidate = {
        source: declaration.source,
        skill,
        scope: declaration.scope,
        cwd: declaration.cwd,
        ...(declaration.ref ? { ref: declaration.ref } : {}),
      };
      const id = skillKey(skill);
      const previous = selected.get(id);
      if (!previous) {
        selected.set(id, candidate);
        continue;
      }
      if (previous.source === candidate.source && previous.ref === candidate.ref) continue;
      if (previous.scope === "global" && candidate.scope === "project") {
        overrides.push({ skill, from: candidate.source, to: previous.source, ignored: true });
        continue;
      }
      overrides.push({ skill, from: previous.source, to: candidate.source });
      selected.set(id, candidate);
    }
  }

  return { actions: [...selected.values()], overrides };
}

/** Fetch a source once per scope and install all selected skills together. */
export function groupActions(actions) {
  const groups = new Map();
  for (const action of actions) {
    const key = JSON.stringify([action.scope, action.source, action.ref, action.cwd]);
    const existing = groups.get(key);
    if (existing) existing.skills.push(action.skill);
    else {
      groups.set(key, {
        source: action.source,
        scope: action.scope,
        cwd: action.cwd,
        ...(action.ref ? { ref: action.ref } : {}),
        skills: [action.skill],
      });
    }
  }
  return [...groups.values()].sort((left, right) =>
    left.scope === right.scope ? 0 : left.scope === "global" ? -1 : 1,
  );
}
