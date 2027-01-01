import { describe, expect, it } from 'vitest'
import { readableRefusal } from './ipc-error'

describe('readableRefusal', () => {
  it.each([
    [
      "Error invoking remote method 'setlists:create': Error: You already have a setlist called x.",
      'You already have a setlist called x.'
    ],
    ["Error invoking remote method 'a:b': TypeError: Not a path", 'Not a path'],
    ["Error invoking remote method 'a:b': reply was never sent", 'reply was never sent'],
    ['The disk is full', 'The disk is full'],
    ['Copy failed: Error: no room', 'Copy failed: Error: no room']
  ])('%s', (raw, shown) => {
    expect(readableRefusal(raw)).toBe(shown)
  })
})
