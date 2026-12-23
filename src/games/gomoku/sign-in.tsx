import { cleanDisplayText } from '@shared/gomoku/text'
import { useId, useRef, useState, type SubmitEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { Bowls } from './board/bowl'
import { useGomokuClient, useGomokuState } from './client/react'
import { reportFailure } from './errors'
import { fitsNickname, randomNickname } from './nickname'

export function SignIn() {
  const client = useGomokuClient()
  const isOutdated = useGomokuState(state => state.connection.status === 'outdated')
  const [nickname, setNickname] = useState(randomNickname)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const id = useId()

  const isTooLong = !fitsNickname(nickname)
  const isMissing = cleanDisplayText(nickname) === ''

  const handleSubmit = async (event: SubmitEvent) => {
    event.preventDefault()
    if (isTooLong || isMissing) {
      inputRef.current?.focus()
      return
    }
    setIsSubmitting(true)
    await reportFailure(client.register(nickname))
    setIsSubmitting(false)
  }

  return (
    <main className="flex grow items-center justify-center px-4 pt-6 pb-24">
      <form
        noValidate
        className="w-full max-w-88 rounded-xl border bg-card p-6 sm:p-8"
        onSubmit={event => void handleSubmit(event)}
      >
        <div className="mb-7 flex flex-col items-center text-center">
          <Bowls className="*:size-18" />
          <h1 className="mt-4 text-2xl font-semibold">五子棋</h1>
          <p className="mt-1 text-sm text-muted-foreground">取个名字，就可以开局了</p>
        </div>

        <label htmlFor={id} className="mb-2 block text-sm font-medium">
          您的昵称
        </label>
        <Input
          ref={inputRef}
          id={id}
          autoComplete="off"
          aria-describedby={`${id}hint`}
          aria-invalid={isTooLong || undefined}
          value={nickname}
          onChange={event => setNickname(event.target.value)}
          // The random name is only a suggestion. Typing replaces it.
          onFocus={event => event.target.select()}
        />
        <p
          id={`${id}hint`}
          className={cn('mt-2 text-xs', isTooLong ? 'text-destructive' : 'text-muted-foreground')}
        >
          最多 10 个汉字或 20 个字母
        </p>

        <Button type="submit" blocked={isSubmitting || isOutdated} className="mt-6 h-11 w-full">
          {isSubmitting ? '正在进入…' : '进入游戏'}
        </Button>
      </form>
    </main>
  )
}
