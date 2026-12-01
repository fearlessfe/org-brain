import { useTranslate } from '@/i18n/use-translate'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { artifactName } from '@/components/artifacts/artifact-display-labels'
import { useArtifactPagination } from '@/components/artifacts/useArtifactPagination'
import { useAppStore } from '@/store'
import { WorkChoice } from './PlanWorkFields'

export function PublishedDeliverablePicker(props: {
  value: string
  change: (text: string) => void
  disabled: boolean
}) {
  const t = useTranslate()
  const available = useAppStore((state) => state.orcaProfileAuthStatus?.state === 'connected')
  const [open, setOpen] = useState(false)
  const title = t('projectAssistant.publishedDeliverables', 'Choose a published artifact')
  if (!available) {
    return null
  }
  return (
    <div className="space-y-2">
      <Button
        type="button"
        size="xs"
        variant="outline"
        aria-expanded={open}
        disabled={props.disabled}
        onClick={() => setOpen(!open)}
      >
        {title}
      </Button>
      {open && <PublishedArtifacts {...props} onPick={() => setOpen(false)} />}
    </div>
  )
}

function PublishedArtifacts({
  value,
  change,
  disabled,
  onPick
}: {
  value: string
  change: (text: string) => void
  disabled: boolean
  onPick: () => void
}) {
  const t = useTranslate()
  const auth = useAppStore((state) => state.orcaProfileAuthStatus)
  const refreshAuth = useAppStore((state) => state.refreshCurrentOrcaProfileAuth)
  const page = useArtifactPagination(auth, refreshAuth)
  const [tooLong, setTooLong] = useState(false)
  if (!page.accountIdentity) {
    return (
      <p className="text-xs text-muted-foreground">
        {t(
          'projectAssistant.artifactAccountHelp',
          'Sign in to an Orca profile to choose a published artifact, or paste a delivery link above.'
        )}
      </p>
    )
  }
  if (page.loading) {
    return <LoadingSpinner className="size-4" />
  }
  return (
    <div className="space-y-2">
      {page.error && (
        <p role="alert" className="text-sm text-destructive">
          {page.error}
        </p>
      )}
      {page.error && (
        <Button variant="outline" size="xs" onClick={() => void page.loadArtifacts()}>
          {t('projectAssistant.reload', 'Reload')}
        </Button>
      )}
      {page.artifacts.length > 0 ? (
        <>
          <WorkChoice
            title={t('projectAssistant.publishedArtifact', 'Published artifact')}
            value=""
            disabled={disabled}
            options={page.artifacts.map((item) => ({
              value: item.artifact.slug,
              label: artifactName(item)
            }))}
            change={(slug) => {
              const item = page.artifacts.find((entry) => entry.artifact.slug === slug)
              if (!item) {
                return
              }
              const updated = t(
                'projectAssistant.artifactRecordedVersion',
                'Artifact updated {{when}}',
                { when: item.artifact.updatedAt }
              )
              const reference = [value, artifactName(item), updated, item.shareUrl]
                .filter(Boolean)
                .join('\n')
              if (reference.length > 4000) {
                setTooLong(true)
                return
              }
              change(reference)
              onPick()
            }}
          />
          <p className="text-xs text-muted-foreground">
            {t(
              'projectAssistant.artifactVersionHelp',
              'The submission records the link and update time. For fixed contents, use a version-specific link.'
            )}
          </p>
        </>
      ) : (
        !page.error && (
          <p className="text-xs text-muted-foreground">
            {t(
              'projectAssistant.noPublishedDeliverables',
              'No published artifacts in this Orca profile.'
            )}
          </p>
        )
      )}
      {page.nextCursor && (
        <Button
          size="xs"
          variant="outline"
          disabled={page.loadingMore}
          onClick={() => void page.loadMoreArtifacts()}
        >
          {t('projectAssistant.morePublishedArtifacts', 'Load more artifacts')}
        </Button>
      )}
      {tooLong && (
        <p role="alert">
          {t(
            'projectAssistant.deliveryTooLong',
            'Shorten the deliverable description to add this artifact.'
          )}
        </p>
      )}
    </div>
  )
}
