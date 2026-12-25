import { open } from 'node:fs/promises'
import { Effect, Schema } from 'effect'
import { headerCards, headerValues } from './fits.ts'
import { reasonOf } from './reason.ts'

const blockBytes = 2880

export class HeaderUnreadable extends Schema.TaggedError<HeaderUnreadable>()('HeaderUnreadable', { path: Schema.String, reason: Schema.String }) {
  override get message() {
    return `the header of ${this.path} could not be read: ${this.reason}`
  }
}

async function readBlocks<A>(path: string, parse: (bytes: Buffer) => A | undefined): Promise<A> {
  const file = await open(path)

  try {
    let read = Buffer.alloc(0)

    for (;;) {
      const block = Buffer.alloc(blockBytes)
      const { bytesRead } = await file.read(block, 0, blockBytes, read.length)

      if (bytesRead === 0) throw new Error('FITS header has no END card')

      read = Buffer.concat([read, block.subarray(0, bytesRead)])

      const parsed = parse(read)

      if (parsed !== undefined) return parsed
    }
  } finally {
    await file.close()
  }
}

export const readCards = (path: string) => readBlocks(path, headerCards)

export const readFrameHeader = (path: string) => Effect.tryPromise({ try: () => readBlocks(path, headerValues), catch: cause => new HeaderUnreadable({ path, reason: reasonOf(cause) }) })
