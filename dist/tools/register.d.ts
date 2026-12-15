// Modified for Memory LanceDB Pro · Workspaces by tsist (2026). See NOTICE and MODIFICATIONS.md.
/**
 * Tool Registration - Minimal Implementation
 *
 * Phase 2+5 wiring - wraps tool functions into AgentTool format.
 * Uses plain JSON Schema for parameters (no TypeBox dependency).
 */
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import { MemoryPluginConfig } from "../config/schema.js";
import { MemoryBackendConfig } from "../config/resolve-backend-config.js";
/**
 * Tool registration context.
 */
export interface ToolRegistrationContext {
    config: MemoryPluginConfig;
    backendConfig: MemoryBackendConfig;
}
/**
 * Initialize tool context (called by plugin register).
 */
export declare function initializeToolContext(context: ToolRegistrationContext): Promise<void>;
/**
 * Close tool context (called by plugin reload/cleanup).
 */
export declare function closeToolContext(): Promise<void>;
/**
 * Register all memory tools with OpenClaw.
 *
 * @param registerTool - OpenClaw registerTool function
 * @param options - Registration options
 */
export declare function registerAllMemoryTools(registerTool: OpenClawPluginApi["registerTool"], options?: {
    getConfig?: () => MemoryPluginConfig;
    enableManagementTools?: boolean;
    enableAliases?: boolean;
}): void;
export {};
