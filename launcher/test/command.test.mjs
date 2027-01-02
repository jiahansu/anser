import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { call, commandOf, read } from '../lib/command.mjs'

test('what npm installs on Windows is read for what it starts', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'anser-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const head = '@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n'
  const script = 'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@x\\claude-code\\cli.js" %*\r\n'
  const beside = (/** @type {string[]} */ ...names) => join(folder, ...names)
  assert.deepEqual(read(head + script, folder), [process.execPath, beside('node_modules', '@x', 'claude-code', 'cli.js')])
  assert.deepEqual(read(`${head}"%dp0%\\node_modules\\@x\\claude-code\\bin\\claude.exe"   %*\r\n`, folder), [beside('node_modules', '@x', 'claude-code', 'bin', 'claude.exe')])
  writeFileSync(beside('node.exe'), '')
  assert.equal(read(head + script, folder)?.[0], beside('node.exe'))
  // What its user wrote: one that adds something, or does more, is not taken for what it calls.
  for (const own of ['"%_prog%" "%dp0%\\cli.js" --dangerously-skip-permissions %*', 'claude.exe %*', '"%dp0%\\claude.exe" %*\r\npause', '']) assert.equal(read(own, folder), null, own)
})

test('a program of a folder with a space and letters of another script is called, with its arguments whole', async (t) => {
  const folder = join(mkdtempSync(join(tmpdir(), 'anser-')), '王 小明')
  t.after(() => rmSync(join(folder, '..'), { recursive: true, force: true }))
  mkdirSync(folder)
  writeFileSync(join(folder, 'say.mjs'), '#!/usr/bin/env node\nconsole.log(JSON.stringify(process.argv.slice(2)))\n', { mode: 0o755 })
  const windows = process.platform === 'win32'
  const program = join(folder, windows ? 'say.cmd' : 'say.mjs')
  if (windows) writeFileSync(program, '"%_prog%"  "%dp0%\\say.mjs" %*\r\n')
  assert.equal(commandOf(program)?.length, windows ? 2 : 1)
  const words = ['a b', '100%', '"q"', '{"a":"b&c"}', '']
  assert.deepEqual(JSON.parse((await call(program, words)).out), words)
})
