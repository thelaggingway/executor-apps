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
 assert.equal(await run('Next.'),'conflict');assert.equal(await run('Next.',2),'conflict');assert.equal(await run('Next.',1),'verified');assert.equal(await run('Next.',1),'conflict');assert.equal(await run('Next.',2),'verified');assert.equal(writes,2);
 row.source='different';assert.equal(await run(),'conflict');assert.equal(writes,2);
});
test('fail closed on fake properties, stale no-op, renamed source and unstable pagination',async()=>{
 const page={page_last_edited_at:'now'};
 const row={...card,id:'sample',version:3,indexed:true};let items=[row];
 const tools={notion:{mcp:{'notion-fetch':async()=>({structuredContent:page})}},knowledge:{knowledge:{
  capabilities:async()=>({read:true,write:true,collection:'shared',delete:false}),
  listDocuments:async({input})=>{assert.equal(input.project,undefined);return {total:items.length,items:items.slice(input.offset,input.offset+1)}},getDocument:async()=>row
 }}};
 const run=(c=card,v=0)=>capture(tools,'client','notion',c,'now',v,false);
 const set=props=>page.text=`<page url="${card.source}" icon="test">${props}<content>${card.body} "State":"Current"</content>`;
 for(const p of ['', '<properties>{}', '<properties>{"State":"Historical"}</properties>', '<properties>{"other":{"State":"Current"}}</properties>']){set(p);assert.equal((await run()).state,'source_changed')}
 set('<properties>{"Name":"a\\:b","State":"Current"}</properties>');
 assert.equal((await run(card,2)).state,'conflict');assert.equal((await run(card,3)).action,'unchanged');
 set('<properties>{"Source Key":"team-brain\\\\:project\\\\:123","State":"Current"}</properties>');
 assert.equal((await run(card,3)).action,'unchanged');
 for(const c of [{...card,title:'Other'},{...card,project:'Project  A'},{...card,domain:'Research'}])assert.equal((await run(c)).state,'conflict');
 items=[{...row,id:'different',source:'another',title:'unrelated'},row];assert.equal((await run()).action,'unchanged');items=[row,row];assert.equal((await run()).state,'unstable');
 for(const body of ['AKIA'+'A'.repeat(16),'-----BEGIN '+'PRIVATE KEY-----','eyJ'+'a'.repeat(10)+'.bbb.ccc'])assert.equal((await run({...card,body})).state,'review');
});
