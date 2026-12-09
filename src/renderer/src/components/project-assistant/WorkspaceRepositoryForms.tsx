import { useId, useState } from 'react'
import {
  WorkspaceRepositoryItemInputsSchema,
  type WorkspaceRepositoryItem,
  type WorkspaceRepositoryItemInput,
  type WorkspaceRepositoryRoleHint
} from '@orca-cloud/project-assistant-contract'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import { normalizeRepositoryUrl } from './ExecutionCheckoutFields'
import {
  repositoryRoleLabel,
  suggestedRepositoryNamePlaceholder,
  toRepositoryItemInput,
  WORKSPACE_REPOSITORY_ROLES
} from './WorkspaceRepositoryControls'

const NO_ROLE_VALUE = '__none__'

function isRepositoryRoleHint(value: string): value is WorkspaceRepositoryRoleHint {
  return WORKSPACE_REPOSITORY_ROLES.some((role) => role === value)
}

type RepositoryDraft = {
  repositoryUrl: string
  name: string
  roleHint: WorkspaceRepositoryRoleHint | ''
  defaultBranch: string
  description: string
}

type SaveItemsFn = (nextItems: WorkspaceRepositoryItemInput[]) => Promise<boolean>

const EMPTY_DRAFT: RepositoryDraft = {
  repositoryUrl: '',
  name: '',
  roleHint: '',
  defaultBranch: '',
  description: ''
}

function draftToItemInput(
  draft: RepositoryDraft,
  repositoryId?: string
): WorkspaceRepositoryItemInput {
  const name = draft.name.trim()
  const defaultBranch = draft.defaultBranch.trim()
  return {
    ...(repositoryId ? { repositoryId } : {}),
    repositoryUrl: normalizeRepositoryUrl(draft.repositoryUrl),
    ...(name ? { name } : {}),
    description: draft.description.trim(),
    ...(defaultBranch ? { defaultBranch } : {}),
    ...(draft.roleHint ? { roleHint: draft.roleHint } : {})
  }
}

async function submitRepositoryItems(
  onSave: SaveItemsFn,
  nextItems: WorkspaceRepositoryItemInput[],
  onSaved: () => void,
  onSettled: () => void
): Promise<void> {
  try {
    if (await onSave(nextItems)) {
      onSaved()
    }
  } finally {
    onSettled()
  }
}

