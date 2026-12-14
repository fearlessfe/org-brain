import { createHash, createHmac } from 'node:crypto'

export type S3PresignConfig = {
  endpoint: string
  bucket: string
  region: string
  accessKeyId: string
  secretAccessKey: string
  sessionToken?: string
}

export type PresignS3ObjectInput = {
  method: 'GET' | 'HEAD' | 'PUT'
  objectKey: string
  expiresInSeconds: number
  contentType?: string
  checksumSha256?: string
  now?: Date
}

export type PresignedS3ObjectUrl = {
  url: string
  headers: Record<string, string>
}

function uriEncode(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`
  )
}

function hmac(key: string | Buffer, value: string): Buffer {
  return createHmac('sha256', key).update(value, 'utf8').digest()
}

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

function endpointPath(endpoint: URL): string {
  const prefix = endpoint.pathname.replace(/^\/+|\/+$/g, '')
  if (!prefix) return ''
  try {
    return `/${prefix
      .split('/')
      .map((segment) => uriEncode(decodeURIComponent(segment)))
      .join('/')}`
  } catch {
    throw new Error('S3 endpoint contains invalid path encoding')
  }
}

function parseEndpoint(value: string): URL {
  const endpoint = new URL(value)
  if (endpoint.protocol !== 'https:' && endpoint.protocol !== 'http:') {
    throw new Error('S3 endpoint must use HTTPS')
  }
  const isLoopback = ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname)
  if (endpoint.protocol === 'http:' && !isLoopback) {
    throw new Error('S3 endpoint may use HTTP only on localhost')
  }
  if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
    throw new Error('S3 endpoint must not contain credentials, query parameters, or a fragment')
  }
  return endpoint
}

function normalizeContentType(value: string): string {
  if (/[\r\n]/.test(value)) throw new Error('contentType must not contain line breaks')
  const normalized = value.trim().replace(/\s+/g, ' ')
  if (!normalized) throw new Error('contentType must not be empty')
  return normalized
}

export function presignS3ObjectUrl(
  config: S3PresignConfig,
  input: PresignS3ObjectInput
): PresignedS3ObjectUrl {
  if (!config.bucket || !config.region || !config.accessKeyId || !config.secretAccessKey) {
    throw new Error('S3 bucket, region, and credentials must not be empty')
  }
  if (!input.objectKey) throw new Error('objectKey must not be empty')
  if (
    !Number.isInteger(input.expiresInSeconds) ||
    input.expiresInSeconds < 1 ||
    input.expiresInSeconds > 3600
  ) {
    throw new Error('expiresInSeconds must be an integer between 1 and 3600')
  }

  const endpoint = parseEndpoint(config.endpoint)
  const now = input.now ?? new Date()
  if (!Number.isFinite(now.getTime())) throw new Error('now must be a valid Date')

  const isoDate = now.toISOString()
  const date = isoDate.slice(0, 10).replace(/-/g, '')
  const amzDate = `${date}T${isoDate.slice(11, 19).replace(/:/g, '')}Z`
  const credentialScope = `${date}/${config.region}/s3/aws4_request`
  const contentType =
    input.contentType === undefined ? undefined : normalizeContentType(input.contentType)
  const checksum = input.checksumSha256
    ? Buffer.from(input.checksumSha256, 'hex').toString('base64')
    : undefined
  if (input.checksumSha256 && !/^[a-f0-9]{64}$/.test(input.checksumSha256)) {
    throw new Error('checksumSha256 must be a lowercase SHA-256 hex digest')
  }
  const host = endpoint.host
  const headers: Array<[string, string]> = [
    ...(contentType === undefined ? [] : [['content-type', contentType] as [string, string]]),
    ['host', host],
    ...(checksum === undefined ? [] : [['x-amz-checksum-sha256', checksum] as [string, string]])
  ]
  const signedHeaders = headers.map(([name]) => name).join(';')
  const canonicalHeaders = headers.map(([name, value]) => `${name}:${value}\n`).join('')
  const canonicalUri = `${endpointPath(endpoint)}/${uriEncode(config.bucket)}/${input.objectKey
    .split('/')
    .map(uriEncode)
    .join('/')}`

  const parameters: Array<[string, string]> = [
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
    ['X-Amz-Credential', `${config.accessKeyId}/${credentialScope}`],
    ['X-Amz-Date', amzDate],
    ['X-Amz-Expires', String(input.expiresInSeconds)],
    ['X-Amz-SignedHeaders', signedHeaders]
  ]
  if (config.sessionToken !== undefined) {
    parameters.push(['X-Amz-Security-Token', config.sessionToken])
  }
  const canonicalQuery = parameters
    .map(([key, value]): [string, string] => [uriEncode(key), uriEncode(value)])
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join('&')

  const canonicalRequest = [
    input.method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    'UNSIGNED-PAYLOAD'
  ].join('\n')
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256(canonicalRequest)
  ].join('\n')
  const signingKey = hmac(
    hmac(hmac(hmac(`AWS4${config.secretAccessKey}`, date), config.region), 's3'),
    'aws4_request'
  )
  const signature = createHmac('sha256', signingKey).update(stringToSign, 'utf8').digest('hex')

  return {
    url: `${endpoint.origin}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`,
    headers: Object.fromEntries(
      headers.filter(([name]) => name !== 'host').map(([name, value]) => [name, value])
    )
  }
}
