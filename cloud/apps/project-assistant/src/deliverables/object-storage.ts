export type DeliverableUploadTarget = {
  method: 'PUT'
  url: string
  headers: Record<string, string>
  expiresAt: string
}

export type DeliverableDownloadTarget = {
  url: string
  expiresAt: string
}

export type DeliverableObjectStorage = {
  createUpload(input: {
    objectKey: string
    mediaType: string
    byteSize: number
    sha256: string
  }): DeliverableUploadTarget
  inspect(input: { objectKey: string }): Promise<{ byteSize: number; sha256?: string }>
  readText(input: { objectKey: string; maxBytes: number }): Promise<string>
  createDownload(input: {
    objectKey: string
    mediaType: string
    byteSize: number
    sha256: string
  }): DeliverableDownloadTarget
}
