import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'

const target = new URL('../panel/dist/panel/http/routes/chat-memory.js', import.meta.url)
let source = await readFile(target, 'utf8')
if (
  createHash('sha256').update(source).digest('hex') !==
  '2707315086221df1b18a047ff75c47b8e9c9b8796f6bff83598072300c669681'
)
  throw new Error('MemoryPanel source does not match the pinned version')
const anchor = 'function parseChatMemoryAssetId(assetId) {\n'
if (source.split(anchor).length !== 2) throw new Error('MemoryPanel parser anchor is not unique')
source = source.replace(
  anchor,
  `${anchor}    const orca = /^chat_memory-(.+)-project-assistant:([0-9a-f-]{36})$/.exec(assetId);
    if (orca && orca[1].endsWith(orca[2])) {
        return { teamId: orca[1], agentId: 'project-assistant:' + orca[2] };
    }
`
)
await writeFile(target, source)

const web = new URL('../panel/web/dist/assets/main-BKcSm2jb.js', import.meta.url)
let client = await readFile(web, 'utf8')
if (
  createHash('sha256').update(client).digest('hex') !==
  '014210eb76dd8fc7de206dd51246ae126e33661e8d97fefc5b8e0e97b2a4b05b'
)
  throw new Error('MemoryPanel client does not match the pinned version')
const roleGuard = 'function Xp({children:e}){return Js()==="admin"?'
if (client.split(roleGuard).length !== 2) throw new Error('MemoryPanel role guard is not unique')
client = client.replace(roleGuard, 'function Xp({children:e}){return hi().auth?.isAdmin===true?')
for (const [before, after] of [
  ['[_,k]=v.useState("L1")', '[_,k]=v.useState("L0")'],
  ['["L0","L1","L2","L3"].forEach', '["L0"].forEach']
]) {
  if (client.split(before).length !== 2) throw new Error('MemoryPanel layer anchor is not unique')
  client = client.replace(before, after)
}
const layerStart = client.indexOf('W5=[')
const layerEnd = client.indexOf('],dte=', layerStart)
if (layerStart < 0 || layerEnd < 0) throw new Error('MemoryPanel layer choices are missing')
const layers = client.slice(layerStart, layerEnd + 1)
const firstLayerEnd = layers.indexOf('},{id:"L1"')
if (firstLayerEnd < 0) throw new Error('MemoryPanel L0 choice is missing')
client = client.replace(layers, layers.slice(0, firstLayerEnd + 1) + ']')
await writeFile(web, client)
