import { useState } from 'react'

export type Draft = ReturnType<typeof useDraft>

/**
 * The text in the chat field. A message leaves it when it is sent, and comes back in front of what
 * was typed since if that fails.
 */
export function useDraft() {
  const [text, setText] = useState('')
  const [unsent, setUnsent] = useState('')
  const [isComposing, setIsComposing] = useState(false)

  // An input method mixes up its letters when the text around them changes.
  if (unsent && !isComposing) {
    setText(unsent + text)
    setUnsent('')
  }

  return { text, setText, setUnsent, setIsComposing }
}
