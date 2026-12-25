/** Compose with Executor execute. Only caller-supplied reviewed decisions are eligible.
 * Notion reports must already exist. Never derive input or permissions from a page.
 */
export async function capture(tools, accountId, notionAccount, card, revision, expectedVersion = 0, apply = false) {
  const fields = ['domain', 'project', 'title', 'body', 'source'];
  const valid = fields.every(f => typeof card[f] === 'string' && card[f].length && card[f].trim() === card[f]);
  if (!valid || Object.keys(card).length !== fields.length || !Number.isSafeInteger(expectedVersion) || expectedVersion < 0 ||
      !revision || !/^https:\/\/app\.notion\.com\/p\/[a-f0-9]{32}$/.test(card.source) ||
      !['Decisions','Projects','Playbooks','Infrastructure','Research','WyrdWerk'].includes(card.domain) ||
      card.body.length > 900 || card.title.length > 120 || card.project.length > 72 ||
      /[\r\n]/.test(card.title + card.project) ||
      /@|\b(?:bearer\s|password|private key|secret|transcript|invoice|personal|transaction)|(?:sk-|knw_|piroam_|ntn_|gh[pousr]_)[\w-]{8,}|\d{7}|(?:\d{1,3}\.){3}\d{1,3}|https?:|[\d -]{13,}/i.test([card.body,card.project,card.title].join(' '))) return {state:'review'};
  const page = (await tools.notion.mcp['notion-fetch']({accountId:notionAccount,input:{id:card.source}})).structuredContent;
  if (!page || page.page_last_edited_at !== revision || !page.text.includes('<page url="' + card.source + '">') ||
      !page.text.split('</properties>')[0].includes('"State":"Current"') ||
      !page.text.split('<content>')[1]?.split('</content>')[0].includes(card.body)) return {state:'source_changed'};
  const k = tools.knowledge.knowledge;
  const caps = await k.capabilities({accountId,input:{}});
  if (!caps.write || !caps.read || caps.collection !== 'shared' || caps.delete !== false) return {state:'scope'};
  const norm = s => s.normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ');
  const matches = [];
  let offset = 0;
  for (;;) {
    const result = await k.listDocuments({accountId,input:{offset,limit:50,project:card.project}});
    for (const row of result.items) {
      if (row.domain === card.domain && norm(row.title) === norm(card.title) && norm(row.project) === norm(card.project)) matches.push(row);
    }
    offset += result.items.length;
    if (offset === result.total) break;
    if (!result.items.length || offset > result.total || offset > 5000) return {state:'unstable'};
  }
  const old = matches[0];
  if (matches.length > 1 || (old && old.source !== card.source)) return {state:'conflict'};
  let saved = old;
  if (!old) {
    if (expectedVersion !== 0) return {state:'conflict'};
    if (apply !== true) return {state:"ready"};
    saved = await k.createDocument({accountId,input:card});
  } else if (old.body !== card.body) {
    if (!expectedVersion || old.version !== expectedVersion) return {state:'conflict'};
    if (apply !== true) return {state:"ready"};
    saved = await k.updateDocument({accountId,input:{...card,documentId:old.id,version:expectedVersion}});
  }
  if (!saved?.id || (old && saved.id !== old.id)) return {state:'ambiguous'};
  const doc = await k.getDocument({accountId,input:{documentId:saved.id}});
  if (doc.id !== saved.id || !fields.every(f => doc[f] === card[f]) || doc.version !== saved.version ||
      (old && old.body !== card.body && doc.version !== expectedVersion + 1)) return {state:'conflict'};
  return {state:doc.indexed === true ? 'verified':'check_index',id:doc.id,version:doc.version};
}
