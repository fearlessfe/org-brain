import { useEffect, useId, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, LockKeyhole, Mail, Plug } from 'lucide-react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import type { Scope } from '../../../../shared/office-connector-form'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { openSystemHttpLinkReportingOutcome } from '@/lib/browser/navigation/http-link-routing'
import {
  createPersonalConnectorsHook,
  type PersonalConnectorProps
} from '../../../../shared/use-personal-connectors'

const usePersonalConnectors = createPersonalConnectorsHook({ useEffect, useRef, useState })

async function openAuthorization(url: string): Promise<void> {
  if (!(await openSystemHttpLinkReportingOutcome(url))) {
    throw new Error('Could not open connector authorization')
  }
}

export function PersonalConnectors(props: Omit<PersonalConnectorProps, 'openAuthorization'>) {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [scope, setScope] = useState<Scope>('personal')
  const insecure = isWebClientLocation() && !window.isSecureContext
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm">
          <LockKeyhole className="size-3.5" />
          {t('projectAssistant.connectorTitle', 'Connectors')}
        </Button>
      </DialogTrigger>
      <DialogContent surface="security" scrollable>
        {insecure ? (
          <DialogHeader>
            <DialogTitle>{t('projectAssistant.connectorTitle', 'Connectors')}</DialogTitle>
            <DialogDescription>
              {t(
                'projectAssistant.connectorSecure',
                'Open this page over HTTPS to use connectors.'
              )}
            </DialogDescription>
          </DialogHeader>
        ) : (
          open && (
            <PersonalConnectorPanel
              key={scope}
              scope={scope}
              onScope={setScope}
              {...props}
              openAuthorization={openAuthorization}
            />
          )
        )}
      </DialogContent>
    </Dialog>
  )
}

