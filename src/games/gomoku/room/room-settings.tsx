import { SLOW_CHAT_PACE } from '@shared/gomoku/limits'
import type { RoomConfig } from '@shared/gomoku/protocol'
import { Settings2 } from 'lucide-react'
import { useId, type ReactNode } from 'react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Segments } from '@/components/ui/segments'
import { Switch } from '@/components/ui/switch'
import { useGomokuClient } from '../client/react'
import { reportFailure } from '../errors'
import { useConfirmMoves, useSoundPreference } from '../preferences'
import { useIsBlocked } from '../use-can-act'
import { HeaderButton } from './header-button'

const CHAT_LABELS = { on: '开启', slow: '慢速', off: '关闭' }
const CHAT_CHANGES: Record<keyof typeof CHAT_LABELS, Partial<RoomConfig>> = {
  on: { disableChat: false, slowChat: false },
  slow: { disableChat: false, slowChat: true },
  off: { disableChat: true }
}

function chatMode({ disableChat, slowChat }: RoomConfig): keyof typeof CHAT_LABELS {
  if (disableChat) return 'off'
  return slowChat ? 'slow' : 'on'
}

export function RoomSettings({ config, isHost }: { config: RoomConfig; isHost: boolean }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <HeaderButton label="设置" text="设置">
          <Settings2 />
        </HeaderButton>
      </PopoverTrigger>
      <PopoverContent aria-label="设置" className="space-y-5">
        <Section title="房间设置">
          {isHost ? <HostSettings config={config} /> : <CurrentSettings config={config} />}
        </Section>
        <Section title="我的偏好">
          <Preferences />
        </Section>
      </PopoverContent>
    </Popover>
  )
}

function HostSettings({ config }: { config: RoomConfig }) {
  const client = useGomokuClient()
  const isBlocked = useIsBlocked('configure_room')
  const change = (changes: Partial<RoomConfig>) => void reportFailure(client.configureRoom(changes))

  return (
    <>
      <SwitchRow
        label="观战自动补位"
        hint="席位空出时，排在最前的观战者自动入座"
        isOn={config.autoJoinSpectator}
        isBlocked={isBlocked}
        onChange={autoJoinSpectator => change({ autoJoinSpectator })}
      />
      <ChatRow
        mode={chatMode(config)}
        isBlocked={isBlocked}
        onChange={mode => change(CHAT_CHANGES[mode])}
      />
      <SwitchRow
        label="随机执子分配"
        hint="关闭时双方每局轮换黑白"
        isOn={config.colorMode === 'random'}
        isBlocked={isBlocked}
        onChange={isRandom => change({ colorMode: isRandom ? 'random' : 'alternating' })}
      />
    </>
  )
}

function CurrentSettings({ config }: { config: RoomConfig }) {
  const rows = [
    ['观战自动补位', config.autoJoinSpectator ? '开启' : '关闭'],
    ['聊天', CHAT_LABELS[chatMode(config)]],
    ['执子分配', config.colorMode === 'random' ? '随机分配' : '黑白轮换']
  ]
  return (
    <dl className="space-y-2">
      {rows.map(([label, value]) => (
        <div key={label} className="flex justify-between">
          <dt>{label}</dt>
          <dd className="text-muted-foreground">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

function Preferences() {
  const [confirmsMoves, setConfirmsMoves] = useConfirmMoves()
  const [hasSound, setHasSound] = useSoundPreference()
  return (
    <>
      <SwitchRow
        label="落子确认"
        hint="先选中位置，再点一次才落子"
        isOn={confirmsMoves}
        onChange={setConfirmsMoves}
      />
      <SwitchRow label="落子音效" isOn={hasSound} onChange={setHasSound} />
    </>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const titleId = useId()
  return (
    <section aria-labelledby={titleId}>
      <h2 id={titleId} className="mb-2 text-xs text-muted-foreground">
        {title}
      </h2>
      {children}
    </section>
  )
}

interface ChatRowProps {
  mode: keyof typeof CHAT_LABELS
  isBlocked: boolean
  onChange: (mode: keyof typeof CHAT_LABELS) => void
}

function ChatRow({ mode, isBlocked, onChange }: ChatRowProps) {
  const id = useId()
  return (
    <div className="py-1">
      <div className="flex min-h-10 items-center justify-between gap-4">
        <span id={id}>聊天</span>
        <Segments
          aria-labelledby={id}
          aria-describedby={`${id}hint`}
          options={CHAT_LABELS}
          value={mode}
          blocked={isBlocked}
          onValueChange={onChange}
        />
      </div>
      <p id={`${id}hint`} className="text-xs text-muted-foreground">
        慢速时，每人每 {SLOW_CHAT_PACE.intervalMs / 1_000} 秒只能发一条
      </p>
    </div>
  )
}

interface SwitchRowProps {
  label: string
  hint?: string
  isOn: boolean
  isBlocked?: boolean
  onChange: (isOn: boolean) => void
}

function SwitchRow({ label, hint, isOn, isBlocked, onChange }: SwitchRowProps) {
  const id = useId()
  return (
    // The whole row is the label, which makes it a target of at least 40 px.
    <label htmlFor={id} className="flex min-h-10 items-center justify-between gap-4 py-1">
      <span>
        {label}
        {hint && (
          <span id={`${id}hint`} className="block text-xs text-muted-foreground">
            {hint}
          </span>
        )}
      </span>
      <Switch
        id={id}
        aria-label={label}
        aria-describedby={hint && `${id}hint`}
        checked={isOn}
        blocked={isBlocked}
        onCheckedChange={onChange}
      />
    </label>
  )
}
