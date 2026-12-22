import { ROOM_NAME_MAX_WIDTH } from '@shared/gomoku/limits'
import { cleanDisplayText, displayWidth } from '@shared/gomoku/text'
import { useId, useRef, useState, type SubmitEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useGomokuClient } from '../client/react'
import { reportFailure } from '../errors'

export function CreateRoomForm({ nickname, isBlocked }: { nickname: string; isBlocked: boolean }) {
  const client = useGomokuClient()
  const [name, setName] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const errorId = useId()

  const defaultName = `${nickname}的房间`
  const chosenName = cleanDisplayText(name)
  const isTooLong = displayWidth(chosenName) > ROOM_NAME_MAX_WIDTH

  const handleSubmit = (event: SubmitEvent) => {
    event.preventDefault()
    if (isTooLong) inputRef.current?.focus()
    else void reportFailure(client.createRoom(chosenName || defaultName))
  }

  return (
    <form noValidate className="flex flex-wrap gap-2" onSubmit={handleSubmit}>
      <Input
        ref={inputRef}
        aria-label="房间名称，可不填"
        aria-describedby={isTooLong ? errorId : undefined}
        aria-invalid={isTooLong || undefined}
        autoComplete="off"
        className="w-auto grow basis-48"
        placeholder={defaultName}
        value={name}
        onChange={event => setName(event.target.value)}
      />
      <Button type="submit" blocked={isBlocked} className="grow sm:grow-0">
        创建房间
      </Button>
      {isTooLong && (
        <p id={errorId} className="w-full px-1 text-xs text-destructive">
          房间名称最多 20 个汉字或 40 个字母
        </p>
      )}
    </form>
  )
}
