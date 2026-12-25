/** Read-only Notion row inventory, using the caller's existing account.
 * Run per collection. A returned error is never a complete inventory.
 * Supply the real select/status columns in order, e.g. State then Area.
 */
export async function inventory(tools, accountId, url, columns, maxRequests = 32) {
  const rows = new Map();
  let calls = 0;
  const query = async (filters, cursor) => {
    if (++calls > maxRequests) throw Error('inventory_budget');
    const data = {mode:'rows', data_source_url:url, limit:100,
      filter_properties:columns.map(c=>c.property)};
    if (filters.length) data.filter = {type:'group',operator:'and',filters};
    if (cursor) data.start_cursor = cursor;
    const x = await tools.notion.mcp['notion-query-data-sources']({accountId,input:{data}});
    const r = x.structuredContent ?? JSON.parse(x.content[0].text);
    if (x.isError || r.error || !Array.isArray(r.results) || typeof r.has_more !== 'boolean') throw Error('inventory_unavailable');
    return r;
  };
  async function scan(filters, depth) {
    const cursors = new Set(), sample = new Map();
    let cursor;
    for (;;) {
      const page = await query(filters,cursor);
      for (const row of page.results) {
        if (!row.url || sample.has(row.url)) throw Error('inventory_unstable');
        sample.set(row.url,row);
      }
      if (!page.has_more) break;
      if (!page.next_cursor) {
        // Partition the *whole* segment, not just the rows we saw. Each branch
        // either equals one observed value, is empty, or matches none of them.
        const col=columns[depth];
        if (!col) throw Error('inventory_incomplete');
        const values=[...new Set([...sample.values()].map(r=>r[col.property]).filter(v=>typeof v==='string' && v))];
        if (!values.length) throw Error('inventory_unsplittable');
        const pred = (operator,value) => ({type:'property',property:col.property,propertyType:col.propertyType,operator,
          ...(value===undefined?{}:{value:{type:'exact',value}})});
        for (const v of values) await scan([...filters,pred('enum_is',v)],depth+1);
        await scan([...filters,pred('is_empty')],depth+1);
        await scan([...filters,pred('is_not_empty'),...values.map(v=>pred('enum_is_not',v))],depth+1);
        if ([...sample.keys()].some(id=>!rows.has(id))) throw Error('inventory_gap');
        return;
      }
      if (cursors.has(page.next_cursor)) throw Error('inventory_repeated_cursor');
      cursor=page.next_cursor; cursors.add(cursor);
    }
    for(const [id,row] of sample){
      if(rows.has(id)) throw Error('inventory_overlap');
      rows.set(id,row);
    }
  }
  await scan([],0);
  return {calls,rows:[...rows.values()]};
}
