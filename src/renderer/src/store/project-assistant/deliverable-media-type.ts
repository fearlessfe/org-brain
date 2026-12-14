import { DELIVERABLE_MEDIA_TYPE_BY_EXTENSION } from '@orca-cloud/project-assistant-contract'

const extensions: Record<string, string> = DELIVERABLE_MEDIA_TYPE_BY_EXTENSION

export function deliverableMediaType(file: File): string {
  if (file.type && file.type !== 'application/octet-stream') {
    return file.type
  }
  const extension = file.name.split('.').pop()?.toLowerCase() ?? ''
  return extensions[extension] ?? 'application/octet-stream'
}
