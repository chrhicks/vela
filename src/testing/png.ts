import { inflateSync } from 'node:zlib'

const bytesPerPixel = 3

function paeth(left: number, above: number, corner: number) {
  const [toLeft, toAbove, toCorner] = [Math.abs(above - corner), Math.abs(left - corner), Math.abs(left + above - 2 * corner)]

  if (toLeft <= toAbove && toLeft <= toCorner) return left

  return toAbove <= toCorner ? above : corner
}

const predictors: ReadonlyArray<(left: number, above: number, corner: number) => number> = [
  () => 0,
  left => left,
  (_, above) => above,
  (left, above) => (left + above) >> 1,
  paeth,
]

export function decodePng(png: Buffer) {
  const width = png.readUInt32BE(16)
  const height = png.readUInt32BE(20)
  const idatLength = png.readUInt32BE(33)
  const rows = inflateSync(png.subarray(41, 41 + idatLength))
  const rowBytes = width * bytesPerPixel
  const rgb = new Uint8Array(rowBytes * height)

  for (let row = 0; row < height; row += 1) {
    const stored = row * (rowBytes + 1)
    const predict = predictors[rows[stored] ?? -1]

    if (predict === undefined) throw new Error(`row ${row} has an unknown filter`)

    for (let column = 0; column < rowBytes; column += 1) {
      const at = row * rowBytes + column
      const inside = column >= bytesPerPixel
      const left = inside ? rgb[at - bytesPerPixel]! : 0
      const above = row > 0 ? rgb[at - rowBytes]! : 0
      const corner = inside && row > 0 ? rgb[at - rowBytes - bytesPerPixel]! : 0

      rgb[at] = rows[stored + 1 + column]! + predict(left, above, corner)
    }
  }

  return { width, height, rgb }
}
