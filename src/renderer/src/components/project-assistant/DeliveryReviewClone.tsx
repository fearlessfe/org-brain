// @protected-copy scope=file
import type { ReviewGitDelivery } from '@orca-cloud/project-assistant-contract'
import { ChevronRight } from 'lucide-react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { WorkChoice } from './PlanWorkFields'
import { repositoryCloneKey } from './repository-clone-identity'

export function DeliveryReviewClone({
  delivery,
  selectedClone,
  change,
  disabled
}: {
  delivery: ReviewGitDelivery
  selectedClone: string
  change: (value: string) => void
  disabled: boolean
}) {
  const t = useTranslate()
  const repos = useAppStore((state) => state.repos)
  const clones = repos.filter((repo) => repo.kind !== 'folder')
  const ref = delivery.snapshotSha && `refs/orca/deliveries/${delivery.snapshotSha}`
  const bundle = `orca-delivery-${delivery.snapshotSha?.slice(0, 12)}.bundle`
  const exportCommand = `git bundle create ${bundle} ${ref} --not ${delivery.baseSha}`
  const importCommand = `git fetch ./${bundle} ${ref}:${ref}`
  return (
    <Collapsible>
      <CollapsibleTrigger variant="row">
        <span className="inline-flex items-center gap-1">
          <ChevronRight className="size-4 group-data-[state=open]:rotate-90" />
          {t('projectAssistant.reviewAnotherClone', 'Review in another clone')}
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="space-y-2 text-xs">
          {clones.length > 0 && (
            <WorkChoice
              title={t('projectAssistant.deliveryReviewClone', 'Review repository')}
              value={selectedClone || 'auto'}
              options={[
                { value: 'auto', label: t('projectAssistant.autoDeliveryClone', 'Automatic') },
                ...clones.map((repo) => ({
                  value: repositoryCloneKey(repo),
                  label: [repo.displayName, repo.path, repo.executionHostId ?? repo.connectionId]
                    .filter(Boolean)
                    .join(' · ')
                }))
              ]}
              change={(value) => change(value === 'auto' ? '' : value)}
              disabled={disabled}
            />
          )}
          <p>
            {t(
              'projectAssistant.deliveryCloneInstructions',
              'Open your clone in Orca, select it here, then open the diff. For a published delivery, Orca can fetch its commits from the configured remote.'
            )}
          </p>
          {delivery.repositoryUrl && (
            <p className="break-all font-mono">{delivery.repositoryUrl}</p>
          )}
          {ref && (
            <>
              <p>
                {t(
                  'projectAssistant.deliveryBundleExport',
                  'For an unpublished snapshot, run this in the delivery worktree. Share the resulting bundle with the reviewer.'
                )}
              </p>
              <code className="block select-all break-all">{exportCommand}</code>
              <p>
                {t(
                  'projectAssistant.deliveryBundleImport',
                  'In a clone containing the base commit, place the bundle in the repository folder and import it before opening the diff.'
                )}
              </p>
              <code className="block select-all break-all">{importCommand}</code>
            </>
          )}
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}
