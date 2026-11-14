import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'

for (const name of ['workspace-patch.json', 'owner-patch.json']) {
  const patch = JSON.parse(await readFile(new URL(`./${name}`, import.meta.url), 'utf8'))
  const target = new URL(`../${patch.path}`, import.meta.url)
  let source = await readFile(target, 'utf8')
  if (createHash('sha256').update(source).digest('hex') !== patch.sha256) {
    throw new Error('MemoryCore source does not match the pinned workspace registry')
  }
  for (const edit of patch.edits) {
    if (source.split(edit.before).length !== 2) {
      throw new Error('MemoryCore workspace patch anchor is not unique')
    }
    source = source.replace(edit.before, edit.after)
  }
  await writeFile(target, source)
}
