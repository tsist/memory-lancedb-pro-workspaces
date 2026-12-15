// Local-only Wiki attachments. Immutable bytes and local metadata live outside all page categories.
// Import never executes a decoder, stores a source path, calls a provider, or reads an attachment into a prompt.
import * as fs from 'node:fs/promises';
import {constants} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {WIKI_CATEGORIES} from './types.js';
import {withWikiLock} from './wiki-lock.js';

const formats = {
    png:'image/png', jpg:'image/jpeg', webp:'image/webp', gif:'image/gif', bmp:'image/bmp',
    wav:'audio/wav', mp3:'audio/mpeg', flac:'audio/flac', ogg:'audio/ogg', m4a:'audio/mp4',
    mp4:'video/mp4', mov:'video/quicktime', webm:'video/webm', mkv:'video/x-matroska', avi:'video/x-msvideo',
    pdf:'application/pdf', glb:'model/gltf-binary', blend:'application/octet-stream', txt:'text/plain',
};
const aliases = {jpeg:'jpg',jpe:'jpg',wave:'wav',m4v:'mp4',csv:'txt',srt:'txt',vtt:'txt'};
const labels = {image:'图片',video:'视频',audio:'音频',application:'附件',model:'模型',text:'文本附件'};
const digest = value => createHash('sha256').update(value).digest('hex');
const isHash = h => typeof h==='string' && /^[a-f0-9]{64}$/.test(h);
const same = (a,b) => path.relative(a,b)==='';
const inside = (root,file) => {
    const rel=path.relative(root,file);
    return rel!=='' && rel!=='..' && !rel.startsWith('..'+path.sep) && !path.isAbsolute(rel);
};
function check(ok,code) {
    if (!ok) throw Object.assign(new Error(code), {mediaCode:code});
}
function clean(value,max=256) {
    check(typeof value==='string' && value.length<=max && !/[\u0000-\u001f\u007f]/.test(value),'INVALID_METADATA');
    return value.trim();
}
function localAbsolute(file) {
    check(typeof file==='string' && path.isAbsolute(file) && !/^[\\/]{2}/.test(file)
        && !/[\u0000-\u001f]/.test(file) && !file.split(/[\\/]/).some(s=>s==='..' || /[. ]$/.test(s))
        && !file.slice(path.parse(file).root.length).includes(':'),'LOCAL_ABSOLUTE_PATH_REQUIRED');
    if (process.platform==='win32') check(/^[a-z]:[\\/]/i.test(file),'LOCAL_DRIVE_REQUIRED');
    return path.normalize(file);
}
async function stat(file) {
    try { return await fs.lstat(file,{bigint:true}); }
    catch(e) { if(e.code!=='ENOENT') throw e; return null; }
}
async function inspect(file) {
    let cursor=path.parse(file).root;
    let attrs;
    for(const segment of file.slice(cursor.length).split(path.sep).filter(Boolean)) {
        cursor=path.join(cursor,segment);
        attrs=await stat(cursor);
        check(attrs,'NOT_FOUND');
        check(!attrs.isSymbolicLink(),'LINK_NOT_ALLOWED');
    }
    check(attrs && same(await fs.realpath(file),file),'LINK_NOT_ALLOWED');
    return attrs;
}
async function subdir(root,...segments) {
    for(const part of segments) {
        const next=path.join(root,part);
        check(inside(root,next),'PATH_ESCAPE');
        try { await fs.mkdir(next,{mode:0o700}); }
        catch(e) { if(e.code!=='EEXIST') throw e; }
        check((await inspect(next)).isDirectory(),'DIRECTORY_REQUIRED');
        root=next;
    }
    return root;
}
function pageName(input) {
    const name=clean(input,512).replaceAll('\\','/');
    const [category,filename,...extra]=name.split('/');
    const fold=s=>process.platform==='win32'?s?.toLowerCase():s;
    check(WIKI_CATEGORIES.includes(fold(category)) && !extra.length && filename && !/^[._]|[<>:"|?*]/.test(filename)
        && fold(filename).endsWith('.md'),'EXISTING_WIKI_PAGE_REQUIRED');
    return name;
}
// On Windows, spell page IDs exactly as returned by directory enumeration. An NTFS 8.3
// alias may resolve via stat but is not a distinct, unambiguous long filename.
async function resolvePage(root,input) {
    const name=pageName(input);
    if(process.platform!=='win32') return name;
    let dir=root;
    const parts=[];
    for(const requested of name.split('/')) {
        const names=await fs.readdir(dir);
        const matches=names.filter(n=>n.toLowerCase()===requested.toLowerCase());
        const actual=names.includes(requested)?requested:matches.length===1?matches[0]:null;
        check(actual,'MISSING_OR_AMBIGUOUS_PAGE_NAME');
        const file=path.join(dir,actual);
        const attrs=await inspect(file);
        if(requested!==actual) {
            const alias=await stat(path.join(dir,requested));
            check(alias && !alias.isSymbolicLink() && attrs.dev===alias.dev && attrs.ino===alias.ino,'PAGE_ALIAS_MISMATCH');
        }
        parts.push(actual);
        dir=file;
    }
    return pageName(parts.join('/'));
}
async function readFile(file,fn) {
    const attrs=await inspect(file);
    check(attrs.isFile() && attrs.nlink===1n,'REGULAR_PRIVATE_FILE_REQUIRED');
    const input=await fs.open(file,constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
        const before=await input.stat({bigint:true});
        check(before.dev===attrs.dev && before.ino===attrs.ino && before.nlink===1n,'FILE_CHANGED');
        const result=await fn(input,before);
        const after=await input.stat({bigint:true});
        check(before.size===after.size && before.mtimeNs===after.mtimeNs && before.ctimeNs===after.ctimeNs,'FILE_CHANGED');
        return result;
    } finally { await input.close(); }
}
async function readPage(root,page) {
    return readFile(path.join(root,page),async (input,attrs)=>{
        check(attrs.size<=64n*1024n*1024n,'PAGE_TOO_LARGE');
        const bytes=await input.readFile();
        const text=bytes.toString('utf8');
        check(Buffer.from(text).equals(bytes) && !text.includes('\0'),'INVALID_MARKDOWN_ENCODING');
        return {text,attrs};
    });
}
function sourceInfo(root,p,config) {
    const file=localAbsolute(p.sourcePath);
    const incoming=inside(path.join(root,'_media','inbox'),file);
    const parts=file.split(/[\\/]/);
    const fileName=clean(parts.at(-1));
    check(!parts.some(s=>/^(?:\.ssh|\.gnupg|\.aws|\.azure|\.kube|\.git|\.config|\.codex|\.secrets?|windows|programdata|program files(?: \(x86\))?|system volume information|credentials?|secrets?|private keys?)$/i.test(s))
        && (!parts.some(s=>/^appdata$/i.test(s)) || inside(tmpdir(),file))
        && !/^(?:\.|id_rsa|id_ecdsa|id_ed25519)|(?:^|[_. -])(?:secrets?|credentials?|passwords?|tokens?|api[_-]?key|private[_-]?key)(?:[_. -]|$)/i.test(fileName)
        && !/^\/(?:etc|proc|dev|sys|boot|root|run|var\/lib)\//.test(file)
        && (!inside(root,file) || incoming),'SOURCE_RESTRICTED');
    const roots=config.vault.mediaSourceRoots ?? process.env.WIKI_MEDIA_SOURCE_ROOTS?.split(path.delimiter).filter(Boolean);
    const approved=Array.isArray(roots) && roots.some(dir=>inside(localAbsolute(dir),file));
    check(roots===undefined || incoming || approved,'SOURCE_OUTSIDE_ALLOWED_ROOTS');
    const ext=path.extname(fileName).slice(1).toLowerCase();
    const format=Object.hasOwn(aliases,ext) ? aliases[ext] : ext;
    check(Object.hasOwn(formats,format),'UNSUPPORTED_FORMAT');
    check(format!=='txt' || incoming || approved,'TEXT_REQUIRES_INBOX_OR_ALLOWED_ROOT');
    return {file,fileName,format};
}
// Header checks prevent accidental script/extension swaps. They do not certify media is decodable or malware-free.
function sniff(buf,format) {
    const head=buf.toString('latin1');
    const at=(s,i=0)=>head.startsWith(s,i);
    const riff=s=>at('RIFF') && at(s,8);
    const checks={
        png:()=>at('\x89PNG\r\n\x1a\n'),jpg:()=>at('\xff\xd8\xff'),gif:()=>at('GIF89a')||at('GIF87a'),
        bmp:()=>at('BM'),webp:()=>riff('WEBP'),wav:()=>riff('WAVE'),avi:()=>riff('AVI '),
        flac:()=>at('fLaC'),ogg:()=>at('OggS'),mp3:()=>at('ID3') || (buf[0]===255 && (buf[1]&224)===224),
        mp4:()=>at('ftyp',4),m4a:()=>at('ftyp',4),mov:()=>['ftyp','moov','mdat','wide'].some(s=>at(s,4)),
        webm:()=>at('\x1aE\xdf\xa3'),mkv:()=>at('\x1aE\xdf\xa3'),pdf:()=>at('%PDF-'),
        blend:()=>at('BLENDER')||at('\x28\xb5\x2f\xfd')||at('\x1f\x8b'),glb:()=>at('glTF'),
        txt:()=>!head.includes('\0') && !/^\s*(?:#!|<|MZ)/i.test(head),
    };
    check(checks[format](),'FORMAT_MISMATCH');
    // Container aliases use a single storage extension for identical byte streams.
    if(['mov','m4a','mp4'].includes(format) && at('ftyp',4)) return at('qt  ',8)?'mov':/^M4[AB]/.test(head.slice(8))?'m4a':'mp4';
    if(['webm','mkv'].includes(format)) return head.includes('webm')?'webm':'mkv';
    return format;
}
async function streamHash(file,out,format) {
    return readFile(file,async (input,attrs)=>{
        check(attrs.size>0n && attrs.size<=BigInt(Number.MAX_SAFE_INTEGER),'INVALID_SIZE');
        const sha=createHash('sha256'), buf=Buffer.allocUnsafe(512*1024);
        let bytes=0;
        for (;;) {
            const {bytesRead:n}=await input.read(buf,0,buf.length,null);
            if(!n) break;
            if(!bytes && format) format=sniff(buf.subarray(0,Math.min(n,512)),format);
            sha.update(buf.subarray(0,n));
            if(out) for(let pos=0;pos<n;) {
                const {bytesWritten}=await out.write(buf,pos,n-pos,null);
                check(bytesWritten>0,'WRITE_FAILED');
                pos+=bytesWritten;
            }
            bytes+=n;
        }
        check(bytes===Number(attrs.size),'FILE_CHANGED');
        return {sha256:sha.digest('hex'),bytes,format};
    });
}
const objectPath=(sha,format) => '_media/objects/'+sha.slice(0,2)+'/'+sha+'.'+format;
const refId=r=>digest(JSON.stringify([r.page,r.sha256,r.startSeconds??null,r.endSeconds??null]));
function linkLine(r) {
    const type=formats[r.format].split('/')[0];
    const time=r.startSeconds===undefined?'':'#t='+r.startSeconds+(r.endSeconds===undefined?'':','+r.endSeconds);
    return (type==='image'?'!':'')+'['+labels[type]+'](../'+objectPath(r.sha256,r.format)+time+') <!-- wiki-media:'+r.id+' -->';
}
async function stage(dir,write,mode=0o600) {
    const file=path.join(dir,'.wiki-'+randomUUID()+'.part');
    const out=await fs.open(file,'wx',mode);
    try {
        try { await write(out); await out.sync(); }
        finally { await out.close(); }
        return file;
    } catch(e) { await fs.unlink(file).catch(()=>{}); throw e; }
}
async function installObject(root,info,expected) {
    const dir=await subdir(root,'_media','staging');
    let result;
    const tmp=await stage(dir,async out=>{result=await streamHash(info.file,out,info.format);});
    try {
        check(!expected || expected===result.sha256,'CHECKSUM_MISMATCH');
        await subdir(root,'_media','objects',result.sha256.slice(0,2));
        const file=path.join(root,objectPath(result.sha256,result.format));
        // Atomic, no-clobber publication on the same filesystem. Never overwrite a damaged object.
        const reused=await withWikiLock(root,async()=>{
            try { await fs.link(tmp,file); }
            catch(e) { if(e.code==='EEXIST') return true; throw e; }
            await fs.unlink(tmp);
            return false;
        },'object-'+result.sha256);
        if(reused) {
            const existing=await streamHash(file);
            check(existing.sha256===result.sha256 && existing.bytes===result.bytes,'STORED_OBJECT_MISMATCH');
        }
        return {...result,reused};
    } finally { await fs.unlink(tmp).catch(e=>{if(e.code!=='ENOENT')throw e;}); }
}
function validateTimes(p) {
    for(const k of ['startSeconds','endSeconds']) if(p[k]!==undefined)
        check(Number.isFinite(p[k]) && p[k]>=0 && p[k]<=1e9,'INVALID_TIME_RANGE');
    check(p.endSeconds===undefined || p.endSeconds>p.startSeconds,'INVALID_TIME_RANGE');
}
async function readRef(file,id) {
    const r=await readFile(file,async(input,attrs)=>{
        check(attrs.size<=65536n,'INVALID_REFERENCE');
        return JSON.parse(await input.readFile('utf8'));
    });
    check(r?.version===1 && isHash(r.sha256) && Object.hasOwn(formats,r.format) && r.id===id && refId(r)===id
        && pageName(r.page)===r.page && Number.isSafeInteger(r.bytes) && r.bytes>0,'INVALID_REFERENCE');
    validateTimes(r);
    return {version:1,id,sha256:r.sha256,bytes:r.bytes,format:r.format,page:r.page,fileName:clean(r.fileName),
        title:clean(r.title),caption:clean(r.caption,3000),startSeconds:r.startSeconds,endSeconds:r.endSeconds,createdAt:clean(r.createdAt)};
}
function display(r) {
    return {...r,mimeType:formats[r.format],path:objectPath(r.sha256,r.format)};
}
async function importFile(root,p,config) {
    const page=await resolvePage(root,p.page);
    const info=sourceInfo(root,p,config);
    validateTimes(p);
    check(p.startSeconds===undefined || /^(audio|video)\//.test(formats[info.format]),'TIMED_MEDIA_REQUIRED');
    check(p.expectedSha256===undefined || isHash(p.expectedSha256),'INVALID_SHA256');
    const title=clean(p.title??info.fileName),caption=clean(p.caption??'',3000);
    check((await inspect(path.join(root,page))).isFile(),'EXISTING_WIKI_PAGE_REQUIRED');
    const source=await inspect(info.file);
    check(source.isFile() && source.nlink===1n,'REGULAR_PRIVATE_FILE_REQUIRED');
    const {reused,...obj}=await installObject(root,info,p.expectedSha256);
    return withWikiLock(root,async()=>{
        check(await resolvePage(root,page)===page,'PAGE_CHANGED');
        const {text,attrs}=await readPage(root,page);
        const ref={version:1,page,...obj,fileName:info.fileName,title,caption,startSeconds:p.startSeconds,
            endSeconds:p.endSeconds,createdAt:new Date().toISOString()};
        const id=refId(ref);
        ref.id=id;
        const dir=await subdir(root,'_media','refs');
        const refFile=path.join(dir,id+'.json');
        const found=await stat(refFile);
        const record=found?await readRef(refFile,id):ref;
        check(record.format===ref.format && record.bytes===ref.bytes,'METADATA_MISMATCH');
        const line=linkLine(record);
        const linked=text.split(/\r?\n/).includes(line);
        check(linked || !text.includes('<!-- wiki-media:'+id+' -->'),'PAGE_LINK_CONFLICT');
        if(!found) {
            const temp=await stage(dir,out=>out.writeFile(JSON.stringify(record)+'\n'));
            try { await fs.link(temp,refFile); } finally { await fs.unlink(temp); }
        }
        if(!linked) {
            const nl=text.includes('\r\n')?'\r\n':'\n';
            const file=path.join(root,page);
            const tmp=await stage(path.dirname(file),out=>out.writeFile(text+nl+line+nl),Number(attrs.mode&0o777n));
            try {
                const current=await readPage(root,page);
                check(current.text===text && current.attrs.ino===attrs.ino,'PAGE_CHANGED');
                await fs.rename(tmp,file);
            } catch(e) { await fs.unlink(tmp).catch(()=>{}); throw e; }
        }
        return {success:true,record:display(record),reused,alreadyLinked:linked,pageChanged:!linked,
            retainedMetadata:!!found && (record.title!==title || record.caption!==caption)};
    });
}
async function browse(root,p) {
    const dir=path.join(root,'_media','refs');
    const page=p.page===undefined?null:await resolvePage(root,p.page);
    const query=clean(p.query??'').toLowerCase();
    const limit=p.limit??20,offset=p.offset??0;
    check(Number.isInteger(limit) && limit>=1 && limit<=100 && Number.isSafeInteger(offset) && offset>=0,'INVALID_PAGE_RANGE');
    check(p.action!=='search' || query,'QUERY_REQUIRED');
    check(p.sha256===undefined || isHash(p.sha256),'INVALID_SHA256');
    if(await stat(path.join(root,'_media'))) await inspect(path.join(root,'_media'));
    let refs=[];
    if(await stat(dir)) {
        check((await inspect(dir)).isDirectory(),'DIRECTORY_REQUIRED');
        refs=(await fs.readdir(dir)).filter(n=>/^[a-f0-9]{64}\.json$/.test(n)).sort();
    }
    const items=[],verified=new Map();
    const expected=new Map();
    let scannedPages=0,unreadablePages=0;
    async function checkLinks(name) {
        const {text}=await readPage(root,name);
        scannedPages++;
        for(const [,id] of text.matchAll(/<!-- wiki-media:([0-9a-f]{64}) -->/g)) expected.set(name+'\0'+id,id);
    }
    if(p.action==='verify') {
        if(page) await checkLinks(page);
        else {
            for(const category of await fs.readdir(root)) {
                if(!WIKI_CATEGORIES.includes(process.platform==='win32'?category.toLowerCase():category)) continue;
                const folder=path.join(root,category);
                check((await inspect(folder)).isDirectory(),'DIRECTORY_REQUIRED');
                for(const filename of await fs.readdir(folder)) {
                    if(/^[._]/.test(filename) || !/\.md$/i.test(filename)) continue;
                    try { await checkLinks(category+'/'+filename); } catch { unreadablePages++; }
                }
            }
        }
    }
    let total=0,invalidReferences=0;
    for(const name of refs) {
        let r;
        try { r=await readRef(path.join(dir,name),name.slice(0,64)); }
        catch { invalidReferences++; continue; }
        expected.delete(r.page+'\0'+r.id);
        if(page && r.page!==page || p.sha256 && p.sha256!==r.sha256) continue;
        if(query && ![r.title,r.fileName,r.caption,r.page,r.startSeconds,r.endSeconds,r.sha256,formats[r.format]]
            .some(v=>String(v??'').toLowerCase().includes(query))) continue;
        if(total++<offset || items.length>=limit) continue;
        const item=display(r);
        if(p.action==='verify') {
            try {
                if(!verified.has(item.path)) verified.set(item.path,await streamHash(path.join(root,item.path)));
                const content=verified.get(item.path);
                check(content.sha256===r.sha256 && content.bytes===r.bytes,'STORED_OBJECT_MISMATCH');
                const source=await readPage(root,r.page);
                check(source.text.split(/\r?\n/).includes(linkLine(r)),'DETACHED_REFERENCE');
                item.verified=true;
            } catch(e) { item.verified=false; item.error=e.mediaCode??'UNREADABLE'; }
        }
        items.push(item);
    }
    return {success:!unreadablePages && !invalidReferences && !expected.size && (p.action!=='verify' || items.length>0 && items.every(i=>i.verified)),
        total,items,invalidReferences,scannedPages,unreadablePages,missingReferenceCount:expected.size,
        missingReferences:[...expected.values()].slice(0,100),hasMore:total>offset+items.length};
}
export function createWikiMediaTool(getConfig) {
    const string={type:'string'},num={type:'number',minimum:0};
    return {
        name:'wiki_media',
        description:'Import an explicitly authorized local image, video, audio, PDF or model into an existing Wiki page. Local metadata search and paged hash verification, no uploads. Text attachments require vault/_media/inbox or an approved source root. Does not execute, decode or transcribe files.',
        parameters:{type:'object',required:['action'],properties:{
            action:{type:'string',enum:['import','list','search','verify']},
            page:{...string,description:'Existing category/name.md. Required for import.'},
            sourcePath:{...string,description:'Absolute local path explicitly authorized by the user for this shared Wiki.'},
            title:string,caption:string,startSeconds:num,endSeconds:num,expectedSha256:string,sha256:string,query:string,
            limit:{type:'integer',minimum:1,maximum:100},offset:{type:'integer',minimum:0},
        }},
        execute:async(p={})=>{
            let details;
            try {
                const config=getConfig?.();
                const root=localAbsolute(config?.vault?.path);
                check((await inspect(root)).isDirectory(),'VAULT_REQUIRED');
                check(['import','list','search','verify'].includes(p.action),'INVALID_ACTION');
                details=p.action==='import'?await importFile(root,p,config):await browse(root,p);
            } catch(e) {
                details={success:false,error:e.mediaCode??(e.code==='ENOSPC'?'STORAGE_FULL':'LOCAL_MEDIA_IO_ERROR')};
            }
            return {content:[{type:'text',text:JSON.stringify(details)}],details};
        },
    };
}
