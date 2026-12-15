import { describe, it, beforeAll, afterAll, expect } from "vitest";
import { createTempDbPath, removeTempDbPath } from "./setup.js";
import { getWorkingMemoryStore, initializeWorkingMemoryStore, closeWorkingMemoryStore } from "../dist/store/working-memory-store.js";
import { registerWmTools } from "../dist/tools/wm-tools.js";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import path from "node:path";

const dbPath = createTempDbPath();
const tableName = "local_wm_cluster_test";
const factories = new Map();
const config = {workingMemory:{enabled:true,tableName,crossAgentWriteAllowlist:["main"]}};
const scope = "agent:test";
const call = async (name, params={}, sessionKey="A", agentId="test") =>
    (await factories.get("memory_wm_"+name)({agentId,sessionKey}).execute(params)).details;
const make = (taskId,structure={},extra={}) => call("create",{taskId,goal:"Goal "+taskId,structure,...extra});
const read = async taskId => (await call("get",{taskId})).record;
const update = (taskId,patch,options={}) => call("update",{taskId,...patch,...options});
const edit = async (taskId,patch) => call("organize",{changes:[{taskId,patch,ifRevision:(await read(taskId)).revision}],dryRun:false});
beforeAll(async () => {
    await initializeWorkingMemoryStore({dbPath},config);
    registerWmTools((factory,def)=>factories.set(def.name,factory), {getConfig:()=>config,adapt:x=>x});
});
afterAll(async () => {await closeWorkingMemoryStore(); removeTempDbPath(dbPath);});

