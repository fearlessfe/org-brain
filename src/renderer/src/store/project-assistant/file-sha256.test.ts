import { describe, expect, it } from 'vitest'
import { hashFileSha256 } from './file-sha256'

describe('hashFileSha256', () => {
  it('hashes the actual file bytes', async () => {
    const file = new File([Buffer.from('61', 'hex'), Buffer.from('6263', 'hex')], 'abc.txt')
    expect(await hashFileSha256(file)).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    )
  })
})
