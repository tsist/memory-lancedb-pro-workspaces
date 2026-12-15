import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createTempDbPath, removeTempDbPath } from './setup.js';

const home = createTempDbPath(), root = path.join(home, 'wiki');
const save = (name: string, body: string) => {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
};
const read = (name: string) => fs.readFileSync(path.join(root, name), 'utf8');
const page = (title: string, body = '') => '---\ntitle: ' + title + '\ncategory: references\n---\n# ' + title + '\n' + body;
const refs = () => JSON.parse(read('graphify-out/graph.json')).links.filter(e => e.relation === 'references');
let build, doctor, sync, create;
beforeAll(async () => {
    vi.stubEnv('WIKI_ROOT', root);
    vi.stubGlobal('fetch', () => { throw new Error('Unexpected network access'); });
    build = (await import('../dist/wiki/wiki-graph.js')).buildWikiGraph;
    doctor = (await import('../dist/wiki/wiki-doctor.js')).checkWikiHealth;
    sync = (await import('../dist/wiki/wiki-sync-links.js')).syncBacklinks;
    create = (await import('../dist/wiki/wiki-store.js')).createEntry;
});
beforeEach(() => {
    if (fs.existsSync(root)) removeTempDbPath(root);
    save('INDEX.md', '[[generated]]');
    for (const name of ['concepts', 'references', 'snippets', 'decisions', 'procedures']) save(name + '/_INDEX.md', '[[generated]]');
});
afterAll(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); removeTempDbPath(home); });

it('resolves nested sources, escaped pipes, source-relative paths, anchors, titles and legacy exact names consistently', async () => {
    const nested = page('来源', '[[references/b\\|别名]] [[../../references/b.md#说明]] [[页面标题]] [[./peer]] [[#小节]] [[wiki-procedure-how]]');
    save('notes/sub/a.md', nested);
    save('notes/sub/peer.md', '同级');
    save('references/b.md', page('页面标题', '## 说明'));
    save('procedures/how.md', '[[wiki-procedure-how]]');
    save('_media/ignore.md', '[[bad]]');
    await sync();
    expect(read('notes/sub/a.md')).toBe(nested);
    expect(read('notes/sub/peer.md')).toBe('同级');
    expect(read('references/b.md').match(/\[\[notes\/sub\/a\]\]/g)).toHaveLength(1);
    expect(read('procedures/how.md')).toContain('[[notes/sub/a]]');
    expect(await sync()).toBe(0);
    await build();
    expect(await doctor()).toMatchObject({ healthy: true, brokenLinkCount: 0 });
    expect(refs()).toHaveLength(5);
    expect(refs().every(e => e.source === 'doc_a')).toBe(true);
    expect(refs().filter(e => e.target === 'doc_b')).toHaveLength(3);
    expect(refs().find(e => e.metadata.alias === '别名').metadata.targetPath).toBe('references/b');
});

it('prefers siblings, rejects ambiguous names, guesses neither category nor path and relinks on deletion', async () => {
    save('references/x.md', page('同名'));
    save('concepts/x.md', page('同名'));
    save('references/from.md', '[[x]]');
    save('snippets/from2.md', '[[x]] [[同名]] [[bad/x]] [[../no/x.md]] [[wiki-procedure-x]] [[references/x]]');
    await sync();
    expect(read('references/x.md')).toContain('[[references/from]]');
    expect(read('concepts/x.md')).not.toContain('[[references/from]]');
    await build();
    expect(refs().map(e => e.target)).toEqual(['doc_references/x', 'doc_references/x']);
    expect((await doctor()).brokenLinkCount).toBe(5);
    fs.unlinkSync(path.join(root, 'concepts/x.md'));
    await build();
    expect((await doctor()).brokenLinkCount).toBe(3);
    expect(refs()).toHaveLength(4);
});

