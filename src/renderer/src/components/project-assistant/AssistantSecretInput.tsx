import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ClipboardEvent,
  type FormEvent
} from 'react'
import { CLOUD_SECRET_MAX_BYTES } from '@orca-cloud/project-assistant-contract'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { translate } from '@/i18n/i18n'

export type SecretInputControl = { clear(): void }
export const AssistantSecretInput = forwardRef<
  SecretInputControl,
  {
    id: string
    disabled: boolean
    onSubmit: (value: string) => void
  }
>(function AssistantSecretInput({ id, disabled, onSubmit }, ref) {
  const secret = useRef<HTMLInputElement>(null)
  const multiline = useRef<string | null>(null)
  const [hasMultiline, setHasMultiline] = useState(false)
  const [invalid, setInvalid] = useState(false)
  const attach = useCallback((input: HTMLInputElement | null) => {
    if (secret.current && secret.current !== input) {
      secret.current.value = ''
    }
    secret.current = input
  }, [])
  const clear = useCallback(() => {
    if (secret.current) {
      secret.current.value = ''
    }
    multiline.current = null
    setHasMultiline(false)
  }, [])
  useImperativeHandle(ref, () => ({ clear }), [clear])
  useEffect(
    () => () => {
      multiline.current = null
    },
    []
  )
  function paste(event: ClipboardEvent<HTMLInputElement>) {
    const value = event.clipboardData.getData('text/plain')
    const input = event.currentTarget
    const combined = /[\r\n]/.test(value)
      ? value
      : input.value.slice(0, input.selectionStart ?? 0) +
        value +
        input.value.slice(input.selectionEnd ?? input.value.length)
    if (new TextEncoder().encode(combined).byteLength > CLOUD_SECRET_MAX_BYTES) {
      event.preventDefault()
      setInvalid(true)
    } else if (/[\r\n]/.test(value)) {
      event.preventDefault()
      input.value = ''
      multiline.current = value
      setHasMultiline(true)
      setInvalid(false)
    }
  }
  function submit(event: FormEvent) {
    event.preventDefault()
    if (disabled) {
      return
    }
    const value = multiline.current ?? secret.current?.value ?? ''
    if (!value || new TextEncoder().encode(value).byteLength > CLOUD_SECRET_MAX_BYTES) {
      setInvalid(true)
      secret.current?.focus()
      return
    }
    clear()
    onSubmit(value)
  }
  return (
    <form id={id} className="space-y-2" onSubmit={submit}>
      <Label htmlFor={`${id}-value`}>
        {translate('components.native-chat.secretUpload.value', 'Secret value')}
      </Label>
      <Input
        ref={attach}
        id={`${id}-value`}
        type="password"
        autoComplete="off"
        spellCheck={false}
        maxLength={CLOUD_SECRET_MAX_BYTES}
        disabled={disabled}
        aria-invalid={invalid}
        onPaste={paste}
        onChange={() => {
          multiline.current = null
          setHasMultiline(false)
          setInvalid(false)
        }}
      />
      {hasMultiline && (
        <p role="status" className="text-xs text-muted-foreground">
          {translate('components.native-chat.secretUpload.multiline', 'Multi-line secret pasted')}
        </p>
      )}
      {invalid && (
        <p role="alert" className="text-sm text-destructive">
          {translate(
            'components.native-chat.secretUpload.invalidValue',
            'Enter a value of up to 64 KB.'
          )}
        </p>
      )}
    </form>
  )
})
