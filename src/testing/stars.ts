import { syntheticFits } from './fits.ts'

export interface StarField {
  readonly width: number
  readonly height: number
  readonly shift: { readonly x: number; readonly y: number }
  readonly imageType: string
  readonly seed: number
}

const starCount = 80
const starRadius = 8
const starSpread = 1.6
const skyLevel = 500
const skyNoise = 16
const edge = 20

function randomFrom(seed: number) {
  let state = seed

  return () => {
    state = (state * 1103515245 + 12345) % 2147483648

    return state / 2147483648
  }
}

export function starField({ width, height, shift, imageType, seed }: StarField) {
  const place = randomFrom(7)
  const noise = randomFrom(seed)
  const levels = Float64Array.from({ length: width * height }, () => skyLevel + (noise() + noise() + noise() - 1.5) * skyNoise)

  for (let star = 0; star < starCount; star += 1) {
    const x = edge + place() * (width - 2 * edge) + shift.x
    const y = edge + place() * (height - 2 * edge) + shift.y
    const peak = 4000 + place() * 20000

    for (let row = Math.max(0, Math.round(y) - starRadius); row <= Math.min(height - 1, Math.round(y) + starRadius); row += 1) {
      for (let column = Math.max(0, Math.round(x) - starRadius); column <= Math.min(width - 1, Math.round(x) + starRadius); column += 1) {
        const at = row * width + column

        levels[at] = (levels[at] ?? 0) + peak * Math.exp(-((column - x) ** 2 + (row - y) ** 2) / (2 * starSpread ** 2))
      }
    }
  }

  return syntheticFits({ width, height, pattern: 'RGGB', rowOrder: 'TOP-DOWN', pixel: (x, y) => Math.round(levels[y * width + x] ?? 0), extra: { IMAGETYP: imageType, OBJECT: 'Test field' } })
}
