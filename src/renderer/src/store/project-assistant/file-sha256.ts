import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex } from '@noble/hashes/utils'

export async function hashFileSha256(file: File): Promise<string> {
  const hash = sha256.create()
  const reader = file.stream().getReader()
  while (true) {
    const { done, value } = await reader.read()
    if (done) {
      break
    }
    hash.update(value)
  }
  return bytesToHex(hash.digest())
}
