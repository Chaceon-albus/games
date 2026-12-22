import { Switch as SwitchPrimitive } from 'radix-ui'
import type { ComponentProps } from 'react'

interface SwitchProps extends Omit<ComponentProps<typeof SwitchPrimitive.Root>, 'disabled'> {
  /** Unavailable for now, but still focusable. See Button. */
  blocked?: boolean
}

export function Switch({ blocked = false, ...props }: SwitchProps) {
  return (
    <SwitchPrimitive.Root
      aria-disabled={blocked || undefined}
      className="inline-flex h-6 w-10 shrink-0 items-center rounded-full border border-input bg-transparent px-[3px] transition-colors duration-150 aria-disabled:opacity-50 data-[state=checked]:border-primary data-[state=checked]:bg-primary"
      // Radix leaves the switch alone when the click has been prevented.
      onClick={event => blocked && event.preventDefault()}
      {...props}
    >
      <SwitchPrimitive.Thumb className="block size-4 rounded-full bg-input transition-transform duration-150 data-[state=checked]:translate-x-4 data-[state=checked]:bg-primary-foreground" />
    </SwitchPrimitive.Root>
  )
}
