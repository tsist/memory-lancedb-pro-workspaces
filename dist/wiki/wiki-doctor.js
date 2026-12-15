// Modified for Memory LanceDB Pro · Workspaces by tsist (2026). See NOTICE and MODIFICATIONS.md.
/**
 * Wiki Doctor - Wiki 健康检查
 *
 * 对照 Python wiki_ops.py doctor 功能
 * M4 增强：图质量分析（references 维度孤岛/标签覆盖/枢纽中心性）
 */
import * as fs from 'fs';
import * as path from 'path';
import { WIKI_CATEGORIES, } from './types.js';
import { WIKI_ROOT } from './wiki-store.js';
import { extractLinks, extractFrontMatter } from './wiki-extractor.js';
import { readLinkPages } from './wiki-links.js';
import {localGraphState} from './wiki-graph.js';
import { loadGraphCached, } from './wiki-traverse.js';
// ============================================================================
// Health Check
// ============================================================================
/**
 * 检查 Wiki 健康状态
 *
 * 检查项:
 * 1. 核心文件存在性（INDEX.md, 各分类 _INDEX.md）
 * 2. 坏链检测（[[wikilinks]] 指向不存在的目标）
 * 3. 图谱新鲜度（graph.json 是否过期）
 */
export async function checkWikiHealth() {
    const missingFiles = [];
    const brokenLinks = [];
    // 1. Check core files
    const coreFiles = [
        'INDEX.md',
        ...WIKI_CATEGORIES.map(c => path.join(c, '_INDEX.md')),
    ];
    for (const file of coreFiles) {
        const fullPath = path.join(WIKI_ROOT, file);
        if (!fs.existsSync(fullPath)) {
            missingFiles.push(file);
        }
    }
    // 2. Check broken links
    const brokenLinkCount = await detectBrokenLinks(brokenLinks);
    // 3. Check graph freshness
    const graphResult = localGraphState(WIKI_ROOT);
    // Determine overall health
    const healthy = missingFiles.length === 0 && brokenLinkCount === 0 && !graphResult.stale;
    return {
        coreFilesOk: missingFiles.length === 0,
        missingFiles,
        brokenLinkCount,
        brokenLinks,
        graphStale: graphResult.stale,
        graphStaleReason: graphResult.reason,
        healthy,
    };
}
// ============================================================================
// Graph Quality Analysis (M4)
// ============================================================================
/**
 * 图质量分析：references 维度的真实连通性指标
 *
 * 背景：全边度数被 contains 边（78%）主导，无法反映文档间真实互联。
 * 本函数只看 references/tagged_with 维度：
 *   1. 孤岛文档：零 references 出入边的 document
 *   2. tag 覆盖率：有 ≥1 条 tagged_with 出边的 document 占比
 *   3. 枢纽中心性：references 总度数 top-20 的 document
 */
