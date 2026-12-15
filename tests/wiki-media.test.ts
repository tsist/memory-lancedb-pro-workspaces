import {afterEach,beforeEach,describe,expect,it} from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import os from 'node:os';
import {promisify} from 'node:util';
import {execFile} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {createWikiMediaTool} from '../dist/wiki/wiki-media.js';

const page='references/中文 说明.md', page2='procedures/demo.md';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aRAAAAABJRU5ErkJggg==','base64');
const hash=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
const original='---\r\ntitle: 中文说明\r\ncategory: references\r\n---\r\n# 说明\r\n原始段落';
function wav(){
    const b=Buffer.alloc(16044);
    b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);
    b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(8000,24);b.writeUInt32LE(16000,28);
    b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(b.length-44,40);
    return b;
}
let root:string, vault:string, src:string;
const tool=createWikiMediaTool(()=>({vault:{path:vault}}));
const run=async (p:Record<string,unknown>)=>(await tool.execute(p)).details;
const add=async (sourcePath:string,opts={})=>run({action:'import',page,sourcePath,...opts});
const put=async (name:string,bytes:Buffer|string)=>{const file=path.join(src,name);await fs.writeFile(file,bytes);return file;};
const read=(name=page)=>fs.readFile(path.join(vault,name),'utf8');
beforeEach(async()=>{
    root=await fs.mkdtemp(path.join(os.tmpdir(),'media-check-'));
    src=path.join(root,'sources');
    vault=path.join(root,'vault');
    await fs.mkdir(src);
    for(const name of [page,page2]){
        await fs.mkdir(path.dirname(path.join(vault,name)),{recursive:true});
        await fs.writeFile(path.join(vault,name),original);
    }
});
afterEach(async()=>{
    if(path.dirname(root)===path.resolve(os.tmpdir()) && path.basename(root).startsWith('media-check-'))
        await fs.rm(root,{recursive:true,force:true,maxRetries:4});
});

