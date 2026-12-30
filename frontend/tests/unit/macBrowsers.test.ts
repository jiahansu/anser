import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { isWhole, portsIn, STOP, takeLock, verdict, WARN } from '../../scripts/mac-browsers.ts'

describe('scripts/mac-browsers.ts', () => {
  it('reads the ports of WindowServer', () => {
    expect(portsIn('PID    COMMAND          PORTS\n431    WindowManager    300\n10235  WindowServer     7425  \n')).toBe(7425)
    expect(portsIn('10235* WindowServer     305834+\n')).toBe(305834)
    expect(portsIn('')).toBeNull()
  })

  it('warns above the first number, stops above the second', () => {
    expect(verdict(WARN)).toEqual({ stop: false, say: '' })
    expect(verdict(WARN + 1)).toMatchObject({ stop: false, say: expect.stringContaining('150,001') })
    expect(verdict(STOP)).toMatchObject({ stop: false, say: expect.stringContaining('Sign out') })
    expect(verdict(STOP + 1)).toMatchObject({ stop: true, say: expect.stringContaining('Sign out') })
    expect(verdict(null).stop).toBe(false)
  })

  it('knows a whole run', () => {
    for (const args of ['', '--workers=4 --reporter=line', '--workers 4', '--project=desktop', '--project phone', '--shard=1/4', '-j 2']) expect(isWhole(args.split(' ').filter(Boolean)), args).toBe(true)
    for (const args of ['todo.spec.ts', '--workers 4 todo', '--project=desktop todo', '-g pause', '--grep=pause', '--list', '--last-failed']) expect(isWhole(args.split(' ')), args).toBe(false)
  })

  it('lets one run in, and takes over what a dead one left', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'anser-lock-')), 'lock')
    writeFileSync(file, '999999999')
    expect(takeLock(file)).toBeNull()
    expect(readFileSync(file, 'utf8')).toBe(String(process.pid))
    expect(takeLock(file)).toBe(process.pid)
  })
})
