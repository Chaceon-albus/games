import { describe, expect, it } from 'vitest'
import { cleanDisplayText, displayWidth, isValidRoomName, normalizeNickname } from './text'

describe('displayWidth', () => {
  it.each([
    ['', 0],
    ['abc', 3],
    ['五子棋', 6],
    ['é', 2],
    ['😀', 2],
    ['五子棋玩家#123', 14]
  ])('counts %j as %i units', (text, width) => {
    expect(displayWidth(text)).toBe(width)
  })
})

describe('cleanDisplayText', () => {
  it.each([
    ['trims and collapses whitespace', '  a \t\n b\u3000c ', 'a b c'],
    ['removes control characters', 'a\u0000b\u007Fc', 'abc'],
    ['removes bidi overrides', '\u202Eabc\u202C\u2066d\u2069', 'abcd'],
    ['removes lone surrogates', 'a\uD800b', 'ab'],
    ['keeps emoji joiners', '👩\u200D💻', '👩\u200D💻'],
    ['treats invisible text as empty', '\u200B\u3164 \u200D', '']
  ])('%s', (_, text, cleaned) => {
    expect(cleanDisplayText(text)).toBe(cleaned)
  })
})

describe('normalizeNickname', () => {
  it.each([
    ['keeps a name at the limit', '五子棋五子棋五子棋五', '五子棋五子棋五子棋五'],
    ['cuts a longer name', '五子棋五子棋五子棋五子', '五子棋五子棋五子棋五'],
    ['never splits a wide character', `${'a'.repeat(19)}五`, 'a'.repeat(19)],
    ['leaves no space where it cut', `${'a'.repeat(19)} b`, 'a'.repeat(19)],
    ['returns nothing for a blank name', ' \u0000 ', '']
  ])('%s', (_, nickname, normalized) => {
    expect(normalizeNickname(nickname)).toBe(normalized)
  })
})

describe('isValidRoomName', () => {
  it.each([
    ['a', true],
    ['五'.repeat(20), true],
    [`  ${'a'.repeat(40)}  `, true],
    ['五'.repeat(20) + 'a', false],
    ['   ', false]
  ])('%j is %s', (name, valid) => {
    expect(isValidRoomName(name)).toBe(valid)
  })
})
