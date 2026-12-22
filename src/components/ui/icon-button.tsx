import { Tooltip } from 'radix-ui'
import type { ComponentProps, FocusEvent } from 'react'
import { Button } from './button'

// A closing menu hands the focus back to its button. Only keyboard users need the tooltip then.
function skipPointerFocus(event: FocusEvent<HTMLElement>) {
  if (!event.currentTarget.matches(':focus-visible')) event.preventDefault()
}

/** An icon alone, named for screen readers and in a tooltip. */
export function IconButton({
  label,
  variant = 'ghost',
  ...props
}: Omit<ComponentProps<typeof Button>, 'size'> & { label: string }) {
  return (
    <Tooltip.Provider delayDuration={400}>
      <Tooltip.Root>
        <Tooltip.Trigger asChild onFocus={skipPointerFocus}>
          <Button variant={variant} size="icon" aria-label={label} {...props} />
        </Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content
            sideOffset={4}
            collisionPadding={8}
            className="z-50 rounded-md bg-foreground px-2.5 py-1 text-xs text-background data-[state=delayed-open]:animate-in data-[state=delayed-open]:duration-150 data-[state=delayed-open]:fade-in-0"
          >
            {label}
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  )
}
