import type { ComponentProps } from 'react'
import { IconButton } from '@/components/ui/icon-button'

/** An icon that also says what it does where the header has room for it. */
export function HeaderButton({
  text,
  children,
  ...props
}: Omit<ComponentProps<typeof IconButton>, 'className'> & { text: string }) {
  return (
    <IconButton
      className="@xl/header:w-auto @xl/header:px-3 @xl/header:text-muted-foreground @xl/header:hover:text-foreground @xl/header:aria-expanded:text-foreground"
      {...props}
    >
      {children}
      <span className="hidden @xl/header:inline">{text}</span>
    </IconButton>
  )
}
