import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
const patch = JSON.parse(await readFile(new URL('./history-patch.json', import.meta.url), 'utf8'))
const target = new URL(`../${patch.path}`, import.meta.url)
let source = await readFile(target, 'utf8')
if (createHash('sha256').update(source).digest('hex') !== patch.sha256)
  throw new Error('MemoryCore history patch requires the pinned workspace router')
for (const edit of patch.edits) {
  if (source.split(edit.before).length !== 2)
    throw new Error('MemoryCore history patch anchor is not unique')
  source = source.replace(edit.before, edit.after)
}
await writeFile(target, source)
