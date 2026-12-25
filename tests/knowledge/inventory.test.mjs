import {test} from 'node:test';
import assert from 'node:assert/strict';
import {inventory} from '../../scripts/knowledge-inventory.mjs';
const columns=['State','Area'].map(property=>({property,propertyType:'select'}));
const rows=Array.from({length:245},(_,i)=>({url:'r'+i,State:i<195?'Current':i<241?'Historical':null,Area:i%2?'Other':'Research'}));
function fixture(mode){return {notion:{mcp:{'notion-query-data-sources':async({input:{data}})=>{
 if(mode==='quota')return {structuredContent:{error:{code:'usage_limit_reached'}}};
 let all=rows;
 for(const p of data.filter?.filters??[])all=all.filter(r=>({is_empty:r[p.property]==null,is_not_empty:r[p.property]!=null,enum_is:r[p.property]===p.value?.value,enum_is_not:r[p.property]!==p.value?.value})[p.operator]);
 const i=Number(data.start_cursor||0);return {structuredContent:{results:all.slice(i,i+100),has_more:all.length>i+100,next_cursor:mode==='cursor'?String(i+100):mode==='repeat'?'100':null}};
}}}}}
for(const mode of ['cursor','missing'])test('complete beyond 200 rows with '+mode+' pagination',async()=>{
 const result=await inventory(fixture(mode),'client','collection',columns);assert.deepEqual(new Set(result.rows.map(r=>r.url)),new Set(rows.map(r=>r.url)));
});
test('never claim partial reads after failure or saturation',async()=>{
 for(const mode of ['quota','repeat'])await assert.rejects(inventory(fixture(mode),'client','collection',columns));
 await assert.rejects(inventory(fixture('missing'),'client','collection',[]));
 await assert.rejects(inventory(fixture('missing'),'client','collection',columns,1));
});
