import type {
  ImageId,
  MessageImageData,
  ProjectAssistantBridge,
  Result
} from '@orca-cloud/project-assistant-contract'
import { safely } from './assistant-state'

export function createMessageImageCache(bridge: ProjectAssistantBridge) {
  const cache = new Map<ImageId, Promise<Result<MessageImageData>>>()
  return {
    clear: () => cache.clear(),
    get: (imageId: ImageId): Promise<Result<MessageImageData>> => {
      const cached = cache.get(imageId)
      if (cached) {
        return cached
      }
      const pending = safely(() => bridge.getMessageImage({ imageId })).then((result) => {
        if (result.kind === 'error') {
          cache.delete(imageId)
        }
        return result
      })
      cache.set(imageId, pending)
      return pending
    }
  }
}