function RepositoryItemForm({
  initialDraft,
  items,
  editingId,
  busy,
  heading,
  submitLabel,
  onSave,
  onCancel
}: {
  initialDraft: RepositoryDraft
  items: readonly WorkspaceRepositoryItem[]
  editingId?: string
  busy: boolean
  heading?: string
  submitLabel: string
  onSave: SaveItemsFn
  onCancel?: () => void
}) {
  const t = useTranslate()
  const id = useId()
  const [draft, setDraft] = useState<RepositoryDraft>(initialDraft)
  const [submitting, setSubmitting] = useState(false)
  const nextItems = editingId
    ? items.map((entry) =>
        entry.repositoryId === editingId
          ? draftToItemInput(draft, editingId)
          : toRepositoryItemInput(entry)
      )
    : [...items.map(toRepositoryItemInput), draftToItemInput(draft)]
  const valid =
    draft.repositoryUrl.trim().length > 0 &&
    WorkspaceRepositoryItemInputsSchema.safeParse(nextItems).success
  const disabled = busy || submitting
  const namePlaceholder = suggestedRepositoryNamePlaceholder(
    draft.repositoryUrl,
    t('projectAssistant.repositoryNamePlaceholder', 'Derived from URL')
  )

  return (
    <form
      className="space-y-3 rounded-md border border-border p-3"
      onSubmit={(event) => {
        event.preventDefault()
        if (!valid || disabled) {
          return
        }
        setSubmitting(true)
        void submitRepositoryItems(
          onSave,
          nextItems,
          () => (onCancel ? onCancel() : setDraft(EMPTY_DRAFT)),
          () => setSubmitting(false)
        )
      }}
    >
      {heading && <h3 className="text-sm font-medium">{heading}</h3>}
      <div className="space-y-1">
        <Label htmlFor={`${id}-url`}>
          {t('projectAssistant.checkoutRepository', 'Repository URL')}
        </Label>
        <Input
          id={`${id}-url`}
          value={draft.repositoryUrl}
          maxLength={2048}
          disabled={disabled}
          placeholder={t(
            'projectAssistant.repositoryUrlPlaceholder',
            'https://github.com/org/repo.git'
          )}
          aria-invalid={Boolean(draft.repositoryUrl && !valid)}
          onChange={(event) => setDraft({ ...draft, repositoryUrl: event.target.value })}
        />
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="space-y-1">
          <Label htmlFor={`${id}-name`}>
            {t('projectAssistant.repositoryName', 'Display name')}
          </Label>
          <Input
            id={`${id}-name`}
            value={draft.name}
            maxLength={120}
            disabled={disabled}
            placeholder={namePlaceholder}
            onChange={(event) => setDraft({ ...draft, name: event.target.value })}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor={`${id}-role`}>{t('projectAssistant.repositoryRole', 'Role')}</Label>
          <Select
            disabled={disabled}
            value={draft.roleHint || NO_ROLE_VALUE}
            onValueChange={(value) =>
              setDraft({
                ...draft,
                roleHint: isRepositoryRoleHint(value) ? value : ''
              })
            }
          >
            <SelectTrigger id={`${id}-role`}>
              <SelectValue placeholder={t('projectAssistant.repositoryRoleNone', 'Unspecified')} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_ROLE_VALUE}>
                {t('projectAssistant.repositoryRoleNone', 'Unspecified')}
              </SelectItem>
              {WORKSPACE_REPOSITORY_ROLES.map((role) => (
                <SelectItem key={role} value={role}>
                  {repositoryRoleLabel(t, role)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label htmlFor={`${id}-branch`}>
            {t('projectAssistant.repositoryDefaultBranch', 'Default branch')}
          </Label>
          <Input
            id={`${id}-branch`}
            value={draft.defaultBranch}
            maxLength={200}
            disabled={disabled}
            placeholder={t('projectAssistant.repositoryDefaultBranchPlaceholder', 'main')}
            onChange={(event) => setDraft({ ...draft, defaultBranch: event.target.value })}
          />
        </div>
      </div>
      <div className="space-y-1">
        <Label htmlFor={`${id}-description`}>
          {t('projectAssistant.repositoryDescription', 'Description')}
        </Label>
        <Textarea
          id={`${id}-description`}
          rows={2}
          value={draft.description}
          maxLength={1000}
          disabled={disabled}
          placeholder={t(
            'projectAssistant.repositoryDescriptionPlaceholder',
            'What lives in this repository and when the assistant should target it.'
          )}
          onChange={(event) => setDraft({ ...draft, description: event.target.value })}
        />
      </div>
      {draft.repositoryUrl && !valid && (
        <p role="alert" className="text-xs text-destructive">
          {t(
            'projectAssistant.repositoryUrlInvalid',
            'Enter a unique HTTPS or Git SSH repository URL without credentials (up to 100 repositories).'
          )}
        </p>
      )}
      <div className="flex items-center justify-end gap-2">
        {onCancel && (
          <Button type="button" variant="ghost" size="sm" disabled={submitting} onClick={onCancel}>
            {t('projectAssistant.cancel', 'Cancel')}
          </Button>
        )}
        <Button type="submit" size="sm" disabled={!valid || disabled}>
          {submitLabel}
        </Button>
      </div>
    </form>
  )
}

export function AddRepositoryForm({
  items,
  busy,
  onSave
}: {
  items: readonly WorkspaceRepositoryItem[]
  busy: boolean
  onSave: SaveItemsFn
}) {
  const t = useTranslate()
  const label = t('projectAssistant.addRepository', 'Add repository')
  return (
    <RepositoryItemForm
      initialDraft={EMPTY_DRAFT}
      items={items}
      busy={busy}
      heading={label}
      submitLabel={label}
      onSave={onSave}
    />
  )
}

export function EditRepositoryForm(props: {
  item: WorkspaceRepositoryItem
  items: readonly WorkspaceRepositoryItem[]
  busy: boolean
  onSave: SaveItemsFn
  onCancel: () => void
}) {
  const t = useTranslate()
  const { item } = props
  const initialDraft: RepositoryDraft = {
    repositoryUrl: item.repositoryUrl,
    name: item.name,
    roleHint: item.roleHint ?? '',
    defaultBranch: item.defaultBranch ?? '',
    description: item.description
  }
  return (
    <RepositoryItemForm
      initialDraft={initialDraft}
      items={props.items}
      editingId={item.repositoryId}
      busy={props.busy}
      submitLabel={t('projectAssistant.save', 'Save')}
      onSave={props.onSave}
      onCancel={props.onCancel}
    />
  )
}
