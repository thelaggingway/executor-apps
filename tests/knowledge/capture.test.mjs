import {test} from 'node:test';
import assert from 'node:assert/strict';
import {capture} from '../../scripts/knowledge-capture.mjs';
const card={domain:'Decisions',project:'Project A',title:'Boundary',body:'Keep tasks separate.',source:'https://app.notion.com/p/'+'a'.repeat(32)};
test('source-first, replay, index, revisions and review gates',async()=>{
 let row, writes=0, reads=0;
 const k={capabilities:async()=>({read:true,write:true,collection:'shared',delete:false}),listDocuments:async()=>({items:row?[row]:[],total:row?1:0}),createDocument:async({input})=>{writes++;return row={...input,id:'sample',version:1,indexed:false}},getDocument:async()=>row,updateDocument:async({input})=>{writes++;return row={...row,...input,version:input.version+1}}};
 const tools={knowledge:{knowledge:k},notion:{mcp:{'notion-fetch':async()=>{reads++;return {structuredContent:{page_last_edited_at:'now',text:`<page url="${card.source}"><properties>{"State":"Current"}</properties><content>${card.body} Next.</content>`}}}}}};
 const run=async(body=card.body,n=0,rev='now')=>(await capture(tools,'client','notion',{...card,body},rev,n,true)).state;
 assert.equal(await run('personal transcript'),'review');assert.equal(reads,0);
 assert.equal(await run(card.body,0,'stale'),'source_changed');assert.equal(await run('Missing.'),'source_changed');assert.equal(writes,0);
 assert.equal((await capture(tools,'client','notion',card,'now')).state,'ready');assert.equal(writes,0);
 assert.equal(await run(),'check_index');row.indexed=true;assert.equal(await run(),'verified');assert.equal(writes,1);
 assert.equal(await run('Next.'),'conflict');assert.equal(await run('Next.',2),'conflict');assert.equal(await run('Next.',1),'verified');assert.equal(await run('Next.',1),'verified');assert.equal(writes,2);
 row.source='different';assert.equal(await run(),'conflict');assert.equal(writes,2);
});
