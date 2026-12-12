import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'vitest'
import { buildProjectAssistantContract } from './build-project-assistant-contract.mjs'

test('builds the working tree into the installed copy instead of the stale copy', () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-contract-build-'))
  const write = (path, contents) => {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, contents)
  }
  try {
    const link = process.platform === 'win32' ? 'junction' : 'dir'
    const source = join(root, 'cloud/packages/project-assistant-contract')
    const installed = join(root, 'installed-copy')
    const manifest = JSON.stringify({
      name: '@orca-cloud/project-assistant-contract',
      type: 'module'
    })
    const config = JSON.stringify({
      compilerOptions: {
        target: 'ES2022',
        module: 'NodeNext',
        moduleResolution: 'NodeNext',
        strict: true,
        declaration: true,
        noEmit: false,
        outDir: 'dist',
        rootDir: 'src'
      },
      include: ['src/**/*.ts']
    })
    // A copy left by an earlier install: old content, a file deleted since, no link to the working tree.
    write(join(installed, 'package.json'), manifest)
    write(join(installed, 'tsconfig.build.json'), config)
    write(join(installed, 'src/index.ts'), 'export const answer: number = 1\n')
    write(join(installed, 'src/removed.ts'), 'export const removed = true\n')
    write(join(installed, 'dist/kept.txt'), 'output is not an input\n')
    write(join(source, 'package.json'), manifest)
    write(join(source, 'tsconfig.build.json'), config)
    write(join(source, 'src/index.ts'), 'export const answer: number = 42\n')
    mkdirSync(join(root, 'node_modules/@orca-cloud'), { recursive: true })
    symlinkSync(
      resolve(import.meta.dirname, '../../node_modules/typescript'),
      join(root, 'node_modules/typescript'),
      link
    )
    symlinkSync(installed, join(root, 'node_modules/@orca-cloud/project-assistant-contract'), link)

    const result = buildProjectAssistantContract(root)

    assert.equal(result.code, 0)
    assert.equal(
      readFileSync(join(installed, 'dist/index.js'), 'utf8'),
      'export const answer = 42;\n'
    )
    assert.equal(existsSync(join(installed, 'dist/removed.js')), false)
    assert.equal(existsSync(join(installed, 'dist/kept.txt')), true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
