import path from 'node:path';
import { CATEGORY_SINGULAR_TO_PLURAL } from './types.js';
import { scanVaultFingerprints } from './build-manifest.js';

// Only resolve names from the same article set used by the graph. No filesystem
// probes based on user-supplied targets, even for source-relative paths.
export function createLinkResolver(pages) {
    const paths = new Map(), stems = new Map(), titles = new Map();
    const unique = (map, key, name) => map.set(key, map.has(key) ? null : name);
    for (const [name, title] of pages) {
        const key = name.slice(0, -3);
        paths.set(key, name);
        unique(stems, path.posix.basename(key), name);
        if (title) unique(titles, String(title), name);
    }
    return (source, target) => {
        const raw = String(target ?? '').trim().replace(/\\/g, '/');
        if (raw.startsWith('#')) return source || null;
        const key = raw.split('#')[0].trim().replace(/\.md$/, '');
        if (!key || key.startsWith('/') || key.endsWith('/') || /^[a-z]:/i.test(key)) return null;
        const local = path.posix.join(path.posix.dirname(source || '.'), key);
        if (key.includes('/')) {
            if (key.startsWith('./') || key.startsWith('../')) return paths.get(local) ?? null;
            return paths.get(key) ?? paths.get(local) ?? null;
        }
        if (paths.has(local)) return paths.get(local);
        if (stems.has(key)) return stems.get(key);
        // Old built-in templates prefixed the exact slug with wiki-<kind>-.
        // Never guess an unrelated category, a suffix or a fuzzy title.
        const legacy = /^wiki-([a-z]+)-(.+)$/.exec(key);
        if (legacy && Object.hasOwn(CATEGORY_SINGULAR_TO_PLURAL, legacy[1])) {
            return paths.get(CATEGORY_SINGULAR_TO_PLURAL[legacy[1]] + '/' + legacy[2]) ?? null;
        }
        return titles.get(key) ?? null;
    };
}

export function readLinkPages(root, frontMatter) {
    const pages = new Map();
    scanVaultFingerprints(root, {}, pages);
    const resolve = createLinkResolver(Array.from(pages, ([name, raw]) =>
        [name, frontMatter(raw)?.title || path.posix.basename(name, '.md')]));
    return { pages, resolve };
}