it('counts all unresolved links but limits samples to 20 and ignores generated backlinks', async () => {
    save('other/sub/from.md', Array.from({ length: 23 }, (_, i) => '[[bad-' + i + ']]').join('\n'));
    save('concepts/auto.md', '## 反向链接\n<!-- AUTO-BACKLINKS:START -->\n[[old]]\n<!-- AUTO-BACKLINKS:END -->');
    await build();
    const result = await doctor();
    expect(result.brokenLinkCount).toBe(23);
    expect(result.brokenLinks).toHaveLength(20);
    expect(result.brokenLinks[0].source).toBe('other/sub/from.md');
    expect(result.healthy).toBe(false);
});

it('creates a real heading without a broken template link and invalidates old v3 products', async () => {
    const name = await create('procedures', '新步骤');
    expect(read(name)).toContain('\n# 新步骤\n');
    expect(read(name)).not.toContain('[[');
    await build();
    const file = '.openclaw-wiki/cache/build-manifest.json';
    const old = JSON.parse(read(file));
    delete old.linkVersion;
    save(file, JSON.stringify(old));
    expect((await doctor()).graphStale).toBe(true);
    expect(await build()).toMatchObject({ skipped: false, extracted: 1 });
    expect(await build()).toMatchObject({ skipped: true, extracted: 0 });
    expect((await doctor()).healthy).toBe(true);
});

it('allows only existing exact navigation files, outside the article graph and writable backlink set', async () => {
    save('templates/参考.md', '[[not-a-page]]');
    save('templates/sub/nested.md', '原模板');
    save('concepts/a.md', '[[INDEX]] [[templates/参考]] [[templates/sub/nested.md#锚点]] [[concepts/_INDEX]]');
    await sync();
    await build();
    expect((await doctor()).healthy).toBe(true);
    expect(read('templates/参考.md')).toBe('[[not-a-page]]');
    expect(read('templates/sub/nested.md')).toBe('原模板');
    expect(read('INDEX.md')).toBe('[[generated]]');
    expect(refs()).toHaveLength(0);
    const docs = JSON.parse(read('graphify-out/graph.json')).nodes.filter(n => n.nodeType === 'document');
    expect(docs).toHaveLength(1);
    save('templates/dir.md/nested.md', '目录');
    fs.symlinkSync(path.join(root, 'templates/sub'), path.join(root, 'templates/link'), 'junction');
    save('concepts/a.md', '[[templates/missing]] [[templates/link/nested]] [[templates/dir]] [[templates/../INDEX]] [[templates/../concepts/_INDEX]] [[other/_INDEX]] [[templates/../concepts/a-missing]]');
    expect((await doctor()).brokenLinkCount).toBe(7);
    fs.unlinkSync(path.join(root, 'concepts/_INDEX.md'));
    save('concepts/a.md', '[[concepts/_INDEX]]');
    expect((await doctor()).brokenLinkCount).toBe(1);
});

const start = '<!-- AUTO-BACKLINKS:START -->';
const end = '<!-- AUTO-BACKLINKS:END -->';
const header = '## 反向链接';
const block = (row = '- （暂无）', nl = '\n') => [header, start, row, end].join(nl);

it.each([2, 3, 4])('merges %i complete blocks without consuming any authored characters', async count => {
    const prefix = '\uFEFF# 标题  \r\n作者的正文  \n## 反向链接\r\n手写小节不属于自动块\r\n';
    const attachment = '\r\n[附件](../_media/objects/示例.mp4) <!-- wiki-media:abc -->  \n';
    const suffix = '\n\n## 保留尾段\r\n尾行带 Markdown 硬换行  ';
    const between = ['\n', attachment, '\n\n## 中间段\n[[references/other]]  \r\n'].slice(0, count - 1);
    const source = prefix + header + '\r\n' + start + '\n- [[旧来源]]\r\n- [[第二来源]]\n' + end +
        between.map((text, i) => text + (i % 2 ? block('- [[concepts/旧文]]') : block(undefined, '\r\n'))).join('') + suffix;
    const expected = prefix + header + '\r\n' + start + '\n- [[concepts/from]]\n' + end + between.join('') + suffix;
    save('concepts/from.md', '[[references/to]]');
    save('references/to.md', source);
    await sync();
    expect(read('references/to.md')).toBe(expected);
    expect(await sync()).toBe(0);
    expect(read('references/to.md')).toBe(expected);
});

