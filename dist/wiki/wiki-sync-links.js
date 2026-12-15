// Modified for Memory LanceDB Pro · Workspaces by tsist (2026). See NOTICE and MODIFICATIONS.md.
/**
 * Wiki Sync Links - 反向链接同步
 *
 * 对照 Python wiki-sync-links.py 实现
 */
import * as fs from 'fs';
import {withWikiLock,writeAtomic} from './wiki-lock.js';
import { extractFrontMatter, extractLinks } from './wiki-extractor.js';
import { readLinkPages } from './wiki-links.js';
import * as path from 'path';
import { WIKI_CATEGORIES, } from './types.js';
import { WIKI_ROOT, normalizeLinkTarget } from './wiki-store.js';
// ============================================================================
// Constants (对照 Python wiki-sync-links.py)
// ============================================================================
const START = '<!-- AUTO-BACKLINKS:START -->';
const END = '<!-- AUTO-BACKLINKS:END -->';
const HEADER = '## 反向链接';
// ============================================================================
// Extract Wiki Links
// ============================================================================
/**
 * 提取文档中的 Wiki 链接（对照 Python wiki-sync-links.py extract_links）
 *
 * Pattern: [[target]] or [[target|display]]
 */
export function extractWikiLinks(content) {
    return extractLinks(content).map(link => normalizeLinkTarget(link.target));
}
// ============================================================================
// Inject Backlinks
// ============================================================================
const NONE = '- （暂无）';
const AUTO_LINK = /^- \[\[([^\[\]|\r\n#]+)\]\]$/;
function invalidBlock() {
    throw Error('Malformed automatic backlinks');
}

// Only whole, generated blocks are replaceable. Keep offsets into the original
// string so Markdown hard breaks, adjacent content and line endings survive.
function findBlocks(content) {
    const blocks = [];
    let open = null, header = -1, fence = null;
    for (const line of content.matchAll(/([^\r\n]*)(\r*\n|\r|$)/g)) {
        const [, text, eol] = line;
        const marker = /<!--\s*AUTO-BACKLINKS\b/i.test(text);
        const delimiter = /^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(text);
        if (fence) {
            if (marker) invalidBlock();
            if (delimiter && delimiter[1][0] === fence[0] &&
                delimiter[1].length >= fence.length && !delimiter[2].trim()) fence = null;
            continue;
        }
        if (open) {
            if (text === END) {
                // A legacy template left an empty initial pair before the generated block.
                if (!open.rows.length && blocks.length) invalidBlock();
                blocks.push({ ...open, rowsEnd: line.index, end: line.index + END.length });
                open = null;
            } else {
                if (marker || !eol) invalidBlock();
                if (!text.trim()) continue;
                if (open.rows[0] === NONE) invalidBlock();
                const link = AUTO_LINK.exec(text);
                if (text === NONE ? open.rows.length : !link || !link[1].trim()) invalidBlock();
                open.rows.push(text);
            }
        } else if (marker) {
            if (text !== START || !eol) invalidBlock();
            open = { start: header < 0 ? line.index : header, rowsStart: line.index + text.length + eol.length, rows: [], eol };
        } else if (delimiter) {
            fence = delimiter[1];
        }
        if (text.trim()) header = text === HEADER ? line.index : -1;
    }
    if (open || (!blocks.length && fence) || (blocks.length === 1 && !blocks[0].rows.length)) invalidBlock();
    return blocks;
}

function injectBacklinks(content, backlinks) {
    const rows = backlinks.length ? backlinks.map(link => '- [[' + link + ']]') : [NONE];
    if (backlinks.length && rows.some(row => !AUTO_LINK.test(row))) invalidBlock();
    const blocks = findBlocks(content);
    if (!blocks.length) {
        const nl = content.match(/\r*\n|\r/)?.[0] || '\n';
        const gap = !content ? '' : /[\r\n]$/.test(content) ? nl : nl + nl;
        return content + gap + [HEADER, START, ...rows, END, ''].join(nl);
    }
    const [first, ...duplicates] = blocks;
    const originalRows = content.slice(first.rowsStart, first.rowsEnd);
    const updatedRows = first.rows.length === rows.length && rows.every((row, i) => row === first.rows[i])
        ? originalRows : rows.join(first.eol) + first.eol;
    const parts = [content.slice(0, first.rowsStart), updatedRows];
    let at = first.rowsEnd;
    for (const block of duplicates) {
        parts.push(content.slice(at, block.start));
        at = block.end;
    }
    return parts.join('') + content.slice(at);
}
// ============================================================================
// Sync Backlinks
// ============================================================================
/**
 * 同步所有反向链接（对照 Python wiki-sync-links.py main）
 *
 * @returns 更新的文档数量
 */
export async function syncBacklinks() {
    return withWikiLock(WIKI_ROOT,syncLocked);
}
async function syncLocked() {
    const { pages, resolve } = readLinkPages(WIKI_ROOT, extractFrontMatter);
    const incoming = new Map();
    for (const [source, raw] of pages) {
        for (const { target } of extractLinks(raw)) {
            const dest = resolve(source, target);
            if (!dest || dest === source) continue;
            if (!incoming.has(dest)) incoming.set(dest, new Set());
            incoming.get(dest).add(source.slice(0, -3));
        }
    }
    // Read nested sources but keep writes limited to first-level category pages.
    // Validate every block before writing the first page.
    const changes = [];
    for (const [name, content] of pages) {
        const parts = name.split('/');
        if (parts.length !== 2 || !WIKI_CATEGORIES.includes(parts[0])) continue;
        const docFullPath = path.join(WIKI_ROOT, name);
        const backlinks = Array.from(incoming.get(name) || []).sort();
        const updated = injectBacklinks(content, backlinks);
        if (updated !== content) changes.push({ docFullPath, content, updated });
    }
    for (const { docFullPath, content, updated } of changes) {
        if (path.relative(docFullPath, fs.realpathSync(docFullPath)) ||
            fs.readFileSync(docFullPath, 'utf8') !== content) throw Error('WIKI_PAGE_CHANGED');
        writeAtomic(docFullPath, updated);
    }
    return changes.length;
}
