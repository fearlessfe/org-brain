import { useRef, useState } from 'react'
import {
  DELIVERABLE_MEDIA_TYPE_BY_EXTENSION,
  type DeliverableSubmission,
  type OperationOutput,
  type PlanId,
  type ProjectDeliverable
} from '@orca-cloud/project-assistant-contract'
import { Eye, Upload } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLinkFromAnchor } from '@/lib/browser/navigation/app-http-link-open'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { AssistantMarkdown } from './AssistantMarkdown'
import { AssistantError, AssistantResource } from './AssistantFeedback'

const accept = Object.keys(DELIVERABLE_MEDIA_TYPE_BY_EXTENSION)
  .map((extension) => `.${extension}`)
  .join(',')

type Preview = OperationOutput<'getProjectDeliverablePreview'>

function PreviewButton({
  store,
  revisionId
}: {
  store: ProjectAssistantStore
  revisionId: string
}) {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const load = async () => {
    setLoading(true)
    setError(null)
    const result = await store.getDeliverablePreview(revisionId)
    if (result.kind === 'ok') {
      setPreview(result.value)
    } else {
      setError(result.error.message)
    }
    setLoading(false)
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next && !preview) {
          void load()
        }
      }}
    >
      <Button
        size="xs"
        variant="ghost"
        onClick={() => {
          setOpen(true)
          if (!preview) {
            void load()
          }
        }}
      >
        <Eye className="size-3.5" />
        {t('projectAssistant.previewDeliverable', 'Preview')}
      </Button>
      <DialogContent size="review" scrollable>
        <DialogHeader>
          <DialogTitle>
            {preview?.fileName ?? t('projectAssistant.previewDeliverable', 'Preview')}
          </DialogTitle>
          {preview && <DialogDescription>{preview.mediaType}</DialogDescription>}
        </DialogHeader>
        {loading && <LoadingSpinner className="size-5" />}
        {error && (
          <div className="space-y-2">
            <p className="text-sm text-destructive">{error}</p>
            <Button size="sm" variant="outline" onClick={() => void load()}>
              {t('projectAssistant.retry', 'Retry')}
            </Button>
          </div>
        )}
        {preview?.preview.kind === 'text' &&
          (preview.mediaType === 'text/markdown' ? (
            <AssistantMarkdown text={preview.preview.text} />
          ) : (
            <pre className="whitespace-pre-wrap break-words text-sm">{preview.preview.text}</pre>
          ))}
        {preview?.preview.kind === 'media' && preview.mediaType.startsWith('video/') && (
          <video
            className="max-h-[70vh] w-full"
            controls
            preload="metadata"
            src={preview.preview.url}
          />
        )}
        {preview?.preview.kind === 'media' && preview.mediaType.startsWith('image/') && (
          <img
            className="max-h-[70vh] w-full object-contain"
            alt={preview.fileName}
            src={preview.preview.url}
          />
        )}
        {preview?.preview.kind === 'media' && preview.mediaType === 'application/pdf' && (
          <iframe
            className="h-[70vh] w-full border-0"
            title={preview.fileName}
            src={preview.preview.url}
          />
        )}
        {preview && preview.preview.kind !== 'text' && (
          <a
            className="text-sm underline underline-offset-2"
            href={preview.preview.url}
            target="_blank"
            rel="noopener noreferrer"
            onClick={openAppHttpLinkFromAnchor}
          >
            {t('projectAssistant.openDeliverable', 'Open original file')}
          </a>
        )}
      </DialogContent>
    </Dialog>
  )
}

function revisionLabel(revision: { revision: number; fileName: string }) {
  return `v${revision.revision} · ${revision.fileName}`
}