it('preserves trailing spaces and mixed line endings when appending or keeping a block', async () => {
    const untouched = '# 文档\n尾行  \r\n  ';
    const mixed = '# 手稿\r\n' + header + '\n' + start + '\r\n- （暂无）\n' + end;
    save('concepts/new.md', untouched);
    save('references/existing.md', mixed);
    expect(await sync()).toBe(1);
    expect(read('concepts/new.md').startsWith(untouched)).toBe(true);
    expect(read('references/existing.md')).toBe(mixed);
    expect(await sync()).toBe(0);
});

it.each([
    ['missing end', header + '\n' + start + '\n- [[旧文]]'],
    ['orphan end', end],
    ['overlap', block(block())],
    ['inline ending', block() + ' 附注'],
    ['empty', header + '\n' + start + '\n' + end],
    ['manual notes', block('- [[旧文]]\n正文')],
    ['mixed placeholders', block('- （暂无）\n- [[旧文]]')],
    ['alias', block('- [[目标|注释]]')],
    ['trailing notes', block('- [[旧文]] 手写说明')],
    ['media', block('- [[旧文]]\n[附件](../_media/objects/示例.mp4)')],
    ['example in code fence', '~~~md\n' + block() + '\n~~~'],
    ['truncated marker', header + '\n<!-- AUTO-BACKLINKS:START'],
])('rejects %s before touching an earlier valid page', async (_case, bad) => {
    const first = '正文\n' + block() + '\n' + block();
    const last = '[[concepts/a]]\n' + block() + '\r\n' + bad + '\n';
    save('concepts/a.md', first);
    save('snippets/z.md', last);
    await expect(sync()).rejects.toThrow('Malformed automatic backlinks');
    expect(read('concepts/a.md')).toBe(first);
    expect(read('snippets/z.md')).toBe(last);
});

it('keeps a lone headerless generated section in place, even with old CRCRLF and blank lines', async () => {
    const prefix = '正文  \r\r\n' + start + '\r\r\n';
    const suffix = end + '\r\r\n## 手写节\n正文  ';
    const extra = '\n' + header + '\r\r\n  \r\r\n\n' + start + '\n\n- （暂无）\n \n' + end;
    save('concepts/source.md', '[[references/dest]]');
    save('references/dest.md', prefix + '\r\r\n- [[旧数据]]\r\r\n\n' + suffix + extra);
    await sync();
    expect(read('references/dest.md')).toBe(prefix + '- [[concepts/source]]\r\r\n' + suffix + '\n');
    expect(await sync()).toBe(0);
});

it('keeps the exact first header gap and blank rows when the incoming set is unchanged', async () => {
    const first = header + '\r\r\n \n\n' + start + '\n\n- （暂无）\r\r\n\r\r\n' + end;
    const attachment = '\r\r\n[文件](../_media/objects/abc.mp4)\r\n';
    save('concepts/test.md', first + attachment + start + '\n- [[旧文]]\n' + end + '\r\n');
    await sync();
    expect(read('concepts/test.md')).toBe(first + attachment + '\r\n');
    expect(await sync()).toBe(0);
});

it('accepts an empty legacy first pair only when followed by generated rows', async () => {
    const empty = [header, start, end].join('\r\n');
    const middle = '\r\n保留本段和空格  \n';
    save('concepts/b.md', empty + middle + block('- [[旧文]]'));
    save('concepts/a.md', '[[concepts/b]]');
    await sync();
    expect(read('concepts/b.md')).toBe(block('- [[concepts/a]]', '\r\n') + middle);
    expect(await sync()).toBe(0);
    save('concepts/b.md', empty);
    await expect(sync()).rejects.toThrow('Malformed automatic backlinks');
});
