// Serialize short local commits across cooperating hosts. The OS drops the pipe on Windows process exit.
import { createServer } from 'node:net';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import fs from 'node:fs';
import path from 'node:path';

export async function withWikiLock(root,fn,kind='publish') {
    const dir = fs.realpathSync(root);
    const hash = createHash('sha256').update(JSON.stringify([process.platform === 'win32' ? dir.toLowerCase() : dir,kind])).digest('hex');
    const until=Date.now()+15000;
    let release;
    while (!release) {
        try {
            if (process.platform === 'win32') {
                const socket=createServer(peer=>peer.destroy());
                await new Promise((resolve,reject)=>{
                    socket.once('error',reject);
                    socket.listen({path:'\\\\.\\pipe\\memory-wiki-'+hash,exclusive:true},resolve);
                });
                release=()=>new Promise(resolve=>socket.close(resolve));
            } else {
                const lock=path.join(dir,'.wiki-'+hash+'.lock');
                const fd=fs.openSync(lock,'wx',0o600);
                release=()=>{fs.closeSync(fd);fs.unlinkSync(lock);};
            }
        } catch (err) {
            if (!['EADDRINUSE','EEXIST'].includes(err.code)) throw err;
            if (Date.now() > until) throw new Error('WIKI_BUSY: another operation is still writing, retry later');
            await delay(15+Math.random()*30);
        }
    }
    try {return await fn();} finally {await release();}
}

export function writeAtomic(file, data) {
    const dir=path.dirname(file);
    fs.mkdirSync(dir,{recursive:true});
    const tmp=path.join(dir,'.wiki-'+randomUUID()+'.tmp');
    try {
        fs.writeFileSync(tmp,data,{flag:'wx',mode:0o600});
        fs.renameSync(tmp,file);
    } finally {
        try { fs.unlinkSync(tmp); } catch (e) { if(e.code!=='ENOENT') throw e; }
    }
}
