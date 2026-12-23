import { cva, type VariantProps } from 'class-variance-authority'
import type { ComponentProps, MouseEvent } from 'react'
import { cn } from '@/lib/utils'

const buttonVariants = cva(
  'inline-flex shrink-0 items-center justify-center gap-2 rounded-lg text-sm font-medium whitespace-nowrap transition-colors duration-150 select-none aria-disabled:cursor-default aria-disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        primary: 'bg-action text-action-foreground not-aria-disabled:hover:bg-action/90',
        // Invites without competing with the primary button of the page
        soft: 'bg-turn text-primary not-aria-disabled:hover:bg-turn/80',
        outline: 'border border-button-border bg-card not-aria-disabled:hover:bg-accent',
        ghost: 'not-aria-disabled:hover:bg-accent aria-expanded:bg-accent',
        danger:
          'bg-action-danger text-action-foreground not-aria-disabled:hover:bg-action-danger/90'
      },
      size: {
        default: 'h-10 px-4',
        icon: 'size-[40px] [&_svg]:size-4.5'
      }
    },
    defaultVariants: { variant: 'primary', size: 'default' }
  }
)

interface ButtonProps extends Omit<ComponentProps<'button'>, 'disabled'> {
  variant?: VariantProps<typeof buttonVariants>['variant']
  size?: VariantProps<typeof buttonVariants>['size']
  /**
   * Unavailable for now: off turn, on cooldown, waiting for a reply. A native `disabled` would drop
   * the keyboard focus each time.
   */
  blocked?: boolean
}

export function Button({
  className,
  variant,
  size,
  blocked = false,
  type = 'button',
  onClick,
  ...props
}: ButtonProps) {
  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    // Pressing Enter in a form clicks its submit button, so this stops the submission as well.
    if (blocked) event.preventDefault()
    else onClick?.(event)
  }

  return (
    <button
      type={type}
      aria-disabled={blocked || undefined}
      className={cn(buttonVariants({ variant, size }), className)}
      onClick={handleClick}
      {...props}
    />
  )
}