export async function analyzeGraphQuality() {
    let graph;
    try {
        graph = await loadGraphCached();
    }
    catch {
        return { available: false, reason: 'graph.json 不可用' };
    }
    const documents = graph.nodes.filter(n => n.nodeType === 'document');
    const docById = new Map(documents.map(d => [d.id, d]));
    // references 维度度数
    const refDegree = new Map(); // docId -> {out, in}
    for (const d of documents)
        refDegree.set(d.id, { out: 0, in: 0 });
    const taggedDocs = new Set();
    for (const e of graph.edges) {
        const rel = e.relation || e.type;
        if (rel === 'references') {
            if (refDegree.has(e.source))
                refDegree.get(e.source).out++;
            if (refDegree.has(e.target))
                refDegree.get(e.target).in++;
        }
        else if (rel === 'tagged_with') {
            if (docById.has(e.source))
                taggedDocs.add(e.source);
        }
    }
    // 孤岛文档（references 出入度均为 0）
    const isolated = documents
        .filter(d => {
        const deg = refDegree.get(d.id);
        return deg && deg.out === 0 && deg.in === 0;
    })
        .map(d => ({ id: d.id, label: d.label, category: d.metadata?.category }));
    // 枢纽 top-20（references 总度数）
    const topHubs = [...refDegree.entries()]
        .map(([id, deg]) => ({
        id,
        label: docById.get(id)?.label ?? id,
        degree: deg.out + deg.in,
        out: deg.out,
        in: deg.in,
    }))
        .filter(x => x.degree > 0)
        .sort((a, b) => b.degree - a.degree)
        .slice(0, 20);
    return {
        available: true,
        totalDocuments: documents.length,
        isolatedCount: isolated.length,
        isolatedDocs: isolated.slice(0, 20),
        isolatedTruncated: isolated.length > 20,
        tagCoverage: {
            tagged: taggedDocs.size,
            total: documents.length,
            ratio: documents.length > 0 ? Number((taggedDocs.size / documents.length).toFixed(3)) : 0,
        },
        topHubs,
    };
}
// ============================================================================
// Broken Link Detection
// ============================================================================
// Navigation and template files are valid destinations, never source articles.
// Resolve only explicit, canonical vault paths without following directory links.
function navigationExists(target) {
    const key = target.split('#')[0].trim().replace(/\\/g, '/').replace(/\.md$/, '');
    const parts = key.split('/');
    const allowed = key === 'INDEX' ||
        (parts.length === 2 && WIKI_CATEGORIES.includes(parts[0]) && parts[1] === '_INDEX') ||
        (parts.length >= 2 && parts[0] === 'templates');
    if (!allowed || parts.some(p => !p || p.startsWith('.') || p.includes(':'))) return false;
    parts[parts.length - 1] += '.md';
    let dir = WIKI_ROOT;
    for (const [i, part] of parts.entries()) {
        const entry = fs.readdirSync(dir, { withFileTypes: true }).find(e => e.name === part);
        if (!entry || entry.isSymbolicLink()) return false;
        if (i === parts.length - 1) return entry.isFile();
        if (!entry.isDirectory()) return false;
        dir = path.join(dir, part);
    }
    return false;
}

// Report a bounded sample but count every unresolved authored link.
async function detectBrokenLinks(brokenLinks) {
    const { pages, resolve } = readLinkPages(WIKI_ROOT, extractFrontMatter);
    let count = 0;
    for (const [source, raw] of pages) {
        for (const { target } of extractLinks(raw)) {
            if (resolve(source, target) || navigationExists(target)) continue;
            count++;
            if (brokenLinks.length < 20) brokenLinks.push({ source, target });
        }
    }
    return count;
}
// ============================================================================
// Utility Functions
// ============================================================================
/**
 * 格式化健康报告
 */
export function formatHealthReport(result) {
    const lines = [];
    lines.push('='.repeat(50));
    lines.push('Wiki 健康检查报告');
    lines.push('='.repeat(50));
    // Core files
    lines.push('\n## 核心文件检查');
    if (result.coreFilesOk) {
        lines.push('✅ 所有核心文件存在');
    }
    else {
        lines.push(`❌ 缺失文件: ${result.missingFiles.join(', ')}`);
    }
    // Broken links
    lines.push('\n## 坏链检测');
    if (result.brokenLinkCount === 0) {
        lines.push('✅ 无坏链');
    }
    else {
        lines.push(`❌ 发现 ${result.brokenLinkCount} 个坏链`);
        for (const link of result.brokenLinks) {
            lines.push(`   - ${link.source} → ${link.target}`);
        }
        if (result.brokenLinkCount > result.brokenLinks.length) {
            lines.push(`   ... 还有 ${result.brokenLinkCount - result.brokenLinks.length} 个`);
        }
    }
    // Graph freshness
    lines.push('\n## 图谱新鲜度');
    if (!result.graphStale) {
        lines.push('✅ 图谱是最新的');
    }
    else {
        lines.push(`⚠️  图谱过期: ${result.graphStaleReason}`);
    }
    // Overall
    lines.push('\n## 总体状态');
    if (result.healthy) {
        lines.push('✅ Wiki 健康状态良好');
    }
    else {
        lines.push('❌ Wiki 存在问题，建议运行修复命令');
    }
    return lines.join('\n');
}
