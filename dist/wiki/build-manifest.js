// Modified for Memory LanceDB Pro · Workspaces by tsist (2026). See NOTICE and MODIFICATIONS.md.
/**
 * Build Manifest — P2 增量构建文件指纹追踪
 *
 * 维护 .openclaw-wiki/cache/build-manifest.json，记录每个 wiki 文件的
 * mtime + contentHash，用于增量构建时的变更检测。
 *
 * 变更分类：added / modified / deleted / unchanged
 */
import * as fs from 'fs';
import * as path from 'path';
import { writeAtomic } from './wiki-lock.js';
import { createHash } from 'node:crypto';

// ============================================================================
// Constants
// ============================================================================

const MANIFEST_REL = '.openclaw-wiki/cache/build-manifest.json';

// Directories to skip during vault scanning (same as digest-compiler)
const SKIP_DIRS = new Set([
    '.openclaw-wiki', 'graphify-out', 'legacy', 'memory-vaults',
    '_media', 'archive', 'templates', 'node_modules', '.git', '__pycache__',
]);

// ============================================================================
// Manifest I/O
// ============================================================================

/**
 * Get manifest file path for a vault.
 */
function manifestPath(vaultPath) {
    return path.join(vaultPath, MANIFEST_REL);
}

/**
 * Load build manifest from disk.
 * Returns null if not found or invalid.
 *
 * @param {string} vaultPath - Wiki vault root
 * @returns {{ lastBuildAt: string, buildType: string, files: Record<string, {mtime: string, contentHash: string, size: number}> } | null}
 */
export function loadManifest(vaultPath) {
    const mp = manifestPath(vaultPath);
    if (!fs.existsSync(mp)) return null;
    try {
        const raw = fs.readFileSync(mp, 'utf8');
        const data = JSON.parse(raw);
        if (!data || typeof data !== 'object' || !data.files) return null;
        return data;
    } catch {
        return null;
    }
}

/**
 * Save build manifest to disk.
 *
 * @param {string} vaultPath - Wiki vault root
 * @param {object} manifest - Manifest data
 */
export function saveManifest(vaultPath, manifest) {
    const mp = manifestPath(vaultPath);
    const dir = path.dirname(mp);
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
    }
    writeAtomic(mp, JSON.stringify(manifest));
}

// ============================================================================
// File Fingerprinting
// ============================================================================

/**
 * Compute content hash for a file.
 */
export function fileStamp(stat) {
    return [stat.size, stat.mtimeMs, stat.ctimeMs, stat.ino].join('/');
}

export function scanVaultFingerprints(vaultPath, previous={}, changedText=new Map()) {
    const fingerprints = Object.create(null);
    const visit = (folder, prefix) => {
        for (const entry of fs.readdirSync(folder,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))) {
            const name=entry.name;
            if (name.startsWith('.') || entry.isSymbolicLink()) continue;
            const file=path.join(folder,name);
            const rel=prefix ? prefix+'/'+name : name;
            if (entry.isDirectory()) {
                if (!SKIP_DIRS.has(name)) visit(file,rel);
                continue;
            }
            // Generated navigation files and templates are not user articles.
            if (!entry.isFile() || !name.endsWith('.md') || name.startsWith('_') || rel==='INDEX.md') continue;
            const stat=fs.statSync(file);
            const stamp=fileStamp(stat);
            if (previous[rel]?.stamp===stamp) {
                fingerprints[rel]=previous[rel];
                continue;
            }
            const raw=fs.readFileSync(file,'utf8');
            if (fileStamp(fs.statSync(file))!==stamp) throw new Error('WIKI_CHANGED_DURING_READ');
            const contentHash=createHash('sha256').update(raw).digest('hex');
            if (contentHash!==previous[rel]?.contentHash) changedText.set(rel,raw);
            fingerprints[rel]={stamp,contentHash,size:stat.size,mtime:stat.mtime.toISOString()};
        }
    };
    visit(vaultPath,'');
    return fingerprints;
}

// ============================================================================
// Change Detection
// ============================================================================

/**
 * Detect changes between old manifest and current vault state.
 *
 * @param {string} vaultPath - Wiki vault root
 * @returns {{ added: string[], modified: string[], deleted: string[], unchanged: string[], current: Record<string, object>, hasChanges: boolean }}
 */
export function detectChanges(vaultPath, oldManifest = loadManifest(vaultPath), changedText) {
    const currentFingerprints = scanVaultFingerprints(vaultPath,oldManifest?.files,changedText);

    const added = [];
    const modified = [];
    const unchanged = [];
    const deleted = [];

    // If no old manifest, everything is "added" (first build)
    if (!oldManifest) {
        return {
            added: Object.keys(currentFingerprints),
            modified: [],
            deleted: [],
            unchanged: [],
            current: currentFingerprints,
            hasChanges: Object.keys(currentFingerprints).length > 0,
        };
    }

    const oldFiles = oldManifest.files || {};

    // Detect added and modified
    for (const [relPath, fp] of Object.entries(currentFingerprints)) {
        const oldFp = oldFiles[relPath];
        if (!oldFp) {
            added.push(relPath);
        } else if (oldFp.contentHash !== fp.contentHash) {
            modified.push(relPath);
        } else {
            unchanged.push(relPath);
        }
    }

    // Detect deleted
    for (const relPath of Object.keys(oldFiles)) {
        if (!currentFingerprints[relPath]) {
            deleted.push(relPath);
        }
    }

    return {
        added,
        modified,
        deleted,
        unchanged,
        current: currentFingerprints,
        hasChanges: added.length > 0 || modified.length > 0 || deleted.length > 0,
    };
}

/**
 * Build and save a new manifest from current vault state.
 *
 * @param {string} vaultPath - Wiki vault root
 * @param {string} buildType - 'full' or 'incremental'
 * @returns {object} The saved manifest
 */
export function buildAndSaveManifest(vaultPath, buildType = 'full') {
    const fingerprints = scanVaultFingerprints(vaultPath);
    const manifest = {
        lastBuildAt: new Date().toISOString(),
        buildType,
        files: fingerprints,
    };
    saveManifest(vaultPath, manifest);
    return manifest;
}
