// Modified for Memory LanceDB Pro · Workspaces by tsist (2026). See NOTICE and MODIFICATIONS.md.
/**
 * Wiki Vector Index — P1 向量检索索引
 *
 * 独立的 wiki_pages LanceDB 表，为 wiki corpus supplement 提供语义检索能力。
 * 与 memories 表完全隔离，不影响 memory_recall。
 *
 * 设计决策：
 * - 整页 embedding（197 页 → 197 条记录）
 * - 独立表，同一 LanceDB dbPath
 * - 惰性连接（第一次 search/index 时建立）
 * - 降级策略：embedding 不可用时回退关键词+图谱
 */
import * as fs from 'fs';
import { withWikiLock } from './wiki-lock.js';
import * as path from 'path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { embedMultimodal, isZeroVector, cosineSimilarity } from '../retrieval/embedder.js';

// LanceDB dynamic import (same pattern as lancedb-store.js)
const require = createRequire(import.meta.url);
let lancedbModule = null;
async function loadLanceDB() {
    if (!lancedbModule) {
        try { process.report.excludeNetwork = true; } catch { /* Node < 22 */ }
        lancedbModule = require('@lancedb/lancedb');
    }
    return lancedbModule;
}

// Arrow imports for schema (deferred to avoid import issues)
let arrowModule = null;
async function loadArrow() {
    if (!arrowModule) {
        arrowModule = require('apache-arrow');
    }
    return arrowModule;
}

// ============================================================================
// Constants
// ============================================================================

const WIKI_TABLE_NAME = 'wiki_pages';
const DEFAULT_EMBEDDING_DIM = 2560;

// Directories to skip during vault scanning (same as digest-compiler)
const SKIP_DIRS = new Set([
    '.openclaw-wiki', 'graphify-out', 'legacy', 'memory-vaults',
    '_media', 'archive', 'templates', 'node_modules', '.git', '__pycache__',
]);

// ============================================================================
// Schema
// ============================================================================

async function makeWikiPagesSchema(dim) {
    const arrow = await loadArrow();
    return new arrow.Schema([
        new arrow.Field('id', new arrow.Utf8(), false),
        new arrow.Field('path', new arrow.Utf8(), false),
        new arrow.Field('title', new arrow.Utf8(), false),
        new arrow.Field('content', new arrow.Utf8(), false),
        new arrow.Field('embedding', new arrow.FixedSizeList(dim, new arrow.Field('item', new arrow.Float32(), true)), true),
        new arrow.Field('category', new arrow.Utf8(), false),
        new arrow.Field('tags', new arrow.Utf8(), false),
        new arrow.Field('updatedAt', new arrow.Utf8(), false),
        new arrow.Field('metadata', new arrow.Utf8(), false),
    ]);
}

// ============================================================================
// Connection Management (lazy singleton)
// ============================================================================

const sessions=new Map();
// Each database owns a separate handle. Opening a second vault must not close an in-flight write.
export async function ensureWikiVectorTable(config) {
    if (!config?.dbPath) return null;
    const key=path.resolve(config.dbPath);
    let session=sessions.get(key);
    if(!session) {
        session={};
        sessions.set(key,session);
        session.ready=doEnsureTable(config,session).catch(()=>{
            if(sessions.get(key)===session)sessions.delete(key);
            session.db?.close();
            return null;
        });
    }
    return session.ready;
}
async function doEnsureTable(config,session) {
    const dbPath = config?.dbPath;
    if (!dbPath || typeof dbPath !== 'string') {
        return null; // No dbPath — vector search unavailable, caller falls back
    }
    const lancedb = await loadLanceDB();
    const dim = config.embeddingDimension ?? DEFAULT_EMBEDDING_DIM;

    const db = await lancedb.connect(dbPath, {
        readConsistencyInterval: 0,
    });

    session.db=db;
    let table;
    try {
        table = await db.openTable(WIKI_TABLE_NAME);
    } catch {
        // Table doesn't exist — create empty
        const schema = await makeWikiPagesSchema(dim);
        try {
            table = await db.createEmptyTable(WIKI_TABLE_NAME, schema, { existOk: true });
        } catch (createErr) {
            if (String(createErr).includes('already exists')) {
                table = await db.openTable(WIKI_TABLE_NAME);
            } else {
                throw createErr;
            }
        }
    }

    // Create BITMAP index on category (low cardinality)
    try {
        const indices = await table.listIndices();
        const existingColumns = new Set();
        for (const idx of indices) {
            if (idx.columns) {
                for (const col of idx.columns) existingColumns.add(col);
            }
        }
        if (!existingColumns.has('category')) {
            await table.createIndex('category', { config: lancedb.Index.bitmap() });
        }
    } catch { /* non-critical */ }

    session.table=table;
    return table;
}

