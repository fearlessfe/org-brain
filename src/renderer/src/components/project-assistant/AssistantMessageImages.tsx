import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import {
  MAX_MESSAGE_IMAGES,
  type MessageImage,
  type MessageImageData
} from '@orca-cloud/project-assistant-contract'
import { useTranslate } from '@/i18n/use-translate'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { Button } from '@/components/ui/button'
import { PanZoomImageDialog } from '@/components/editor/document-images/PanZoomImageDialog'
import { prepareAssistantImage, type PreparedAssistantImage } from './assistant-image-preparation'

function MessageImageTile({
  store,
  image,
  onOpen
}: {
  store: ProjectAssistantStore
  image: MessageImage
  onOpen: (src: string) => void
}) {
  const t = useTranslate()
  const [loaded, setLoaded] = useState<MessageImageData | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let active = true
    setLoaded(null)
    setFailed(false)
    void store.getMessageImage(image.id).then((result) => {
      if (!active) {
        return
      }
      if (result.kind === 'ok') {
        setLoaded(result.value)
      } else {
        setFailed(true)
      }
    })
    return () => {
      active = false
    }
  }, [store, image.id])

  if (failed) {
    return (
      <div className="flex h-28 w-28 items-center justify-center rounded-2xl border border-border bg-muted px-2 text-center text-xs text-muted-foreground">
        {t('projectAssistant.imageLoadFailed', 'Could not load image')}
      </div>
    )
  }

  if (!loaded) {
    return <div className="h-28 w-28 animate-pulse rounded-2xl border border-border bg-muted" />
  }

  const src = `data:${loaded.mediaType};base64,${loaded.data}`
  return (
    <Button
      type="button"
      variant="outline"
      size="inlineInherit"
      onClick={() => onOpen(src)}
      className="block overflow-hidden"
    >
      <img
        src={src}
        alt={t('projectAssistant.attachedImage', 'Attached image')}
        className="max-h-56 max-w-64 object-cover"
      />
    </Button>
  )
}

export function AssistantMessageImages({
  store,
  images
}: {
  store: ProjectAssistantStore
  images: readonly MessageImage[]
}) {
  const t = useTranslate()
  const [previewSrc, setPreviewSrc] = useState<string | null>(null)

  return (
    <>
      <div className="flex max-w-[85%] flex-wrap justify-end gap-2">
        {images.map((image) => (
          <MessageImageTile key={image.id} store={store} image={image} onOpen={setPreviewSrc} />
        ))}
      </div>
      <PanZoomImageDialog
        open={previewSrc !== null}
        onOpenChange={(open) => !open && setPreviewSrc(null)}
        src={previewSrc}
        title={t('projectAssistant.attachedImage', 'Attached image')}
        gallery
      />
    </>
  )
}

export function useAssistantDraftImages(readOnly: boolean) {
  const t = useTranslate()
  const [images, setImages] = useState<PreparedAssistantImage[]>([])
  const [error, setError] = useState<string | null>(null)
  const [attaching, setAttaching] = useState(false)

  const addFiles = async (files: readonly File[]) => {
    if (!files.length || attaching || readOnly) {
      return
    }
    const limitMessage = t(
      'projectAssistant.imageLimitReached',
      'Up to {{max}} images per message.',
      { max: MAX_MESSAGE_IMAGES }
    )
    const remaining = MAX_MESSAGE_IMAGES - images.length
    if (remaining <= 0) {
      setError(limitMessage)
      return
    }
    setAttaching(true)
    setError(null)
    try {
      const prepared = await Promise.all(files.slice(0, remaining).map(prepareAssistantImage))
      setImages((current) => [...current, ...prepared].slice(0, MAX_MESSAGE_IMAGES))
      if (files.length > remaining) {
        setError(limitMessage)
      }
    } catch {
      setError(
        t(
          'projectAssistant.imageAttachFailed',
          'Could not attach image. Choose a smaller PNG, JPEG, GIF or WebP image.'
        )
      )
    }
    setAttaching(false)
  }

  return {
    images,
    error,
    attaching,
    addFiles,
    remove: (id: string) => {
      setImages((current) => current.filter((item) => item.id !== id))
      setError(null)
    },
    clear: () => {
      setImages([])
      setError(null)
    }
  }
}

export function AssistantDraftImages({
  images,
  disabled,
  onRemove
}: {
  images: readonly PreparedAssistantImage[]
  disabled: boolean
  onRemove: (id: string) => void
}) {
  const t = useTranslate()
  if (images.length === 0) {
    return null
  }
  return (
    <div className="flex flex-wrap gap-2">
      {images.map((image) => (
        <div
          key={image.id}
          className="relative overflow-hidden rounded-xl border border-border bg-muted"
        >
          <img src={image.previewUrl} alt={image.name} className="h-16 w-16 object-cover" />
          <Button
            type="button"
            variant="secondary"
            size="icon-xs-round"
            aria-label={t('projectAssistant.removeImage', 'Remove image')}
            disabled={disabled}
            onClick={() => onRemove(image.id)}
            className="absolute top-1 right-1"
          >
            <X />
          </Button>
        </div>
      ))}
    </div>
  )
}
