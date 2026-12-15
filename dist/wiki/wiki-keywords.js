import fs from 'node:fs';
import path from 'node:path';
import { extractFrontMatter } from './wiki-extractor.js';
import { fileStamp } from './build-manifest.js';

// A per-page bigram filter works for Chinese text and identifiers without a tokenizer.
// Possible hash collisions are verified against the current markdown before returning matches.
function slot(s,i) {
    const code=Math.imul(s.charCodeAt(i),40503) ^ Math.imul(s.charCodeAt(i+1),65521);
    return (code^(code>>>15)) & 32767;
}
export function makeFilter(text) {
    const bits=Buffer.alloc(4096);
    const lower=text.toLowerCase();
    for (let i=0;i<lower.length-1;i++) {
        const k=slot(lower,i);
        bits[k>>>3] |= 1<<(k&7);
    }
    return bits.toString('base64');
}
const parsed=new Map();
export const keywordFile=root=>path.join(root,'.openclaw-wiki/cache/keywords-v1.json');
export function searchLocal(root,query,maxResults=10,knownFiles) {
    const term=String(query).trim().toLowerCase();
    if (!term || !root) return [];
    const file=keywordFile(root);
    if(!fs.existsSync(file)) return null;
    let data;
    try {
        const stamp=fileStamp(fs.statSync(file));
        let item=parsed.get(file);
        if (!item || item.stamp!==stamp) {
            const rows=JSON.parse(fs.readFileSync(file,'utf8'));
            if(!Array.isArray(rows))return null;
            item={stamp,rows:rows.map(({bits,...rest})=>({...rest,bits:Buffer.from(bits,'base64')}))};
            if(parsed.size>=4)parsed.clear();
            parsed.set(file,item);
        }
        data=item.rows;
    } catch { return null; }
    if(knownFiles) {
        const names=new Set(knownFiles);
        data=data.filter(r=>names.delete(r.path));
        for(const name of names)data.push({path:name});
    }
    const checks=new Set();
    for (let i=0;i<term.length-1 && checks.size<64;i++) checks.add(slot(term,i));
    const hits=[],slots=[...checks];
    const possible=[];
    for(const rec of data) {
        if (typeof rec.path!=='string' || !rec.path.endsWith('.md') || /(^|\/)(\.{1,2}|_media)(\/|$)|[:\\]|^\//i.test(rec.path))continue;
        const full=path.resolve(root,rec.path);
        let same=false;
        try {same=fileStamp(fs.statSync(full))===rec.stamp;} catch {continue;}
        const titleHit=String(rec.title).toLowerCase().includes(term);
        if (same && !titleHit && slots.some(k=>!(rec.bits[k>>>3]&(1<<(k&7)))))continue;
        possible.push({full,rec,same,titleHit});
    }
    possible.sort((a,b)=>Number(b.titleHit)-Number(a.titleHit)||a.rec.path.localeCompare(b.rec.path));
    for(const {full,rec,same} of possible){
        let raw;
        try {
            if (path.relative(root,fs.realpathSync(full))!==path.relative(root,full))continue;
            raw=fs.readFileSync(full,'utf8');
        } catch {continue;}
        const pos=raw.toLowerCase().indexOf(term);
        const fm=same?rec:extractFrontMatter(raw);
        const title=String(fm.title??path.basename(rec.path,'.md'));
        const titleHit=title.toLowerCase().includes(term);
        if(pos<0&&!titleHit)continue;
        const snippet=raw.slice(Math.max(0,pos-58),Math.max(0,pos)+146).replace(/\s+/g,' ').trim();
        hits.push({path:rec.path,title,category:fm.category,docId:rec.docId,snippet,score:titleHit?1:0.65,stale:!same});
        if(hits.length>=maxResults)break;
    }
    return hits;
}
