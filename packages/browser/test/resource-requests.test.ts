import assert from 'node:assert/strict'
import { test } from 'node:test'
import { firstCandidate } from '../src/resource-requests.ts'

test('the first candidate is the first address of a srcset, as written', () => {
  assert.equal(firstCandidate('a.png 400w, b.png 800w'), 'a.png')
  assert.equal(firstCandidate('a.png'), 'a.png')
  assert.equal(firstCandidate('https://x.example/a.png?w=1,2 2x'), 'https://x.example/a.png?w=1,2')
})

test('leading space and commas are skipped, and trailing commas are not part of the address', () => {
  assert.equal(firstCandidate(' \n\t, ,a.png 1x'), 'a.png')
  assert.equal(firstCandidate('a.png,b.png 2x'), 'a.png,b.png')
  assert.equal(firstCandidate('a.png, b.png 2x'), 'a.png')
})

test('a srcset with no address has no first candidate', () => {
  assert.equal(firstCandidate(''), '')
  assert.equal(firstCandidate(' , ,'), '')
})

test('a replaced String.prototype.slice does not change the answer', () => {
  const original = String.prototype.slice
  String.prototype.slice = () => {
    throw new Error('slice')
  }
  try {
    assert.equal(firstCandidate('a.png 1x'), 'a.png')
  } finally {
    String.prototype.slice = original
  }
})
