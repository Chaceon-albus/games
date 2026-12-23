import { Check, Monitor, Moon, Sun } from 'lucide-react'
import { DropdownMenu } from 'radix-ui'
import { useStoredChoice } from '@/lib/stored-choice'
import { themeChoice, THEMES, type Theme } from '@/lib/theme'
import { IconButton } from './ui/icon-button'

const OPTIONS: Record<Theme, { label: string; Icon: typeof Sun }> = {
  system: { label: '跟随系统', Icon: Monitor },
  light: { label: '浅色', Icon: Sun },
  dark: { label: '深色', Icon: Moon }
}

export function ThemeMenu() {
  const theme = useStoredChoice(themeChoice)
  const { label } = OPTIONS[theme]

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <IconButton label={`主题：${label}`}>
          {/* What the page looks like now, also while it follows the system */}
          <Sun className="dark:hidden" />
          <Moon className="hidden dark:block" />
        </IconButton>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={6}
          collisionPadding={8}
          className="z-50 min-w-40 rounded-xl border bg-popover p-1.5 text-popover-foreground shadow-md shadow-black/5 data-[state=open]:animate-in data-[state=open]:duration-150 data-[state=open]:fade-in-0"
        >
          <DropdownMenu.RadioGroup
            value={theme}
            onValueChange={value => themeChoice.set(value as Theme)}
          >
            {THEMES.map(value => {
              const { label, Icon } = OPTIONS[value]
              return (
                <DropdownMenu.RadioItem
                  key={value}
                  value={value}
                  className="flex h-10 items-center gap-2.5 rounded-lg px-2.5 text-sm -outline-offset-2 data-highlighted:bg-accent"
                >
                  <Icon className="size-4 text-muted-foreground" />
                  <span className="grow">{label}</span>
                  <DropdownMenu.ItemIndicator>
                    <Check className="size-4 text-primary" />
                  </DropdownMenu.ItemIndicator>
                </DropdownMenu.RadioItem>
              )
            })}
          </DropdownMenu.RadioGroup>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}
