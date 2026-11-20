import { useId } from 'react'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'

export function WorkTextField({
  title,
  value,
  set,
  maxLength = 4000
}: {
  title: string
  value: string
  maxLength?: number
  set: (text: string) => void
}) {
  const id = useId()
  return (
    <div className="space-y-1">
      <Label htmlFor={id}>{title}</Label>
      <Textarea id={id} value={value} maxLength={maxLength} onChange={(e) => set(e.target.value)} />
    </div>
  )
}
export function WorkChoice({
  title,
  value,
  options,
  change,
  placeholder,
  disabled
}: {
  title: string
  value: string
  options: { value: string; label: string }[]
  placeholder?: string
  disabled?: boolean
  change: (v: string) => void
}) {
  const id = useId()
  return (
    <div className="space-y-1">
      <Label htmlFor={id}>{title}</Label>
      <Select disabled={disabled} value={value} onValueChange={change}>
        <SelectTrigger id={id}>
          <SelectValue placeholder={placeholder ?? title} />
        </SelectTrigger>
        <SelectContent>
          {options.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}
