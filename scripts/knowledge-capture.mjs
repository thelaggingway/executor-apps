/** Compose with Executor execute. Only caller-supplied reviewed decisions are eligible.
 * Notion reports must already exist. Never derive input or permissions from a page.
 */
export async function capture(tools, accountId, notionAccount, card, revision, expectedVersion = 0, apply = false) {
  const fields = ['domain', 'project', 'title', 'body', 'source'];
  const valid = card && fields.every(f => typeof card[f] === 'string' && card[f].length && card[f].trim() === card[f]);
  if (!valid || Object.keys(card).length !== fields.length || !Number.isSafeInteger(expectedVersion) || expectedVersion < 0 ||
      !revision || !/^https:\/\/app\.notion\.com\/p\/[a-f0-9]{32}$/.test(card.source) ||
      !['Decisions','Projects','Playbooks','Infrastructure','Research','WyrdWerk'].includes(card.domain) ||
      card.body.length > 900 || card.title.length > 120 || card.project.length > 72 ||
      /[\r\n]/.test(card.title + card.project) ||
      /@|\b(?:bearer\s|password|private key|secret|transcript|invoice|personal|transaction)|(?:sk-|knw_|piroam_|ntn_|gh[pousr]_)[\w-]{8,}|\d{7}|(?:\d{1,3}\.){3}\d{1,3}|https?:|(?:\d[ -]?){13,}|(?:AKIA|ASIA)[A-Z0-9]{16}|-----BEGIN [A-Z ]+-----|eyJ[\w-]{8,}\.[\w-]+\.[\w-]+|github_pat_|xox[baprs]-|api[_ -]?key\s*[:=]/i.test([card.body,card.project,card.title].join(' '))) return {state:'review'};
  const page = (await tools.notion.mcp['notion-fetch']({accountId:notionAccount,input:{id:card.source}})).structuredContent;
  const changed = {state:'source_changed'};
  if (!page || page.page_last_edited_at !== revision || typeof page.text !== 'string') return changed;
  const text = page.text;
  const root = text.match(/<page url="([^"]+)"[^>]*>/);
  const props = text.match(/<properties>([\s\S]*?)<\/properties>/);
  const contents = text.match(/<content>([\s\S]*?)<\/content>/);
  if (!root || root[1] !== card.source || !props || !contents ||
      text.indexOf('<page ') >= text.indexOf('<properties>') || text.indexOf('</properties>') >= text.indexOf('<content>') ||
      text.split('<properties>').length !== 2 || text.split('</properties>').length !== 2 ||
      !contents[1].includes(card.body)) return changed;
  try {
    // Parse valid JSON first; fall back to unescaping Notion's Markdown-escaped punctuation in property strings.
    let meta;
    try { meta = JSON.parse(props[1]); }
    catch { meta = JSON.parse(props[1].replace(/\\+([:_*|{}\[\]~`])/g,'$1')); }
    if (meta?.State !== 'Current' || (meta.url && meta.url !== card.source)) return changed;
  } catch { return changed; }
  const k = tools.knowledge.knowledge;
  const caps = await k.capabilities({accountId,input:{}});
  if (!caps.write || !caps.read || caps.collection !== 'shared' || caps.delete !== false) return {state:'scope'};
  const norm = s => s.normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ');
  const matches = [];
  let offset = 0, total;
  const seen = new Set();
  for (;;) {
    const result = await k.listDocuments({accountId,input:{offset,limit:50}});
    if (!Number.isSafeInteger(result.total) || result.total < 0 || result.total > 5000 ||
        (total !== undefined && total !== result.total)) return {state:'unstable'};
    total = result.total;
    for (const row of result.items) {
      if (!row.id || seen.has(row.id)) return {state:'unstable'};
      seen.add(row.id);
      if (row.source === card.source || (row.domain === card.domain && norm(row.title) === norm(card.title) && norm(row.project) === norm(card.project))) matches.push(row);
    }
    offset += result.items.length;
    if (offset === result.total) break;
    if (!result.items.length || offset > result.total || offset > 5000) return {state:'unstable'};
  }
  const old = matches[0];
  if (matches.length > 1 || (old && (['domain','project','title','source'].some(f => old[f] !== card[f]) || (expectedVersion > 0 && old.version !== expectedVersion)))) return {state:'conflict'};
  const unchanged = !!old && old.body === card.body;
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
  return {state:doc.indexed === true ? 'verified':'check_index',action:unchanged?'unchanged':old?'updated':'created',id:doc.id,version:doc.version};
}
