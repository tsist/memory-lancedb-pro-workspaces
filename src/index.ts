// Modified for Memory LanceDB Pro · Workspaces by tsist (2026). See NOTICE and MODIFICATIONS.md.
/** Type-check the same entry point that the host loads. Runtime JS is maintained in dist/. */
import type { OpenClawPluginDefinition } from "openclaw/plugin-sdk/plugin-entry";
import plugin from "../dist/index.js";

export default plugin satisfies OpenClawPluginDefinition;
