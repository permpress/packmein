import { test } from 'node:test'
test('planted failure R3 (static)', () => { throw new Error('planted') })