/**
 * Reset connection state (for testing or config changes).
 */
export function resetWikiVectorState() {
    for(const session of sessions.values()){session.table?.close();session.db?.close();}
    sessions.clear();
}

// ============================================================================
// Vault Scanning (reused pattern from digest-compiler)
// ============================================================================

function scanVaultFiles(vaultPath) {
    const results = [];
    if (!fs.existsSync(vaultPath)) return results;

    function scanDir(dirPath, prefix) {
        if (!fs.existsSync(dirPath)) return;
        const entries = fs.readdirSync(dirPath, { withFileTypes: true });
        for (const entry of entries) {
            const fullPath = path.join(dirPath, entry.name);
            const relPath = prefix ? path.join(prefix, entry.name).replace(/\\/g, '/') : entry.name;
            if (entry.isDirectory()) {
                if (!SKIP_DIRS.has(entry.name) && !entry.name.startsWith('.')) {
                    scanDir(fullPath, relPath);
                }
                continue;
            }
            if (entry.isFile() && entry.name.endsWith('.md') && !entry.name.startsWith('_')) {
                results.push(relPath);
            }
        }
    }

    const topEntries = fs.readdirSync(vaultPath, { withFileTypes: true });
    for (const entry of topEntries) {
        if (entry.isDirectory() && !SKIP_DIRS.has(entry.name) && !entry.name.startsWith('.')) {
            scanDir(path.join(vaultPath, entry.name), entry.name);
        }
    }
    return results;
}

