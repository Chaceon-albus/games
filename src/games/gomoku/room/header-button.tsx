import type { ComponentProps, SyntheticEvent } from 'react'
import { IconButton } from '@/components/ui/icon-button'

// Only the stylesheet decides whether there is room for the text, so ask what is on the screen.
function skipTooltipBesideText(event: SyntheticEvent<HTMLElement>) {
  if (event.currentTarget.innerText) event.preventDefault()
}

/** An icon that also says what it does: beside it where the header has room, else in a tooltip. */
export function HeaderButton({
  text,
  children,
  ...props
}: Omit<ComponentProps<typeof IconButton>, 'className'> & { text: string }) {
  return (
    <IconButton
      className="@xl/header:w-auto @xl/header:px-3 @xl/header:text-muted-foreground @xl/header:hover:text-foreground @xl/header:aria-expanded:text-foreground"
      onPointerMove={skipTooltipBesideText}
      onFocus={skipTooltipBesideText}
      {...props}
    >
      {children}
      <span className="hidden @xl/header:inline">{text}</span>
    </IconButton>
  )
}