function PersonalConnectorPanel(
  props: PersonalConnectorProps & { scope: Scope; onScope: (scope: Scope) => void }
) {
  const c = usePersonalConnectors(props, props.scope, useTranslate())
  const id = useId()
  return (
    <>
      <DialogHeader>
        <div className="mr-5 flex items-center gap-2">
          {c.selected ? (
            <Button
              size="icon-sm"
              variant="ghost"
              disabled={c.busy}
              aria-label={c.back}
              onClick={() => c.select()}
            >
              <ChevronLeft />
            </Button>
          ) : (
            <LockKeyhole className="size-4" />
          )}
          <DialogTitle>{c.title}</DialogTitle>
        </div>
        <DialogDescription>{c.privacy}</DialogDescription>
      </DialogHeader>
      {!c.selected && (
        <Tabs
          value={props.scope}
          onValueChange={(value) => props.onScope(value === 'workspace' ? 'workspace' : 'personal')}
        >
          <TabsList>
            {c.tabs.map((tab) => (
              <TabsTrigger key={tab.value} value={tab.value}>
                {tab.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      )}
      {c.catalog &&
        (!c.selected ? (
          <div className="grid gap-1">
            {c.providers.map(({ id: provider, detail, disabled, mail }) => {
              const Icon = mail ? Mail : Plug
              return (
                <Button
                  key={provider}
                  variant="ghost"
                  disabled={disabled || c.busy}
                  className="h-auto justify-start text-left whitespace-normal"
                  onClick={() => c.select(provider)}
                >
                  <Icon className="size-4 text-muted-foreground" />
                  <span className="min-w-0 flex-1">
                    {c.names[provider]}
                    {detail && (
                      <span className="block break-words text-xs font-normal text-muted-foreground">
                        {detail}
                      </span>
                    )}
                  </span>
                  {!disabled && <ChevronRight className="size-4 text-muted-foreground" />}
                </Button>
              )
            })}
          </div>
        ) : !c.account ? (
          <form
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault()
              c.connect()
            }}
          >
            <p className="text-sm text-muted-foreground">{c.setup}</p>
            {c.fields.map((field) => (
              <div key={field.key} className="grid gap-2">
                <Label htmlFor={id + field.key}>{field.label}</Label>
                <Input
                  id={id + field.key}
                  type={field.type}
                  autoComplete="off"
                  spellCheck={false}
                  inputMode={field.pin ? 'numeric' : undefined}
                  maxLength={field.maxLength}
                  value={c.details[field.key]}
                  disabled={c.busy}
                  onChange={(event) => c.update(field.key, event.target.value)}
                />
              </div>
            ))}
            <Button type="submit" disabled={!c.valid || c.busy}>
              {c.connectLabel}
            </Button>
          </form>
        ) : (
          <>
            <div className="flex items-center justify-between gap-2">
              <span className="truncate text-sm">{c.account.detail}</span>
              {!c.confirm && c.account.manage && (
                <Button variant="ghost" size="sm" disabled={c.busy} onClick={c.disconnect}>
                  {c.remove}
                </Button>
              )}
            </div>
            {c.confirm ? (
              <>
                <p className="text-sm">{c.removeHint}</p>
                <div className="flex justify-end gap-2">
                  <Button variant="outline" disabled={c.busy} onClick={() => c.setConfirm(false)}>
                    {c.cancel}
                  </Button>
                  <Button variant="destructive" disabled={c.busy} onClick={c.disconnect}>
                    {c.remove}
                  </Button>
                </div>
              </>
            ) : c.account.unavailable ? (
              <p className="text-sm text-muted-foreground">{c.disabled}</p>
            ) : (
              <form
                className="grid gap-3"
                onSubmit={(event) => {
                  event.preventDefault()
                  c.read()
                }}
              >
                {c.google && (
                  <div className="flex flex-wrap gap-2">
                    {c.account.sources.map((source) => (
                      <Button
                        type="button"
                        key={source}
                        size="sm"
                        variant={c.source === source ? 'secondary' : 'ghost'}
                        aria-pressed={c.source === source}
                        disabled={c.busy}
                        onClick={() => c.chooseSource(source)}
                      >
                        {c.names[source]}
                      </Button>
                    ))}
                  </div>
                )}
                <Label htmlFor={`${id}filter`}>{c.filterLabel}</Label>
                <Input
                  id={`${id}filter`}
                  autoComplete="off"
                  disabled={c.busy}
                  maxLength={160}
                  value={c.filter}
                  onChange={(e) => c.setFilter(e.target.value)}
                />
                {c.questions && (
                  <>
                    <Label htmlFor={`${id}question`}>{c.questionLabel}</Label>
                    <Input
                      id={`${id}question`}
                      autoComplete="off"
                      disabled={c.busy}
                      maxLength={1000}
                      value={c.question}
                      onChange={(e) => c.setQuestion(e.target.value)}
                    />
                  </>
                )}
                <p className="text-xs text-muted-foreground">{c.notice}</p>
                <Button type="submit" disabled={c.busy}>
                  {c.readLabel}
                </Button>
              </form>
            )}
          </>
        ))}
      {c.busy && (
        <p role="status" className="text-sm text-muted-foreground">
          {c.working}
        </p>
      )}
      {c.error && (
        <p role="alert" className="text-sm text-destructive">
          {c.error}
        </p>
      )}
      {!c.confirm && c.results && (
        <div aria-live="polite" className="grid gap-3 text-sm break-words">
          {c.results.answer && <p className="whitespace-pre-wrap">{c.results.answer}</p>}
          {c.results.answerFailed && <p>{c.answerFailed}</p>}
          {!c.results.items.length && <p>{c.empty}</p>}
          {c.results.items.map((item, index) => (
            <div className="min-w-0 space-y-1 border-t pt-3" key={item.id}>
              <p className="font-medium">
                {index + 1}. {item.title}
              </p>
              {item.detail && <p className="text-xs text-muted-foreground">{item.detail}</p>}
              {item.excerpt && <p>{item.excerpt}</p>}
            </div>
          ))}
        </div>
      )}
    </>
  )
}
