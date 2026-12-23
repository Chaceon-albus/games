import { act, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { useLostFocus } from './use-lost-focus'

/** Goes away without a change in whatever holds it. */
function PassingButton() {
  const [isGone, setIsGone] = useState(false)
  return isGone ? null : <button onClick={() => setIsGone(true)}>passing</button>
}

function Holder({ moveFocusOn, isDisabled }: { moveFocusOn: () => void; isDisabled?: boolean }) {
  return (
    <>
      <div {...useLostFocus(moveFocusOn)}>
        <PassingButton />
        <input disabled={isDisabled} />
      </div>
      <button>elsewhere</button>
    </>
  )
}

const button = (name: string) => screen.getByRole('button', { name })
const focus = (element: HTMLElement) => act(() => element.focus())

describe('useLostFocus', () => {
  it('hands on what goes away or gets disabled, once', () => {
    const moveFocusOn = vi.fn()
    const { rerender } = render(<Holder moveFocusOn={moveFocusOn} />)
    focus(screen.getByRole('textbox'))
    rerender(<Holder moveFocusOn={moveFocusOn} isDisabled />)
    rerender(<Holder moveFocusOn={moveFocusOn} isDisabled />)
    expect(moveFocusOn).toHaveBeenCalledOnce()
  })

  it('leaves a focus alone that has moved on since', () => {
    const moveFocusOn = vi.fn()
    const { rerender } = render(<Holder moveFocusOn={moveFocusOn} />)
    focus(button('passing'))
    act(() => button('passing').click())
    focus(button('elsewhere'))
    rerender(<Holder moveFocusOn={moveFocusOn} />)
    expect(moveFocusOn).not.toHaveBeenCalled()
  })
})