function parseFrontMatterLocal(content) {
    if (!content.startsWith('---')) return null;
    const parts = content.split('---');
    if (parts.length < 3) return null;
    const yamlContent = parts[1].trim();
    const metadata = {};
    for (const line of yamlContent.split('\n')) {
        if (!line.includes(':')) continue;
        const colonIdx = line.indexOf(':');
        const key = line.substring(0, colonIdx).trim();
        const value = line.substring(colonIdx + 1).trim();
        if (key === 'tags') {
            if (value.startsWith('[') && value.endsWith(']')) {
                metadata.tags = value.slice(1, -1).split(',').map(t => t.trim().replace(/^["']|["']$/g, '')).filter(t => t.length > 0);
            }
        } else if (key === 'confidence') {
            metadata.confidence = parseFloat(value);
        } else {
            metadata[key] = value;
        }
    }
    if (!metadata.title || !metadata.category) return null;
    return {
        title: metadata.title,
        category: metadata.category,
        tags: metadata.tags || [],
        status: metadata.status || 'draft',
        agent: metadata.agent,
        confidence: metadata.confidence,
        created: metadata.created,
        updated: metadata.updated,
    };
}

function extractBody(content) {
    if (!content.startsWith('---')) return content;
    const parts = content.split('---');
    if (parts.length < 3) return content;
    return parts.slice(2).join('---').trim();
}

// ============================================================================
// Indexing
// ============================================================================

/**
 * Generate stable ID for a wiki page.
 */
export function wikiPageId(relativePath) {
    return createHash('sha256').update(relativePath).digest('hex').slice(0, 16);
}

function withoutAttachments(raw) {
    return raw.split(/\r?\n/).filter(line=>!line.includes('<!-- wiki-media:')).join('\n').trim();
}
const hash = text => createHash('sha256').update(text).digest('hex');
const meta = raw => {try {return JSON.parse(raw??'{}')||{};} catch {return {};}};
function modelKey(config) {
    const e=config.embedding??{};
    return hash(JSON.stringify([e.provider??'dashscope',e.model??'',config.embeddingDimension??DEFAULT_EMBEDDING_DIM,e.nativeDimension??null,e.baseUrl??e.embeddingBaseUrl??null]));
}
function pageAt(root,rel) {
    if(!rel || typeof rel!=='string' || !rel.endsWith('.md') || /(^|\/)(\.{1,2}|_media)(\/|$)|[:\\]|^\//i.test(rel)) throw Error('INVALID_PAGE');
    const file=path.join(root,rel);
    if(path.relative(root,fs.realpathSync(file))!==path.relative(root,file))throw Error('PAGE_LINK');
    const raw=fs.readFileSync(file,'utf8');
    const fm=parseFrontMatterLocal(raw);
    if(!fm)return null;
    const text=(fm.title+'\n'+extractBody(withoutAttachments(raw))).replace(/data:[^,\s]*;base64,[a-z0-9+\/=]+/gi,'[inline file]').slice(0,8000);
    return {id:wikiPageId(rel),path:rel,raw,fm,text,hash:hash(text)};
}
function vaultKey(root) {
    const canonical=fs.realpathSync(root);
    return hash(process.platform==='win32'?canonical.toLowerCase():canonical);
}
async function withExistingTable(config,fn) {
    if(!config?.dbPath || !fs.existsSync(config.dbPath)) return fn(null);
    const lance=await loadLanceDB();
    const db=await lance.connect(config.dbPath,{readConsistencyInterval:0});
    let table;
    try {
        if((await db.tableNames({limit:10000})).includes(WIKI_TABLE_NAME)) table=await db.openTable(WIKI_TABLE_NAME);
        return await fn(table);
    } finally {table?.close();db.close();}
}
function vectorRow(page,embedding,model,vault) {
    const {fm,raw}=page;
    return {
        id:page.id,path:page.path,title:fm.title,category:fm.category,tags:JSON.stringify(fm.tags),
        content:raw,embedding,updatedAt:fm.updated||new Date().toISOString(),
        metadata:JSON.stringify({status:fm.status,agent:fm.agent,confidence:fm.confidence,created:fm.created,
            fileSize:Buffer.byteLength(raw),textHash:page.hash,model,vault}),
    };
}
// Explicit, resumable vector maintenance. The existing table acts as the checkpoint.
// Successful rows are merged by stable id. Failed/changed rows remain pending. Never clear an index.
export async function indexWikiPages(config,vaultPath,options={}) {
    const root=fs.realpathSync(vaultPath);
    const dryRun=options.dryRun!==false;
    const limit=options.limit??20, concurrency=options.concurrency??2, timeout=options.timeoutMs??12000;
    if(!Number.isInteger(limit)||limit<1||limit>100 || !Number.isInteger(concurrency)||concurrency<1||concurrency>4 ||
        !Number.isInteger(timeout)||timeout<100||timeout>30000) throw Error('INVALID_VECTOR_OPTIONS');
    if(!config?.dbPath) return {success:false,error:'WIKI_DB_UNAVAILABLE'};
    const dim=config.embeddingDimension??DEFAULT_EMBEDDING_DIM;
    const paths=options.paths;
    if(paths!==undefined && (!Array.isArray(paths)||!paths.length||paths.length>100||paths.some(s=>typeof s!=='string')||options.purgeRemoved))
        throw Error('INVALID_VECTOR_PATHS');
    if(config.vault?.path && vaultKey(config.vault.path)!==vaultKey(root))return {success:false,error:'WIKI_VAULT_MISMATCH'};
    if(dryRun && !fs.existsSync(config.dbPath)) return sync(null);
    if(!dryRun)fs.mkdirSync(config.dbPath,{recursive:true});
    return withWikiLock(config.dbPath,async()=>{
        if(dryRun) return withExistingTable(config,sync);
        const table=await ensureWikiVectorTable(config);
        if(!table)return {success:false,error:'WIKI_TABLE_UNAVAILABLE'};
        return sync(table);
    },'wiki-vector-sync');
    async function sync(table) {
        if(table) {
            const schema=await table.schema();
            if(schema.fields.find(f=>f.name==='embedding')?.type?.listSize!==dim) return {success:false,error:'WIKI_VECTOR_DIMENSION_MISMATCH'};
        }
        const existing=new Map(),model=modelKey(config),vault=vaultKey(root);
        const rows=table?await table.query().select(['id','path','content','metadata']).toArray():[];
        for(const r of rows) {
            if(existing.has(r.id)||r.id!==wikiPageId(r.path)) return {success:false,error:'AMBIGUOUS_WIKI_VECTOR_ID',path:r.path};
            const owner=meta(r.metadata).vault;
            if(owner && owner!==vault) return {success:false,error:'WIKI_VAULT_MISMATCH'};
            existing.set(r.id,r);
        }
        const files=scanVaultFiles(root).sort(), seen=new Set(files), work=[], issues=[];
        if(paths?.some(p=>!seen.has(p)))return {success:false,error:'UNKNOWN_WIKI_PATH'};
        const obsolete=rows.filter(r=>!seen.has(r.path));
        const managed=obsolete.filter(r=>meta(r.metadata).vault===vault && /^[^:\/\\]+\/[^:\\]+\.md$/.test(r.path) &&
            !/(^|\/)\.{1,2}(\/|$)/.test(r.path));
        const out={success:true,dryRun,total:files.length,indexed:0,skipped:0,requests:0,reused:0,errors:0,removed:0,
            obsolete:obsolete.length,managedObsolete:managed.length,legacyUnverified:0,pending:0,issues};
        const issue=(rel,code)=>{out.errors++;out.success=false;if(issues.length<20)issues.push({path:rel,code});};
        for(const rel of files) {
            if(paths && !paths.includes(rel))continue;
            let page;
            try {page=pageAt(root,rel);}catch{issue(rel,'PAGE_UNREADABLE');continue;}
            if(!page){out.skipped++;continue;}
            const old=existing.get(page.id);
            const previous=meta(old?.metadata);
            const legacy=old&&!previous.model;
            if(legacy)out.legacyUnverified++;
            if(old&&old.content===page.raw&&(previous.model===model||legacy&&!options.refreshLegacy)) {out.skipped++;continue;}
            work.push({page,reuse:!!(previous.model===model&&previous.textHash===page.hash)});
        }
        out.pending=work.length;
        out.next=work.slice(0,limit).map(w=>w.page.path);
        out.hasMore=work.length>limit;
        out.remainingSample=work.slice(limit,limit+100).map(w=>w.page.path);
        if(dryRun)return out;
        const selected=work.slice(0,limit);
        const deadline=Date.now()+25000;
        let cursor=0;
        const worker=async()=>{
            while(cursor<selected.length && Date.now()<deadline) {
                const {page,reuse}=selected[cursor++];
                let embedding;
                if(reuse) {
                    try {
                        const row=(await table.query().select(['embedding']).where("id = '"+page.id+"'").limit(1).toArray())[0];
                        if(row?.embedding)embedding=Array.from(row.embedding);
                        if(!embedding || embedding.length!==dim || !embedding.every(Number.isFinite) || isZeroVector(embedding))throw Error();
                    } catch {issue(page.path,'VECTOR_REUSE_FAILED');continue;}
                }
                if(!embedding) {
                    out.requests++;
                    try {
                        const signal=AbortSignal.timeout(Math.max(1,Math.min(timeout,deadline-Date.now())));
                        const result=await embedMultimodal({text:page.text},{...config.embedding,dimension:dim,signal});
                        embedding=result?.embedding;
                        if(!embedding||embedding.length!==dim||!embedding.every(Number.isFinite)||isZeroVector(embedding)) throw Error();
                    } catch {issue(page.path,'EMBEDDING_FAILED');continue;}
                } else out.reused++;
                try {
                    await withWikiLock(root,async()=>{
                        if(pageAt(root,page.path)?.raw!==page.raw){issue(page.path,'PAGE_CHANGED');return;}
                        const result=await table.mergeInsert('id').whenMatchedUpdateAll().whenNotMatchedInsertAll()
                            .execute([vectorRow(page,embedding,model,vault)]);
                        if(result.numUpdatedRows+result.numInsertedRows!==1)throw Error();
                        out.indexed++;
                    });
                } catch {issue(page.path,'VECTOR_COMMIT_FAILED');}
            }
        };
        const done=await Promise.allSettled(Array.from({length:concurrency},worker));
        for(const result of done) if(result.status==='rejected')issue(null,'WORKER_FAILED');
        out.pending-=out.indexed;
        if(options.purgeRemoved===true && !out.errors && managed.length && existing.size>obsolete.length && files.length>0) {
            await withWikiLock(root,async()=>{
                const gone=managed.filter(r=>{
                    try {fs.lstatSync(path.join(root,r.path));return false;}catch(err){return err.code==='ENOENT';}
                }).slice(0,limit);
                if(!gone.length)return;
                await table.delete('id IN ('+gone.map(r=>"'"+r.id+"'").join(',')+')');
                out.removed=gone.length;
            });
        }
        out.hasMore=out.pending>0;
        return out;
    }
}

// Old embeddings may still exist when builds are local-only. Never return deleted or stale text.
function currentPage(row,config) {
    if(!config?.vault?.path)return false;
    try {
        const page=pageAt(config.vault.path,row.path);
        const md=meta(row.metadata);
        return !!page && (!md.vault || md.vault===vaultKey(config.vault.path)) && (!md.model || md.model===modelKey(config)) &&
            withoutAttachments(page.raw)===withoutAttachments(row.content);
    }catch{return false;}
}

/**
 * Remove specific wiki pages from the index.
 *
 * @param {object} config - Plugin config
 * @param {string[]} paths - Relative paths to remove
 */
export async function removeWikiPages(config, paths) {
    const table = await ensureWikiVectorTable(config);
    if (!table || !paths?.length) return { removed: 0 };

    let removed = 0;
    for (const relPath of paths) {
        try {
            const id = wikiPageId(relPath);
            await table.delete(`id = '${id}'`);
            removed++;
        } catch { /* non-critical */ }
    }
    return { removed };
}

/**
 * Get wiki vector index status.
 *
 * @param {object} config - Plugin config
 * @returns {Promise<{ available: boolean, count: number, lastIndexed?: string }>}
 */
export async function getWikiIndexStatus(config) {
    try {
        return await withExistingTable(config,async table=>{
            if(!table)return {available:false,count:0};
            const count=await table.countRows();
            return {available:true,count,hasData:count>0};
        });
    } catch {
        return { available: false, count: 0 };
    }
}

// ============================================================================
// Vector Search
// ============================================================================

/**
 * Search wiki_pages table by vector similarity.
 *
 * @param {object} config - Plugin config
 * @param {string} query - Search query text
 * @param {object} options - { maxResults?: number, minScore?: number, category?: string }
 * @returns {Promise<Array<{ id, path, title, category, score, snippet, updatedAt }>>}
 */
export async function searchWikiVector(config, query, options = {}) {
    if(!config?.vault?.path)return [];
    return withExistingTable(config,async table=>{
        if(!table || !(await table.countRows()))return [];
        const schema=await table.schema();
        if(schema.fields.find(f=>f.name==='embedding')?.type?.listSize!==(config.embeddingDimension??DEFAULT_EMBEDDING_DIM)) return [];
        return searchExisting(table,config,query,options);
    });
}

async function searchExisting(table,config,query,options) {

    const maxResults = options.maxResults ?? 10;
    const minScore = options.minScore ?? 0.1;
    const embeddingConfig = {
        ...config.embedding,
        dimension: config.embeddingDimension ?? DEFAULT_EMBEDDING_DIM,
    };

    // Generate query embedding
    let queryEmbedding;
    try {
        const result = await embedMultimodal({ text: query }, {...embeddingConfig,signal:AbortSignal.timeout(12000)});
        queryEmbedding = result?.embedding;
    } catch {
        return []; // Embedding unavailable — caller falls back
    }

    if (!queryEmbedding || isZeroVector(queryEmbedding)) return [];

    // Try native LanceDB vector search
    try {
        let searchQuery = table.vectorSearch(queryEmbedding)
            .distanceType('cosine')
            .limit(Math.min(maxResults*4,500));

        if (options.category) {
            searchQuery = searchQuery.where(`category = '${options.category.replace(/'/g, "''")}'`);
        }

        const results = await searchQuery.toArray();
        return results
            .filter(row=>currentPage(row,config))
            .map(row => {
                const distance = Number(row._distance ?? 0);
                const score = 1 / (1 + distance);
                return {
                    id: row.id,
                    path: row.path,
                    title: row.title,
                    category: row.category,
                    vectorScore: score,
                    score,
                    snippet: truncateSnippet(row.content, 180),
                    updatedAt: row.updatedAt,
                };
            })
            .filter(r => r.score >= minScore)
            .slice(0, maxResults);
    } catch (err) {
        // Fallback: JS-based cosine similarity
        console.warn(`[memory-lancedb-pro] wiki native vector search failed, JS fallback: ${err.message?.slice(0, 80)}`);
        return jsVectorSearch(table, queryEmbedding, maxResults, minScore, options.category,config);
    }
}

/**
 * JS-based cosine similarity fallback.
 */
async function jsVectorSearch(table, queryEmbedding, maxResults, minScore, category,config) {
    try {
        let query = table.query();
        if (category) {
            query = query.where(`category = '${category.replace(/'/g, "''")}'`);
        }
        const allRows = await query.toArray();

        return allRows
            .filter(row => row.embedding && !isZeroVector(Array.from(row.embedding)) && currentPage(row,config))
            .map(row => {
                const score = cosineSimilarity(queryEmbedding, Array.from(row.embedding));
                return {
                    id: row.id,
                    path: row.path,
                    title: row.title,
                    category: row.category,
                    vectorScore: score,
                    score,
                    snippet: truncateSnippet(row.content, 180),
                    updatedAt: row.updatedAt,
                };
            })
            .filter(r => r.score >= minScore)
            .sort((a, b) => b.score - a.score)
            .slice(0, maxResults);
    } catch {
        return [];
    }
}

function truncateSnippet(content, maxLength = 180) {
    if (!content || content.length <= maxLength) return content ?? '';
    const breakPoint = content.lastIndexOf(' ', maxLength);
    if (breakPoint > maxLength * 0.7) {
        return content.substring(0, breakPoint) + '...';
    }
    return content.substring(0, maxLength) + '...';
}
