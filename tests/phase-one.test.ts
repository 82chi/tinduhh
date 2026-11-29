import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sampleWords } from '../app/data/sample'
import { previewJsonl } from '../app/utils/jsonl'
import { addWords, createStudy, decide, rewindDecision, startNextPrestige, type StudyState } from '../app/utils/study'
import { normalizeWord, type VocabularyWord } from '../app/utils/vocabulary'

const [sample] = sampleWords
assert.ok(sample)
const [sense] = sample.senses
assert.ok(sense)
const makeWord = (word: string): VocabularyWord => ({ ...sample, word, normalizedWord: normalizeWord(word) })
const legacy = (word: string) => ({ word, source: sample.source, pos: sample.pos, ...sense })

test('normalizes the legacy format and preserves all fields in the official multi-sense format', () => {
  const secondSense = { ...sense, meaning: '抑える', exampleSource: 'Attribution', exampleType: 'inspired' }
  const raw = [
    JSON.stringify(legacy('give rise to')),
    JSON.stringify({ word: 'come from', source: 'Reading', pos: 'verb', senses: [sense, secondSense] }),
  ].join('\n')
  const result = previewJsonl(raw, [])
  assert.deepEqual(result.errors, [])
  assert.equal(result.words[0]?.senses.length, 1)
  assert.deepEqual(result.words[1]?.senses, [sense, secondSense])
})

test('reports physical source lines through blank lines, BOM and Markdown fences', () => {
  const raw = ['\uFEFF', '', '```jsonl', JSON.stringify(legacy('valid')), '', '{oops', '{"pos":"verb"}', '```', ''].join('\r\n')
  const result = previewJsonl(raw, [])
  assert.equal(result.words.length, 1)
  assert.deepEqual(result.errors.map(error => error.line), [6, 7])
  assert.match(result.errors[1]?.message ?? '', /word/)
})

test('counts duplicates against the current study and within the same batch', () => {
  const rows = [' ＭＩＴＩＧＡＴＥ ', 'come from', ' COME   FROM '].map(word => JSON.stringify(legacy(word)))
  const result = previewJsonl(rows.join('\n'), ['mitigate'])
  assert.equal(result.duplicates, 2)
  assert.deepEqual(result.words.map(word => word.normalizedWord), ['come from'])
})

test('previews 3,000 unique JSONL rows in one operation', () => {
  const rows = Array.from({ length: 3000 }, (_, index) => JSON.stringify(legacy(`sample fixture ${index}`)))
  const result = previewJsonl(rows.join('\n'), [])
  assert.equal(result.words.length, 3000)
  assert.equal(result.errors.length, 0)
})

test('rewinds across the Round boundary, returns to Page 1 and allows a new decision', () => {
  const before = createStudy(sampleWords.slice(0, 2), 10)
  const [first, second] = before.queue
  const afterNope = decide({ ...before, page: 4 }, 'nope', 11)
  const roundTwo = decide(afterNope, 'dope', 12)
  assert.equal(roundTwo.round, 2)
  assert.deepEqual(roundTwo.queue, [first])
  assert.equal(roundTwo.previousSeenAt, 10)

  const restored = rewindDecision(roundTwo)
  assert.equal(restored.round, 1)
  assert.equal(restored.page, 1)
  assert.equal(restored.rewind, null)
  assert.deepEqual(restored.queue, [second])
  assert.deepEqual(decide(restored, 'nope', 13).queue, [first, second])
})

test('keeps a completed Prestige frozen through import and places a new word in the next Prestige', () => {
  const completed = decide(createStudy([sample], 10), 'dope', 11)
  const imported = addWords(completed, [makeWord('new arrival')], 12)
  assert.equal(imported.completedWordCount, 1)
  assert.equal(imported.stamps.length, 1)
  assert.deepEqual(imported.queue, [])
  const next = startNextPrestige(imported, 13)
  assert.deepEqual(next.queue, ['new arrival', sample.normalizedWord])
  assert.equal(next.completedWordCount, null)
  assert.equal(next.stamps.length, 1)
  assert.equal(next.rewind, null)
})

test('preserves imported words when the completion decision is rewound', () => {
  let state: StudyState = createStudy([sample], 10)
  state = decide(state, 'dope', 11)
  state = addWords(state, [makeWord('new arrival'), makeWord(' New  ARRIVAL ')], 12)
  const restored = rewindDecision(state)
  assert.equal(restored.stamps.length, 0)
  assert.equal(restored.completedWordCount, null)
  assert.equal(restored.matched.size, 0)
  assert.equal(restored.words.length, 2)
  assert.deepEqual(restored.queue, [sample.normalizedWord, 'new arrival'])
})
