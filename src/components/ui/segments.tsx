import { RadioGroup } from 'radix-ui'
import type { ComponentProps } from 'react'

interface SegmentsProps<Value extends string> extends Omit<
  ComponentProps<typeof RadioGroup.Root>,
  'disabled' | 'value' | 'onValueChange'
> {
  /** The label of every choice */
  options: Readonly<Record<Value, string>>
  value: Value
  onValueChange: (value: Value) => void
  /** Unavailable for now, but still focusable. See Button. */
  blocked?: boolean
}

/** A few choices side by side, for what a switch has too few states. */
export function Segments<Value extends string>({
  options,
  onValueChange,
  blocked = false,
  ...props
}: SegmentsProps<Value>) {
  return (
    <RadioGroup.Root
      className="flex shrink-0 rounded-lg border border-button-border bg-background p-0.5 aria-disabled:opacity-50"
      aria-disabled={blocked || undefined}
      onValueChange={value => onValueChange(value as Value)}
      {...props}
    >
      {(Object.keys(options) as Value[]).map(value => (
        <RadioGroup.Item
          key={value}
          value={value}
          aria-disabled={blocked || undefined}
          className="h-8 rounded-md border border-transparent px-2.5 text-muted-foreground transition-colors duration-150 select-none not-aria-disabled:hover:text-foreground data-[state=checked]:border-button-border data-[state=checked]:bg-popover data-[state=checked]:text-foreground pointer-coarse:h-9"
          // Radix leaves the choice alone when the click has been prevented.
          onClick={event => blocked && event.preventDefault()}
          // The arrow keys move the focus, and the choice goes with it.
          onKeyDown={event => blocked && event.key.startsWith('Arrow') && event.preventDefault()}
        >
          {options[value]}
        </RadioGroup.Item>
      ))}
    </RadioGroup.Root>
  )
}
