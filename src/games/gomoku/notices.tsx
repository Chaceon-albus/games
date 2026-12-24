import { Toaster } from 'sonner'
import { useMediaQuery } from '@/hooks/use-media-query'
import { cn } from '@/lib/utils'

// Where room.css lets the board fill the height of the screen
const IS_WIDE_BUT_SMALL =
  '(orientation: landscape) and (width >= 35rem) and (height <= 37.5rem), (orientation: landscape) and (35rem <= width < 64rem)'

/**
 * Short messages that go away by themselves. They come up over the header and not over the board,
 * unless a window is so low that the page has been scrolled.
 */
export function Notices() {
  const isBesideBoard = useMediaQuery(IS_WIDE_BUT_SMALL)
  return (
    <Toaster
      containerAriaLabel="通知"
      position={isBesideBoard ? 'top-right' : 'top-center'}
      // On a phone the library would count a distance from the sides twice, so the notice keeps it.
      offset={{ top: 8, right: 0 }}
      mobileOffset={{ top: 4, right: 0, left: 0 }}
      visibleToasts={1}
      duration={3_000}
      toastOptions={{
        unstyled: true,
        classNames: {
          toast: cn(
            'inset-x-0 flex w-fit! rounded-lg border bg-popover px-4 py-2 text-sm text-popover-foreground shadow-md shadow-black/5',
            isBesideBoard
              ? // What is left of the width beside the smallest board
                'mr-2 ml-auto max-w-[min(16rem,100vw-328px)] text-balance'
              : 'mx-auto max-w-[min(100%,100vw-1rem)]'
          ),
          error: 'text-destructive'
        }
      }}
      icons={{ error: null }}
    />
  )
}
