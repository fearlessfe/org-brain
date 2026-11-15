import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { z } from 'zod'

const EnvelopeSchema = z
  .object({ nonce: z.string(), tag: z.string(), ciphertext: z.string() })
  .strict()

export function createCredentialCipher(rawKey: string) {
  const key = Buffer.from(
    z
      .string()
      .regex(/^[a-f0-9]{64}$/i)
      .parse(rawKey),
    'hex'
  )
  function aad(issuer: string, subject: string, name: string) {
    return Buffer.from(JSON.stringify([issuer, subject, name]))
  }
  return {
    seal(issuer: string, subject: string, name: string, value: string) {
      const nonce = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, nonce)
      cipher.setAAD(aad(issuer, subject, name))
      const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
      return {
        nonce: nonce.toString('base64'),
        tag: cipher.getAuthTag().toString('base64'),
        ciphertext: ciphertext.toString('base64')
      }
    },
    open(issuer: string, subject: string, name: string, input: unknown): Uint8Array {
      const envelope = EnvelopeSchema.parse(input)
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.nonce, 'base64'))
      decipher.setAAD(aad(issuer, subject, name))
      decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'))
      return Buffer.concat([
        decipher.update(Buffer.from(envelope.ciphertext, 'base64')),
        decipher.final()
      ])
    }
  }
}
