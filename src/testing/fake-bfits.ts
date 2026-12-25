import { appendFileSync, writeFileSync } from 'node:fs'
import { basename } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'
import { Schema } from 'effect'

const Asked = Schema.Union([
  Schema.Struct({ cmd: Schema.Literal('add'), path: Schema.String }),
  Schema.Struct({ cmd: Schema.Literal('picture'), out: Schema.String, bin: Schema.Int }),
  Schema.Struct({ cmd: Schema.Literal('crop'), out: Schema.String, x: Schema.Int, y: Schema.Int, width: Schema.Int, height: Schema.Int }),
  Schema.Struct({ cmd: Schema.Literals(['status', 'quit']) }),
])

const decode = Schema.decodeUnknownSync(Schema.fromJsonString(Asked), { onExcessProperty: 'error' })
const [logFile = '', ...options] = process.argv.slice(2)
const endsAt = process.env['FAKE_BFITS_ENDS_AT']
const log = (line: string) => appendFileSync(logFile, `${line}\n`)
const answer = (body: Readonly<Record<string, unknown>>) => process.stdout.write(`${JSON.stringify(body)}\n`)

const accepted = new Set<string>()
let leftOut = 0
let answering = false

log(`started ${process.pid} ${options.join(' ')}`)

function judge(path: string): { readonly status: string; readonly reason: string | null } {
  if (basename(path).startsWith('dark')) return { status: 'skipped', reason: 'not-a-light' }
  if (accepted.has(path)) return { status: 'skipped', reason: 'already-added' }
  if (basename(path).startsWith('cloudy')) {
    leftOut += 1

    return { status: 'excluded', reason: 'no-match' }
  }

  accepted.add(path)

  return { status: 'accepted', reason: null }
}

async function carryOut(line: string) {
  if (answering) log('overlap')

  answering = true

  const asked = decode(line)

  log(asked.cmd === 'add' ? `add ${basename(asked.path)}` : asked.cmd)
  await sleep(5)

  if (asked.cmd === 'add') {
    if (basename(asked.path).startsWith('deadly') || basename(asked.path) === endsAt) process.exit(3)
    if (basename(asked.path).startsWith('silent')) return

    if (basename(asked.path).startsWith('garbled')) process.stdout.write('{"ok":true,"cmd":"add","status":"wonderful"}\n')
    else answer({ ok: true, cmd: 'add', name: basename(asked.path), ...judge(asked.path), frames: accepted.size, leftOut })
  }

  if (asked.cmd === 'status') answer({ ok: true, cmd: 'status', frames: accepted.size, leftOut, width: accepted.size === 0 ? null : 40, height: accepted.size === 0 ? null : 24 })

  if (asked.cmd === 'picture' || asked.cmd === 'crop') {
    writeFileSync(asked.out, asked.cmd === 'picture' ? `picture of ${accepted.size} at bin ${asked.bin}` : `crop ${asked.x} ${asked.y} ${asked.width} ${asked.height}`)
    answer({ ok: true, cmd: asked.cmd, out: asked.out, frames: accepted.size })
  }

  if (asked.cmd === 'quit') {
    answer({ ok: true, cmd: 'quit' })
    process.exit(0)
  }

  answering = false
}

createInterface({ input: process.stdin })
  .on('line', line => void carryOut(line))
  .on('close', () => log('input closed'))
