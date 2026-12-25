import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export interface CatalogueStar {
  readonly raDegrees: number
  readonly decDegrees: number
  readonly magnitude: number
}

const cellsPerBand: ReadonlyArray<number> = [
  1, 3, 9, 15, 21, 27, 33, 38, 43, 48, 52, 56, 60, 63, 65, 67, 68, 69,
  69, 68, 67, 65, 63, 60, 56, 52, 48, 43, 38, 33, 27, 21, 15, 9, 3, 1,
]
const bandDegrees = 180 / (cellsPerBand.length - 1)
const faintestMagnitude = 21
const raSteps = 2 ** 24 - 1
const decSteps = 2 ** 23 - 1

const tileName = (band: number, cell: number) => `d05_${String(band + 1).padStart(2, '0')}${String(cell + 1).padStart(2, '0')}.1476`

function tileOf({ raDegrees, decDegrees }: CatalogueStar) {
  const band = Math.min(Math.max(Math.floor((decDegrees + 90) / bandDegrees + 0.5), 0), cellsPerBand.length - 1)
  const cells = cellsPerBand[band] ?? 1

  return tileName(band, Math.min(Math.floor((raDegrees / 360) * cells), cells - 1))
}

function starRecords({ raDegrees, decDegrees, magnitude }: CatalogueStar) {
  const ra = Math.round((raDegrees / 360) * raSteps)
  const dec = Math.round((decDegrees / 90) * decSteps)
  const high = Math.floor(dec / 65536)
  const low = dec - high * 65536

  return Buffer.from([255, 255, 255, high + 128, Math.round(magnitude * 10) + 16, ra & 255, (ra >> 8) & 255, ra >> 16, low & 255, low >> 8])
}

export async function writeStarCatalogue(directory: string, stars: ReadonlyArray<CatalogueStar>) {
  const header = Buffer.concat([Buffer.from('Made-up stars for a test'.padEnd(109, ' '), 'latin1'), Buffer.from([5])])
  const tileCentres = cellsPerBand.flatMap((cells, band) =>
    Array.from({ length: cells }, (_, cell) => ({ raDegrees: ((cell + 0.5) * 360) / cells, decDegrees: Math.min(Math.max(band * bandDegrees - 90, -89), 89), magnitude: faintestMagnitude })),
  )
  const tiles = new Map(tileCentres.map((centre): [string, Buffer[]] => [tileOf(centre), [header]]))

  for (const star of [...stars, ...tileCentres].sort((a, b) => a.magnitude - b.magnitude)) tiles.get(tileOf(star))?.push(starRecords(star))

  await mkdir(directory)
  await Promise.all([...tiles].map(([name, parts]) => writeFile(join(directory, name), Buffer.concat(parts))))
}
