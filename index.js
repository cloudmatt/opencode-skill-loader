import { sanitizeDiagnostic } from "./src/diagnostics.js";
import { syncSkills } from "./src/loader.js";

export default {
  id: "opencode-skill-loader",

  async setup(ctx) {
    const result = await syncSkills(ctx);
    for (const warning of result.warnings) {
      console.warn(`[skill-loader] ${sanitizeDiagnostic(warning)}`);
    }
    for (const override of result.overrides) {
      console.warn(
        override.ignored
          ? `[skill-loader] ignoring ${sanitizeDiagnostic(override.from)} for ` +
            `"${sanitizeDiagnostic(override.skill)}"; ${sanitizeDiagnostic(override.to)} wins`
          : `[skill-loader] ${sanitizeDiagnostic(override.to)} overrides ` +
            `${sanitizeDiagnostic(override.from)} for "${sanitizeDiagnostic(override.skill)}"`,
      );
    }
    for (const error of result.errors) {
      console.error(`[skill-loader] ${sanitizeDiagnostic(error)}`);
    }
    if (result.skills.length > 0) {
      console.log(`[skill-loader] registered ${result.skills.length} skills`);
    }
  },
};
