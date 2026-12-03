// @protected-copy scope=file
import { useEffect, useId, useState } from 'react'
import {
  ExecutionCheckoutSchema,
  type ExecutionCheckout
} from '@orca-cloud/project-assistant-contract'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

type Fields = {
  value: ExecutionCheckout
  change: (value: ExecutionCheckout) => void
  disabled?: boolean
  candidates?: ExecutionCheckout[]
}
const noCandidates: ExecutionCheckout[] = []
export function normalizeRepositoryUrl(raw: string): string {
  return raw.trim().replace(/^git@([\w.-]+):(.+)$/, 'ssh://git@$1/$2')
}
export function ExecutionCheckoutFields({
  value,
  change,
  disabled,
  candidates = noCandidates
}: Fields) {
  const t = useTranslate()
  const id = useId()
  const valid = ExecutionCheckoutSchema.safeParse(value)
  const urls = [...new Set(candidates.map((item) => item.repositoryUrl).filter(Boolean))]
  const branches = candidates.filter(
    (item) => item.repositoryUrl === value.repositoryUrl && item.branch
  )
  return (
    <fieldset disabled={disabled} className="space-y-3">
      <div className="space-y-1">
        <Label htmlFor={id}>{t('projectAssistant.checkoutRepository', 'Repository URL')}</Label>
        <Input
          id={id}
          list={`${id}-urls`}
          maxLength={2048}
          aria-invalid={!valid.success && Boolean(value.repositoryUrl)}
          placeholder={t('projectAssistant.pairedRepository', 'Paired working folder')}
          value={value.repositoryUrl ?? ''}
          onChange={(e) => {
            const url = normalizeRepositoryUrl(e.target.value)
            const next: ExecutionCheckout = { ...value }
            if (url) {
              next.repositoryUrl = url
            } else {
              delete next.repositoryUrl
            }
            change(next)
          }}
        />
        <datalist id={`${id}-urls`}>
          {urls.map((url) => (
            <option key={url} value={url} />
          ))}
        </datalist>
      </div>
      <div className="space-y-1">
        <Label htmlFor={`${id}-branch`}>
          {t('projectAssistant.checkoutBranch', 'Base branch')}
        </Label>
        <Input
          id={`${id}-branch`}
          list={`${id}-branches`}
          maxLength={255}
          aria-invalid={!valid.success && Boolean(value.branch)}
          placeholder={t('projectAssistant.checkoutDefaultBranch', 'Repository default (HEAD)')}
          value={value.branch ?? ''}
          onChange={(e) => {
            const branch = e.target.value.trim()
            const next: ExecutionCheckout = { ...value }
            if (branch) {
              next.branch = branch
            } else {
              delete next.branch
            }
            change(next)
          }}
        />
        <datalist id={`${id}-branches`}>
          {branches.map((item) => (
            <option key={item.branch} value={item.branch} />
          ))}
        </datalist>
      </div>
      {!valid.success && (
        <p role="alert" className="text-sm text-destructive">
          {t(
            'projectAssistant.checkoutInvalid',
            'Enter a credential-free HTTPS or Git SSH URL and a valid Git branch name.'
          )}
        </p>
      )}
    </fieldset>
  )
}
export function CheckoutDefaultsEditor({
  saved,
  effective,
  title,
  busy,
  save,
  candidates
}: {
  saved: ExecutionCheckout | null
  effective: ExecutionCheckout
  title: string
  busy: boolean
  save: (value: ExecutionCheckout | null) => Promise<boolean>
  candidates?: ExecutionCheckout[]
}) {
  const t = useTranslate()
  const [value, setValue] = useState(effective)
  const [dirty, setDirty] = useState(false)
  useEffect(() => {
    if (!dirty) {
      setValue(effective)
    }
  }, [dirty, effective])
  return (
    <details
      className="space-y-2"
      onToggle={(e) => {
        if (e.currentTarget.open && !dirty) {
          setValue(effective)
        }
      }}
    >
      <summary>{title}</summary>
      <ExecutionCheckoutFields
        value={value}
        change={(next) => {
          setDirty(true)
          setValue(next)
        }}
        disabled={busy}
        candidates={candidates}
      />
      <div className="flex gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={busy || !ExecutionCheckoutSchema.safeParse(value).success}
          onClick={async () => {
            if (await save(value)) {
              setDirty(false)
            }
          }}
        >
          {t('projectAssistant.save', 'Save')}
        </Button>
        {saved && (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={async () => {
              if (await save(null)) {
                setDirty(false)
              }
            }}
          >
            {t('projectAssistant.clearCheckout', 'Clear override')}
          </Button>
        )}
      </div>
    </details>
  )
}
