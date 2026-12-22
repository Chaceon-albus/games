import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'

export function Input({ className, ...props }: ComponentProps<'input'>) {
  return (
    <input
      // 16 px on touch screens: iOS zooms into anything smaller when it gets the focus.
      className={cn(
        'h-10 w-full min-w-0 rounded-lg border border-input bg-background px-3 text-sm outline-offset-0 transition-colors duration-150 placeholder:text-muted-foreground aria-invalid:border-destructive pointer-coarse:text-base',
        className
      )}
      {...props}
    />
  )
}
