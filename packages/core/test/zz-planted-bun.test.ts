import { test } from 'node:test'
test('planted failure R3 (bun only)', () => {
  if ('bun' in process.versions) throw new Error('planted')
})