describe("WM cluster",()=>{
    it("protects ambiguous and focused writes, even with one candidate",async()=>{
        await make("p1");
        expect((await call("update",{notes:"implicit"})).code).toBe("TASK_ID_REQUIRED");
        await make("p2");
        expect((await call("get")).code).toBe("AMBIGUOUS_TASK");
        expect((await call("focus",{taskId:"p1"})).success).toBe(true);
        await call("focus",{taskId:"p2"},"B");
        await update("p2",{status:"in_progress"});
        expect((await call("get")).record.task_id).toBe("p1");
        expect((await call("get",{},"B")).record.task_id).toBe("p2");
        for(const name of ["append","update","archive"]) expect((await call(name,{})).code).toBe("TASK_ID_REQUIRED");
        expect((await read("p1")).notes).toBe("");
        expect((await call("focus",{clear:true})).success).toBe(true);
        expect((await call("get")).code).toBe("AMBIGUOUS_TASK");
    });
    it("does not fall through stale thread bindings to another task",async()=>{
        await make("x");
        await call("focus",{taskId:"x"});
        await update("x",{status:"completed"});
        expect((await call("get")).code).toBe("STALE_FOCUS");
        await call("focus",{clear:true});
        expect((await call("focus",{taskId:"x"})).code).toBe("FOCUS_NOT_ACTIVE");
    });
    it("distinguishes start gates, acceptance dependencies, optional work, ancestry and cycles",async()=>{
        expect((await make("missing",{parentId:"zz"})).code).toBe("MISSING_PARENT");
        expect((await make("dep",{startAfter:["zz"]})).code).toBe("MISSING_DEPENDENCY");
        await make("a",{parentId:"p1",order:1});
        await make("b",{parentId:"p1",order:0,acceptAfter:["a"]});
        await make("c",{parentId:"b",startAfter:["a"]});
        await make("d",{parentId:"p1",participation:"deferred"});
        expect((await edit("p1",{parentId:"c"})).code).toBe("PARENT_CYCLE");
        expect((await edit("a",{acceptAfter:["c"]})).code).toBe("DEPENDENCY_CYCLE");
        expect((await edit("c",{acceptAfter:["p1"]})).code).toBe("DEPENDENCY_CYCLE");
        expect((await update("c",{status:"in_progress"})).code).toBe("START_BLOCKED");
        expect((await call("claim",{taskId:"c"})).code).toBe("START_BLOCKED");
        expect((await update("b",{status:"in_progress"})).success).toBe(true);
        expect((await update("b",{status:"completed"})).code).toBe("ACCEPTANCE_BLOCKED");
        expect((await call("archive",{taskId:"p1",outcome:"success"})).success).toBe(false);
        const board=await call("board",{rootId:"p1"});
        expect(board.tasks[0].progress).toMatchObject({total:4,required:3,passed:0,blocked:1});
        expect(board.tasks.slice(0,4).map(t=>t.task_id)).toEqual(["p1","b","c","a"]);
        expect((await call("board",{rootId:"p1",filter:"ready"})).tasks.map(t=>t.task_id)).toEqual(["a"]);
        expect((await update("a",{status:"completed",outcome:"success"})).success).toBe(true);
        await update("c",{status:"completed"});
        expect((await update("b",{status:"completed"})).success).toBe(true);
        expect((await update("p1",{status:"completed"})).success).toBe(true);
        expect((await read("d")).status).toBe("planned");
        expect((await make("late",{parentId:"p1"})).code).toBe("PARENT_CLOSED");
    });
    it("uses revisions for array replacement and detects old scalar edits",async()=>{
        const before = await read("p2");
        const added = await call("append",{taskId:"p2",artifacts:Array.from({length:255},(_,i)=>"file"+i),ifRevision:before.revision});
        expect(added.success).toBe(true);
        expect((await update("p2",{goal:"stale"},{ifRevision:before.revision})).code).toBe("REVISION_CONFLICT");
        expect((await update("p2",{artifacts:[]})).code).toBe("REVISION_REQUIRED");
        expect((await call("get",{taskId:"p2",field:"artifacts",offset:250})).items).toHaveLength(5);
        const ctx = (await call("get",{taskId:"p2",view:"resume"})).record;
        expect(ctx.counts.artifacts).toBe(255);
        expect(ctx.artifacts).toBeUndefined();
        expect((await update("p2",{nextActions:["review"]},{ifRevision:ctx.revision})).success).toBe(true);
        expect(JSON.stringify(await call("list"))).not.toContain("file254");
        expect((await read("p2")).artifacts.length).toBe(255);
    });
    it("previews explicit links, keeps original records intact, validates all targets before a batch",async()=>{
        await make("legacy",{}, {plan:[{taskId:"l1",phase:"support",dependsOn:[]},{taskId:"l2",dependsOn:["l1"]}]});
        await make("l1"); await make("l2"); await make("legacy-t03");
        const b = await call("board",{rootId:"legacy",propose:true,groupRoles:{support:"optional"}});
        expect(b.tasks.map(t=>t.task_id)).toEqual(["legacy","l1","l2"]);
        expect(b.changes.length).toBe(2);
        expect((await call("organize",{changes:b.changes})).dryRun).toBe(true);
        expect((await read("l1")).structure).toEqual({});
        await update("l2",{notes:"changed"});
        expect((await call("organize",{changes:b.changes,dryRun:false})).code).toBe("REVISION_CONFLICT");
        expect((await read("l1")).structure).toEqual({});
        const next = await call("board",{rootId:"legacy",propose:true});
        expect((await call("organize",{changes:next.changes,dryRun:false})).success).toBe(true);
        expect((await read("l1")).structure.parentId).toBe("legacy");
        expect((await call("board",{rootId:"legacy",previewPlan:false})).tasks.length).toBe(3);
        await edit("l1",{parentId:""});
        expect((await call("board",{rootId:"legacy"})).tasks.length).toBe(2);
    });
    it("rejects cross-lane updates and same-lane lease conflicts, handles read-only inheritance",async()=>{
        const docs = [{role:"current",uri:"file:///C:/work/current.md"},{role:"history",uri:"old"}];
        const workspaces = [{path:"C:/Work/W1",access:"write"}];
        await make("team",{workspaces,documents:docs});
        await make("sub",{parentId:"team"});
        await make("nested",{workspaces:[{path:"c:\\work\\w1\\internal",access:"write"}]});
        await make("sibling",{workspaces:[{path:"C:/work/W11",access:"write"}]});
        const sub = (await call("get",{taskId:"sub",view:"resume"})).record;
        expect(sub.workspaces[0].access).toBe("read");
        expect(sub.documents.map(d=>d.role)).toEqual(["current"]);
        expect((await call("claim",{taskId:"team"})).success).toBe(true);
        expect((await call("claim",{taskId:"team"},"B")).code).toBe("LEASE_HELD");
        expect((await call("append",{taskId:"team",artifacts:["x"]},"B")).code).toBe("LEASE_HELD");
        expect((await call("claim",{taskId:"nested"},"B")).code).toBe("WORKSPACE_BUSY");
        expect((await call("claim",{taskId:"sibling"},"B")).success).toBe(true);
        const foreign = {taskId:"foreign",goal:"foreign",structure:{workspaces}};
        await call("create",foreign,"B","peer");
        const busy = await call("claim",{taskId:"foreign"},"B","peer");
        expect(busy.code).toBe("WORKSPACE_BUSY"); expect(busy.conflict).toBeUndefined();
        for (const n of ["focus","claim","organize"]) expect((await call(n,{scope,taskId:"team"},"B","peer")).error).toMatch(/lane isolation/);
        expect((await call("claim",{taskId:"team",action:"renew"})).success).toBe(true);
        expect((await call("claim",{taskId:"team",action:"release"})).success).toBe(true);
        expect((await call("claim",{taskId:"nested"},"B")).success).toBe(true);
    });
    it("links review evidence to its exact version",async()=>{
        const g={id:"shape",stage:"finish",version:"v2",label:"shape approved",evidence:"decision.md",evidenceVersion:"v1"};
        await make("review",{gates:[g]});
        expect((await update("review",{status:"completed"})).code).toBe("ACCEPTANCE_BLOCKED");
        await edit("review",{gates:[{...g,evidenceVersion:"v2"}]});
        expect((await update("review",{status:"completed",outcome:"success"})).success).toBe(true);
        await update("review",{status:"planned"});
        expect((await read("review")).completed_at).toBe("");
    });
    it("prevents indirect closure regression and preserves closed parent membership",async()=>{
        await make("hier");
        await make("middle",{parentId:"hier"});
        await make("leaf",{parentId:"middle"});
        await make("opt",{parentId:"hier",participation:"optional"});
        await update("leaf",{status:"completed"});
        await update("middle",{status:"completed"});
        expect((await update("leaf",{status:"planned"})).code).toBe("REOPEN_DEPENDENT_FIRST");
        await call("append",{taskId:"hier",artifacts:["a"],decisions:["x"],learnings:["y"]});
        expect((await call("archive",{taskId:"hier",outcome:"success"})).success).toBe(true);
        expect((await edit("opt",{participation:"required"})).code).toBe("PARENT_CLOSED");
        expect((await edit("middle",{parentId:""})).code).toBe("PARENT_CLOSED");
        expect((await update("middle",{status:"planned"})).code).toBe("REOPEN_DEPENDENT_FIRST");
    });
    it("previews a valid group even alongside broken legacy references",async()=>{
        await make("badplan",{}, {plan:[{taskId:"incomplete",dependsOn:["no-task"]}]});
        await make("incomplete"); await make("clean");
        await make("goodplan",{}, {plan:[{taskId:"clean"}]});
        const b=await call("board",{rootId:"goodplan",propose:true});
        expect(b.changes.map(c=>c.taskId)).toEqual(["clean"]);
        expect(b.warnings.some(w=>w.code==="MISSING_DEPENDENCY")).toBe(true);
    });
    it("rejects changed parent plans during adoption",async()=>{
        await make("adopt",{}, {plan:[{taskId:"proposed"}]});
        await make("proposed");
        const b = await call("board",{rootId:"adopt",propose:true});
        expect((await update("adopt",{plan:[]},{ifRevision:(await read("adopt")).revision})).success).toBe(true);
        expect((await call("organize",{changes:b.changes,dryRun:false})).code).toBe("PLAN_CHANGED");
        expect((await read("proposed")).structure).toEqual({});
    });
    it("releases claims at terminal state and never reactivates an old claim",async()=>{
        const workspaces = [{path:"C:/Work/claims",access:"write"}];
        await make("first",{workspaces}); await make("second",{workspaces});
        expect((await call("claim",{taskId:"first"})).success).toBe(true);
        expect((await update("first",{status:"completed"})).success).toBe(true);
        expect((await call("claim",{taskId:"second"},"B")).success).toBe(true);
        expect((await update("first",{status:"planned"})).success).toBe(true);
        expect((await read("first")).claimedUntil).toBeUndefined();
    });
    it("serializes simultaneous appends in separate Node processes and detects duplicate create",async()=>{
        await make("race");
        const script = [
            "import {createWorkingMemoryStore as create} from "+JSON.stringify(pathToFileURL(path.resolve("dist/store/working-memory-store.js")).href)+";",
            "const s=create("+JSON.stringify({dbPath,tableName})+");",
            "const id=process.argv[1]; await s.initialize();",
            "const res=await s.create({task_id:'race-once',scope:'agent:test',goal:'one row'});",
            "for(let i=0;i<8;i++){const r=await s.append('agent:test','race',{decisions:[id+i]});if(!r.success)throw Error(r.error);}",
            "await s.close();console.log(res.success);"
        ].join("\n");
        const runs=await Promise.all(["A","B","C"].map(id=>promisify(execFile)(process.execPath,["--input-type=module","-e",script,id],{timeout:25000})));
        expect(runs.filter(r=>r.stdout.trim()==="true")).toHaveLength(1);
        const rec=await read("race");
        expect(new Set(rec.decisions).size).toBe(24);
        expect((await getWorkingMemoryStore().list({scope,limit:100})).tasks.filter(t=>t.task_id==="race-once")).toHaveLength(1);
    });
});
