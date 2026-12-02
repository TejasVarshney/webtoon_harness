import type { PanelCharacter } from './types'

/** The side of a panel a bubble leans to. */
export type BubbleSide = 'left' | 'center' | 'right'

/** The side a free-text position leans to: "left" or "right" when it says one of them alone, else the centre. */
export function sideOfPosition(position: PanelCharacter['position']): BubbleSide {
  const words = position.toLowerCase()
  const left = /\bleft\b/.test(words)
  const right = /\bright\b/.test(words)
  return left === right ? 'center' : left ? 'left' : 'right'
}