export function PlanDeliverables({
  planId,
  state,
  store,
  readOnly,
  selected,
  change
}: {
  planId: PlanId
  state: AssistantState
  store: ProjectAssistantStore
  readOnly: boolean
  selected: DeliverableSubmission[]
  change: (items: DeliverableSubmission[]) => void
}) {
  const t = useTranslate()
  const input = useRef<HTMLInputElement>(null)
  const target = useRef<string | undefined>(undefined)
  const disabled = readOnly || state.pending !== null
  const choose = (deliverable: ProjectDeliverable, revisionId: string, checked: boolean) => {
    const without = selected.filter((item) => item.deliverableId !== deliverable.id)
    change(
      checked
        ? [
            ...without,
            {
              deliverableId: deliverable.id,
              revisionId,
              role: selected.length ? 'supporting' : 'primary'
            }
          ]
        : without
    )
  }
  const uploaded = (deliverable: ProjectDeliverable) => {
    if (deliverable.currentRevisionId) {
      choose(deliverable, deliverable.currentRevisionId, true)
    }
  }
  return (
    <section className="space-y-2" aria-label={t('projectAssistant.deliverables', 'Deliverables')}>
      <div className="flex items-center justify-between gap-2">
        <h4 className="font-medium">{t('projectAssistant.deliverables', 'Deliverables')}</h4>
        <Button
          size="xs"
          variant="outline"
          disabled={disabled}
          onClick={() => {
            target.current = undefined
            input.current?.click()
          }}
        >
          <Upload className="size-3.5" />
          {t('projectAssistant.uploadDeliverable', 'Upload file')}
        </Button>
      </div>
      <input
        ref={input}
        className="hidden"
        type="file"
        accept={accept}
        disabled={disabled}
        onChange={async (event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (!file) {
            return
          }
          const result = await store.uploadDeliverable({
            planId,
            file,
            deliverableId: target.current
          })
          if (result) {
            uploaded(result)
          }
          target.current = undefined
        }}
      />
      <AssistantResource
        resource={state.deliverables}
        retry={() => void store.loadDeliverables(planId)}
      >
        {(page) =>
          page.planId === planId && (
            <div className="space-y-2">
              {page.items.length === 0 && (
                <p className="text-xs text-muted-foreground">
                  {t('projectAssistant.noDeliverables', 'No uploaded deliverables yet.')}
                </p>
              )}
              {page.items.map((deliverable) => {
                const ready = deliverable.revisions.filter(
                  (revision) => revision.status === 'ready'
                )
                const selectedItem = selected.find((item) => item.deliverableId === deliverable.id)
                const current =
                  ready.find((revision) => revision.id === selectedItem?.revisionId) ?? ready[0]
                return (
                  <div
                    key={deliverable.id}
                    className="space-y-2 rounded-md border border-border p-2.5"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <Checkbox
                        aria-label={deliverable.title}
                        disabled={disabled || !current}
                        checked={Boolean(selectedItem)}
                        onCheckedChange={(checked) =>
                          current && choose(deliverable, current.id, checked === true)
                        }
                      />
                      <span className="min-w-0 flex-1 truncate font-medium">
                        {deliverable.title}
                      </span>
                      {current && <PreviewButton store={store} revisionId={current.id} />}
                    </div>
                    <div className="flex flex-wrap items-end gap-2 pl-6">
                      <Select
                        disabled={disabled || !current}
                        value={current?.id ?? ''}
                        onValueChange={(revisionId) => choose(deliverable, revisionId, true)}
                      >
                        <SelectTrigger size="sm" className="w-auto min-w-40">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {ready.map((revision) => (
                            <SelectItem key={revision.id} value={revision.id}>
                              {revisionLabel(revision)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={disabled}
                        onClick={() => {
                          target.current = deliverable.id
                          input.current?.click()
                        }}
                      >
                        {t('projectAssistant.newDeliverableRevision', 'New version')}
                      </Button>
                    </div>
                  </div>
                )
              })}
            </div>
          )
        }
      </AssistantResource>
      {state.actionError && state.pending === null && <AssistantError error={state.actionError} />}
    </section>
  )
}

export function SubmittedDeliverables({
  items,
  state,
  store
}: {
  items: DeliverableSubmission[]
  state: AssistantState
  store: ProjectAssistantStore
}) {
  if (!items.length || state.deliverables.kind !== 'ready') {
    return null
  }
  const page = state.deliverables.value
  return (
    <div className="space-y-1">
      {items.map((item) => {
        const deliverable = page.items.find((entry) => entry.id === item.deliverableId)
        const revision = deliverable?.revisions.find((entry) => entry.id === item.revisionId)
        if (!deliverable || !revision) {
          return null
        }
        return (
          <div key={item.revisionId} className="flex items-center gap-2">
            <span className="min-w-0 flex-1 break-words">
              {deliverable.title} · {revisionLabel(revision)}
            </span>
            <PreviewButton store={store} revisionId={revision.id} />
          </div>
        )
      })}
    </div>
  )
}