describe('local wiki_media',()=>{
    it('preserves bytes independently, keeps captions and source paths out of Markdown, reopens after restart',async()=>{
        const file=await put('试验 示例.png',png);
        const result=await add(file,{title:'服装图样',caption:'<script>标题 [[内部]]</script>',expectedSha256:hash(png)});
        expect(result).toMatchObject({success:true,reused:false,alreadyLinked:false,pageChanged:true,record:{sha256:hash(png),bytes:png.length,mimeType:'image/png'}});
        const text=await read();
        expect(text.startsWith(original+'\r\n')).toBe(true);
        expect(text).toContain('![图片](../'+result.record.path+')');
        expect(text).not.toMatch(/试验|script|服装图样|内部/);
        const sidecar=await fs.readFile(path.join(vault,'_media/refs',result.record.id+'.json'),'utf8');
        expect(sidecar).not.toContain(path.basename(root));
        await fs.unlink(file);
        expect(await fs.readFile(path.join(vault,result.record.path))).toEqual(png);
        const fresh=createWikiMediaTool(()=>({vault:{path:vault}}));
        const verified=(await fresh.execute({action:'verify',page})).details;
        expect(verified).toMatchObject({success:true,total:1,items:[{verified:true}]});
        expect((await run({action:'search',query:'内部'})).total).toBe(1);
        expect((await run({action:'search',query:'服装图样'})).total).toBe(1);
    });
    it('shares bytes for different pages and time slices without accumulating duplicate links',async()=>{
        const f=await put('one.wav',wav());
        const first=await add(f,{startSeconds:0,endSeconds:.25});
        const second=await add(f,{startSeconds:.6});
        const other=await add(f,{page:page2});
        expect(first.record.path).toBe(second.record.path);
        expect(other.record.path).toBe(first.record.path);
        expect((await read()).split('wiki-media:')).toHaveLength(3);
        expect((await read())).toContain('#t=0,0.25');
        expect((await add(f,{startSeconds:0,endSeconds:.25}))).toMatchObject({success:true,reused:true,pageChanged:false,alreadyLinked:true});
        expect(await run({action:'verify',sha256:first.record.sha256})).toMatchObject({success:true,total:3});
        expect(await run({action:'list',page,limit:1})).toMatchObject({hasMore:true,total:2});
        expect((await run({action:'search',query:'0.6'})).items[0].id).toBe(second.record.id);
        expect((await run({action:'list',page,limit:1,offset:1})).hasMore).toBe(false);
    });
    it('streams multi-chunk MP4 fixture and PDF, retaining a single immutable copy on parallel imports',async()=>{
        const video=Buffer.concat([Buffer.from('\x00\x00\x00\x18ftypisom\x00\x00\x00\x01isommp42'),Buffer.alloc(3*1024*1024+15,57)]);
        const mp4=await put('clip.mp4',video);
        const pdf=await put('guide.pdf','%PDF-1.4\n%%EOF\n');
        const updates=await Promise.all([...Array.from({length:6},()=>add(mp4)),add(pdf)]);
        expect(updates.map(t=>t.success || t.error)).toEqual(Array(7).fill(true));
        expect(updates.filter(t=>t.pageChanged)).toHaveLength(2);
        expect(updates.filter(t=>!t.reused)).toHaveLength(2);
        expect(updates[0].record).toMatchObject({sha256:hash(video),bytes:video.length,mimeType:'video/mp4'});
        expect(updates.at(-1).record.mimeType).toBe('application/pdf');
        expect(await fs.readdir(path.join(vault,'_media/staging'))).toHaveLength(0);
        expect((await read()).split('wiki-media:')).toHaveLength(3);
        expect(await run({action:'verify'})).toMatchObject({success:true,total:2});
    });
    it('refuses unsafe paths, unsupported types, wrong hashes, invalid ranges and missing pages',async()=>{
        const f=await put('hello.png',png);
        for(const bad of ['../notes.md','/foo.md','references/../escape.md','references/folder/name.md','concepts/x.md:stream','references/no.md'])
            expect((await add(f,{page:bad})).success).toBe(false);
        for(const bad of ['file:///example.png','https://example.invalid/a.wav','\\\\host\\share\\file.mp4','relative.jpg',f+':alternate'])
            expect((await add(bad)).success).toBe(false);
        expect((await add(await put('secrets.png',png))).error).toBe('SOURCE_RESTRICTED');
        expect((await add(await put('payload.svg','<script/>'))).error).toBe('UNSUPPORTED_FORMAT');
        expect((await add(await put('payload.jpg','<html/>'))).error).toBe('FORMAT_MISMATCH');
        expect((await add(f,{startSeconds:4,endSeconds:2})).error).toBe('INVALID_TIME_RANGE');
        expect((await add(f,{expectedSha256:'a'.repeat(64)})).error).toBe('CHECKSUM_MISMATCH');
        expect(await read()).toBe(original);
        expect(await fs.readdir(path.join(vault,'_media/staging'))).toHaveLength(0);
        expect((await run({action:'verify'})).success).toBe(false);
    });
    it('supports inbox text files and constrains explicit allowlists',async()=>{
        const dir=path.join(vault,'_media/inbox');
        await fs.mkdir(dir,{recursive:true});
        const file=path.join(dir,'辅助资料.txt');
        await fs.writeFile(file,'普通附件');
        expect((await add(file)).record.mimeType).toBe('text/plain');
        const external=await put('outside.txt','example');
        const img=await put('outside.png',png);
        const restricted=createWikiMediaTool(()=>({vault:{path:vault,mediaSourceRoots:[dir]}}));
        expect((await restricted.execute({action:'import',sourcePath:img,page})).details.error).toBe('SOURCE_OUTSIDE_ALLOWED_ROOTS');
        const approved=createWikiMediaTool(()=>({vault:{path:vault,mediaSourceRoots:[src]}}));
        expect((await approved.execute({action:'import',sourcePath:external,page})).details.success).toBe(true);
    });
    it('refuses junctions, symlinked cache directories and hardlink aliases',async()=>{
        const f=await put('real.png',png);
        const alias=path.join(root,'alias');
        await fs.symlink(src,alias,process.platform==='win32'?'junction':'dir');
        expect((await add(path.join(alias,'real.png'))).error).toBe('LINK_NOT_ALLOWED');
        const link=path.join(src,'linked.png');
        await fs.link(f,link);
        expect((await add(link)).error).toBe('REGULAR_PRIVATE_FILE_REQUIRED');
        await fs.unlink(link);
        await fs.symlink(src,path.join(vault,'_media'),process.platform==='win32'?'junction':'dir');
        expect((await add(f)).error).toBe('LINK_NOT_ALLOWED');
        expect(await read()).toBe(original);
        expect(await fs.readdir(src)).toEqual(['real.png']);
    });
    it('serializes independent Node imports to the same page without losing Markdown',async()=>{
        const image=await put('shared.png',png);
        const audio=await put('shared.wav',wav());
        const script=[
            'import {createWikiMediaTool} from '+JSON.stringify(pathToFileURL(path.resolve('dist/wiki/wiki-media.js')).href)+';',
            'const tool=createWikiMediaTool(()=>({vault:{path:process.argv[1]}}));',
            'const result=await tool.execute({action:"import",page:process.argv[2],sourcePath:process.argv[3]});',
            'console.log(JSON.stringify(result.details));'
        ].join('\n');
        const runs=await Promise.all([image,audio,image].map(file=>promisify(execFile)(process.execPath,
            ['--input-type=module','-e',script,vault,page,file],{timeout:20000})));
        const results=runs.map(r=>JSON.parse(r.stdout));
        expect(results.map(x=>x.success || x.error)).toEqual([true,true,true]);
        expect(results.filter(x=>x.alreadyLinked)).toHaveLength(1);
        expect(await run({action:'verify',page})).toMatchObject({success:true,total:2});
        expect((await read()).split('wiki-media:')).toHaveLength(3);
    });
    it('reports missing sidecars even with intact neighbors, and repairs on retry without duplicate links',async()=>{
        const photo=await put('photo.png',png);
        const r=(await add(photo)).record;
        await add(await put('other.wav',wav()));
        await fs.unlink(path.join(vault,'_media/refs',r.id+'.json'));
        expect(await run({action:'verify',page})).toMatchObject({success:false,missingReferences:[r.id],total:1});
        expect(await run({action:'verify'})).toMatchObject({success:false,scannedPages:2,missingReferences:[r.id],missingReferenceCount:1,total:1});
        expect((await add(photo)).alreadyLinked).toBe(true);
        expect(await run({action:'verify',page})).toMatchObject({success:true,total:2,missingReferences:[]});
    });
    it.skipIf(process.platform!=='win32')('uses exact disk names for case variants and rejects unlisted DOS aliases',async()=>{
        const file=await put('ref.png',png);
        const category=path.join(vault,'concepts');
        await fs.mkdir(category);
        await fs.writeFile(path.join(category,'a.md'),original);
        await fs.writeFile(path.join(category,'LongFileName.md'),original);
        const first=await add(file,{page:'Concepts\\A.MD'});
        const again=await add(file,{page:'concepts/a.md'});
        expect(first).toMatchObject({pageChanged:true,record:{page:'concepts/a.md'}});
        expect(again).toMatchObject({alreadyLinked:true,pageChanged:false,record:{id:first.record.id}});
        expect((await read('concepts/a.md')).split('wiki-media:')).toHaveLength(2);
        expect(await run({action:'verify',page:'CONCEPTS/A.md'})).toMatchObject({success:true,total:1,missingReferences:[]});
        expect(await run({action:'list',page:'concepts/A.md'})).toMatchObject({total:1});
        expect((await add(file,{page:'concepts/LONGFI~1.md'})).error).toBe('MISSING_OR_AMBIGUOUS_PAGE_NAME');
        expect(await read('concepts/LongFileName.md')).toBe(original);
    });
    it('resolves model and timed media links in a relocated vault without original samples',async()=>{
        const json=Buffer.from('{"asset":{"version":"2.0"}} ');
        const header=Buffer.alloc(20);
        header.write('glTF');header.writeUInt32LE(2,4);header.writeUInt32LE(20+json.length,8);
        header.writeUInt32LE(json.length,12);header.write('JSON',16);
        const cases=[
            {name:'model.blend',bytes:Buffer.concat([Buffer.from('BLENDER-v500ENDB'),Buffer.alloc(20)]),mime:'application/octet-stream',time:'',opts:{}},
            {name:'model.glb',bytes:Buffer.concat([header,json]),mime:'model/gltf-binary',time:'',opts:{}},
            {name:'scene.mp4',bytes:Buffer.from('\x00\x00\x00\x18ftypisom\x00\x00\x00\x01isommp42'),mime:'video/mp4',time:'#t=1.25,3.75',opts:{startSeconds:1.25,endSeconds:3.75}},
            {name:'sound.wav',bytes:wav(),mime:'audio/wav',time:'#t=0.5',opts:{startSeconds:.5}},
        ];
        for(const c of cases){
            const file=await put(c.name,c.bytes);
            const result=await add(file,c.opts);
            const sha=hash(c.bytes);
            expect(result).toMatchObject({success:true,record:{mimeType:c.mime,sha256:sha,...c.opts}});
            expect(result.record.path).toBe('_media/objects/'+sha.slice(0,2)+'/'+sha+path.extname(c.name));
            expect(await read()).toContain('](../'+result.record.path+c.time+')');
            await fs.unlink(file);
        }
        expect(await fs.readdir(src)).toEqual([]);
        const target=path.join(root,'副本');
        // Let cp create the destination. Node 24 rejects existing directories with errorOnExist.
        await fs.cp(vault,target,{recursive:true,force:false,errorOnExist:true});
        await fs.rename(vault,path.join(root,'source-vault-offline'));
        const copied=createWikiMediaTool(()=>({vault:{path:target}}));
        const result=(await copied.execute({action:'verify'})).details;
        expect(result).toMatchObject({success:true,total:4,missingReferenceCount:0,scannedPages:2});
        for(const item of result.items) {
            const fixture=cases.find(c=>c.name===item.fileName)!;
            const location=path.resolve(path.dirname(path.join(target,item.page)),'../'+item.path);
            expect(location).toBe(path.join(target,item.path));
            expect(await fs.readFile(location)).toEqual(fixture.bytes);
        }
    });
    it('detects disconnected links, damaged objects and invalid metadata without silently replacing bytes',async()=>{
        const file=await put('verify.png',png);
        const r=(await add(file)).record;
        await fs.writeFile(path.join(vault,page),original);
        expect((await run({action:'verify'})).items[0].error).toBe('DETACHED_REFERENCE');
        expect((await add(file)).pageChanged).toBe(true);
        const blob=path.join(vault,r.path);
        await fs.writeFile(blob,'corrupt');
        expect((await run({action:'verify'})).items[0].error).toBe('STORED_OBJECT_MISMATCH');
        expect((await add(file)).error).toBe('STORED_OBJECT_MISMATCH');
        expect(await fs.readFile(blob,'utf8')).toBe('corrupt');
        await fs.writeFile(path.join(vault,'_media/refs',r.id+'.json'),'{"malformed":true}');
        expect(await run({action:'verify'})).toMatchObject({success:false,invalidReferences:1});
    });
    it('leaves unrecognized extra hardlinks untouched after interrupted publication',async()=>{
        const file=await put('hardlink.png',png);
        const r=(await add(file)).record;
        const blob=path.join(vault,r.path);
        const unexpected=path.join(vault,'_media/staging','unknown.part');
        await fs.link(blob,unexpected);
        const failed=await run({action:'verify'});
        expect(failed.success).toBe(false);
        expect(failed.items[0].error).toBe('REGULAR_PRIVATE_FILE_REQUIRED');
        expect((await add(file)).error).toBe('REGULAR_PRIVATE_FILE_REQUIRED');
        expect((await fs.stat(blob)).nlink).toBe(2);
        expect(await fs.readFile(unexpected)).toEqual(png);
    });
});
