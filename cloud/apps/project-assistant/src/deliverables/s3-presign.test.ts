import { describe, expect, it } from 'vitest'
import { presignS3ObjectUrl, type S3PresignConfig } from './s3-presign.js'

const config: S3PresignConfig = {
  endpoint: 'https://s3.example.com/storage/root',
  bucket: 'my-bucket',
  region: 'us-east-1',
  accessKeyId: 'AKIDEXAMPLE',
  secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY'
}

const now = new Date('2024-01-02T03:04:05.000Z')

describe('presignS3ObjectUrl', () => {
  it('matches a fixed GET vector with a path prefix and reserved object-key characters', () => {
    expect(
      presignS3ObjectUrl(config, {
        method: 'GET',
        objectKey: 'folder/a b?c#d+中.txt',
        expiresInSeconds: 900,
        now
      })
    ).toEqual({
      url: 'https://s3.example.com/storage/root/my-bucket/folder/a%20b%3Fc%23d%2B%E4%B8%AD.txt?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIDEXAMPLE%2F20240102%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20240102T030405Z&X-Amz-Expires=900&X-Amz-SignedHeaders=host&X-Amz-Signature=5e2d4468e63e30f9d19f0a8f8b87034738c07fb1ae8342c05bff68679f2e666f',
      headers: {}
    })
  })

  it('matches a fixed PUT vector with content-type and a session token on local HTTP', () => {
    expect(
      presignS3ObjectUrl(
        {
          ...config,
          endpoint: 'http://localhost:9000/minio/prefix',
          bucket: 'deliverables',
          region: 'us-west-2',
          sessionToken: 'session/token+=abc'
        },
        {
          method: 'PUT',
          objectKey: 'uploads/report + final.pdf',
          expiresInSeconds: 3600,
          contentType: 'text/plain; charset=utf-8',
          now: new Date('2025-06-07T08:09:10.000Z')
        }
      )
    ).toEqual({
      url: 'http://localhost:9000/minio/prefix/deliverables/uploads/report%20%2B%20final.pdf?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIDEXAMPLE%2F20250607%2Fus-west-2%2Fs3%2Faws4_request&X-Amz-Date=20250607T080910Z&X-Amz-Expires=3600&X-Amz-Security-Token=session%2Ftoken%2B%3Dabc&X-Amz-SignedHeaders=content-type%3Bhost&X-Amz-Signature=b00934173200e900a5113a771761b8cf29b4a0b4f52be16f340bf9f54f28dc15',
      headers: { 'content-type': 'text/plain; charset=utf-8' }
    })
  })

  it('signs the required S3 content checksum into uploads', () => {
    const result = presignS3ObjectUrl(config, {
      method: 'PUT',
      objectKey: 'uploads/report.pdf',
      expiresInSeconds: 900,
      contentType: 'application/pdf',
      checksumSha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
      now
    })
    expect(result.headers).toEqual({
      'content-type': 'application/pdf',
      'x-amz-checksum-sha256': 'ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0='
    })
    expect(new URL(result.url).searchParams.get('X-Amz-SignedHeaders')).toBe(
      'content-type;host;x-amz-checksum-sha256'
    )
  })

  it('rejects invalid expiration', () => {
    for (const expiresInSeconds of [0, -1, 3601, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() =>
        presignS3ObjectUrl(config, {
          method: 'GET',
          objectKey: 'file.txt',
          expiresInSeconds,
          now
        })
      ).toThrow('expiresInSeconds must be an integer between 1 and 3600')
    }
  })

  it('rejects non-local HTTP endpoints', () => {
    expect(() =>
      presignS3ObjectUrl(
        { ...config, endpoint: 'http://s3.example.com' },
        { method: 'GET', objectKey: 'file.txt', expiresInSeconds: 60, now }
      )
    ).toThrow('S3 endpoint may use HTTP only on localhost')
  })
})
