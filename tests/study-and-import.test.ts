import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sampleWords } from '../app/data/sample'
import { previewJsonl } from '../app/utils/jsonl'
import { orderStudyIds, StudySession, type Decision } from '../app/utils/study'
import { MemoryVocabulary } from '../app/utils/vocabulary'
import { applyStudyCommand } from '../app/utils/study-contract'

const [sample] = sampleWords
assert.ok(sample)
const [sense] = sample.senses
assert.ok(sense)
const { senseKey: _senseKey, pos, ...legacyFields } = sense
const legacy = (word: string) => ({ word, source: sample.sources[0], pos, ...legacyFields })
const jsonl = (rows: object[]) => rows.map(row => JSON.stringify(row)).join('\n')
const decide = (study: StudySession, answer: Decision, now: number) => assert.ok(study.decide(study.turn, answer, now))

test('serialized checkpoints preserve Rewind and give deterministic Round replay', () => {
  const original = new StudySession(['old', 'new'], 100)
  decide(original, 'nope', 110)
  const checkpoint = JSON.parse(JSON.stringify(original.snapshot()))
  const restored = StudySession.restore(checkpoint)
  const command = { id: 'same-request', revision: 1, at: 120, command: { type: 'vote', turn: original.turn, decision: 'nope' } } as const
  assert.equal(applyStudyCommand(original, command), true)
  assert.equal(applyStudyCommand(restored, command), true)
  assert.deepEqual(restored.snapshot(), original.snapshot())
  assert.equal(restored.round, 2)
  assert.equal(restored.rewind(), true)
  assert.equal(restored.currentId, 'new')
  assert.deepEqual(restored.progressFor('new'), { lastSeenAt: 110, round: null, status: 'UNSEEN' })
})

function importRows(vocabulary: MemoryVocabulary, rows: object[]): string[] {
  const preview = previewJsonl(jsonl(rows), vocabulary)
  assert.deepEqual(preview.errors, [])
  return vocabulary.apply(preview.changes)
}

test('normalizes the legacy format and preserves all fields in the official multi-sense format', () => {
  const secondSense = { ...sense, senseKey: 'second', pos: 'noun', meaning: '抑える', exampleSource: 'Attribution', exampleType: 'inspired' }
  const raw = jsonl([
    legacy('give rise to'),
    { id: 'phrase-42', word: 'come from', sources: ['Reading', 'Past Exam'], cefr: 'c1', senses: [sense, secondSense] },
    { word: 'legacy multi', source: 'Past Exam', pos: 'verb', senses: [legacyFields, legacyFields] },
  ])
  const result = previewJsonl(raw, new MemoryVocabulary())
  assert.deepEqual(result.errors, [])
  assert.equal(result.changes[0]?.word.id, 'word:give rise to')
  assert.deepEqual(result.changes[0]?.word.senses, [sense])
  const second = result.changes[1]?.word
  assert.equal(second?.id, 'phrase-42')
  assert.equal(second?.cefr, 'C1')
  assert.deepEqual(second?.sources, ['Reading', 'Past Exam'])
  assert.deepEqual(second?.senses, [sense, secondSense])
  assert.deepEqual(result.changes[2]?.word.senses.map(value => [value.senseKey, value.pos]), [['sense-1', 'verb'], ['sense-2', 'verb']])
})

test('reports physical source lines through blank lines, BOM and Markdown fences', () => {
  const raw = ['\uFEFF', '', '```jsonl', JSON.stringify(legacy('valid')), '', '{oops', '{"pos":"verb"}', '```', ''].join('\r\n')
  const result = previewJsonl(raw, new MemoryVocabulary())
  assert.equal(result.added, 1)
  assert.deepEqual(result.errors.map(error => error.line), [6, 7])
  assert.match(result.errors[1]?.message ?? '', /word/)
})

test('counts duplicates against the current study and within the same batch', () => {
  const rows = [' ＭＩＴＩＧＡＴＥ ', 'come from', ' COME   FROM '].map(word => JSON.stringify(legacy(word)))
  const result = previewJsonl(rows.join('\n'), new MemoryVocabulary(sampleWords))
  assert.equal(result.duplicates, 2)
  assert.deepEqual(result.changes.map(change => change.word.normalizedWord), ['come from'])
})

test('previews 3,000 unique JSONL rows in one operation', () => {
  const rows = Array.from({ length: 3000 }, (_, index) => JSON.stringify(legacy(`sample fixture ${index}`)))
  const result = previewJsonl(rows.join('\n'), new MemoryVocabulary())
  assert.equal(result.added, 3000)
  assert.equal(result.errors.length, 0)
})

test('rewinds across the Round boundary, returns to Page 1 and allows a new decision', () => {
  const [first, second] = new MemoryVocabulary(sampleWords.slice(0, 2)).ids()
  assert.ok(first && second)
  const study = new StudySession([first, second], 10)
  study.setPage(4)
  decide(study, 'nope', 11)
  decide(study, 'dope', 12)
  assert.equal(study.round, 2)
  assert.equal(study.currentId, first)
  assert.equal(study.previousSeenAt, 10)
  assert.equal(study.rewind(), true)
  assert.equal(study.round, 1)
  assert.equal(study.page, 1)
  assert.equal(study.canRewind, false)
  assert.equal(study.currentId, second)
  decide(study, 'nope', 13)
  assert.equal(study.previousSeenAt, 10)
  assert.equal(study.currentId, first)
  decide(study, 'dope', 14)
  assert.equal(study.currentId, second)
})

test('keeps a completed Prestige frozen through import and places a new word in the next Prestige', () => {
  const vocabulary = new MemoryVocabulary([sample])
  const study = new StudySession(vocabulary.ids(), 10)
  decide(study, 'dope', 11)
  study.addNewIds(importRows(vocabulary, [legacy('new arrival')]), 12)
  assert.equal(study.completedWordCount, 1)
  assert.equal(study.percent, 100)
  assert.deepEqual(study.stamps, [{ completedAt: 11, wordCount: 1 }])
  assert.equal(study.currentId, undefined)
  assert.equal(study.startNextPrestige(vocabulary.ids(), 13), true)
  assert.equal(study.currentId, 'word:new arrival')
  assert.equal(study.total, 2)
  assert.equal(study.completedWordCount, null)
  assert.equal(study.stamps.length, 1)
  assert.equal(study.canRewind, false)
  decide(study, 'dope', 14)
  assert.equal(study.currentId, sample.id)
})

test('retains all completion dates and starts new Prestiges beyond the displayed twenty stamps', () => {
  const ids = [sample.id]
  const firstCompletion = Date.UTC(2026, 0, 1)
  const day = 24 * 60 * 60 * 1000
  let study = new StudySession(ids, firstCompletion - 1)

  for (let index = 0; index < 22; index++) {
    const completion = firstCompletion + index * day
    assert.equal(study.currentId, sample.id)
    decide(study, 'dope', completion)
    assert.equal(study.stamps.length, index + 1)
    if (index === 19) study = StudySession.restore(JSON.parse(JSON.stringify(study.snapshot())))
    assert.equal(study.startNextPrestige(ids, completion + 1), true)
  }

  assert.deepEqual(study.stamps, Array.from({ length: 22 }, (_, index) => ({
    completedAt: firstCompletion + index * day,
    wordCount: 1,
  })))
  assert.equal(study.currentId, sample.id)
})

test('preserves imported words when the completion decision is rewound', () => {
  const vocabulary = new MemoryVocabulary([sample])
  const study = new StudySession(vocabulary.ids(), 10)
  decide(study, 'dope', 11)
  study.addNewIds(importRows(vocabulary, [legacy('new arrival'), legacy(' New  ARRIVAL ')]), 12)
  assert.equal(study.rewind(), true)
  assert.equal(study.stamps.length, 0)
  assert.equal(study.completedWordCount, null)
  assert.equal(study.matchedCount, 0)
  assert.equal(study.total, 2)
  assert.equal(study.currentId, sample.id)
  decide(study, 'dope', 13)
  assert.equal(study.currentId, 'word:new arrival')
  decide(study, 'dope', 14)
  assert.deepEqual(study.stamps, [{ completedAt: 14, wordCount: 2 }])
})

test('orders unseen cards before the oldest-seen cards and excludes Dope during this Prestige', () => {
  const order = orderStudyIds(['new-1', 'latest', 'new-2', 'oldest', 'middle'], new Map([
    ['middle', 20], ['oldest', 10], ['latest', 30],
  ]))
  assert.deepEqual(new Set(order.slice(0, 2)), new Set(['new-1', 'new-2']))
  assert.deepEqual(order.slice(2), ['oldest', 'middle', 'latest'])
  const study = new StudySession(['first', 'second', 'third'], 10)
  decide(study, 'nope', 11)
  decide(study, 'dope', 12)
  decide(study, 'nope', 13)
  assert.equal(study.currentId, 'first')
  decide(study, 'dope', 14)
  assert.equal(study.currentId, 'third')
  decide(study, 'dope', 15)
  assert.equal(study.completedWordCount, 3)
})

test('rejects a stale decision even if one Nope immediately repeats the same card', () => {
  const study = new StudySession([sample.id], 10)
  const turn = study.turn
  assert.equal(study.decide(turn, 'nope', 11), true)
  assert.equal(study.currentId, sample.id)
  assert.equal(study.round, 2)
  assert.equal(study.decide(turn, 'dope', 12), false)
  assert.equal(study.matchedCount, 0)
  assert.equal(study.rewind(), true)
  assert.equal(study.decide(turn, 'dope', 13), false)
  assert.equal(study.round, 1)
})

test('accepts 1,000 new words during study and Rewind retains both imports and the active progress', () => {
  const vocabulary = new MemoryVocabulary(sampleWords)
  const study = new StudySession(vocabulary.ids(), 10)
  const first = study.currentId
  decide(study, 'dope', 11)
  const second = study.currentId
  const added = importRows(vocabulary, Array.from({ length: 1000 }, (_, index) => legacy(`new fixture ${index}`)))
  study.addNewIds(added, 12)
  assert.equal(study.currentId, second)
  assert.equal(study.matchedCount, 1)
  assert.equal(study.total, 1005)
  assert.equal(study.rewind(), true)
  assert.equal(study.currentId, first)
  assert.equal(study.total, 1005)
  decide(study, 'dope', 13)
  const encountered = new Set()
  for (let index = 0; index < 1000; index++) {
    encountered.add(study.currentId)
    decide(study, 'dope', index + 14)
  }
  assert.equal(study.currentId, second)
  assert.deepEqual(encountered, new Set(added))
  assert.equal(study.matchedCount, 1001)
})

test('skips a normal duplicate of a Dope word and preserves its original meaning', () => {
  const vocabulary = new MemoryVocabulary(sampleWords)
  const study = new StudySession(vocabulary.ids(), 10)
  decide(study, 'dope', 11)
  const duplicate = { ...legacy(' ＭＩＴＩＧＡＴＥ '), meaning: 'This should be skipped' }
  const preview = previewJsonl(jsonl([duplicate]), vocabulary)
  assert.equal(preview.duplicates, 1)
  assert.deepEqual(vocabulary.apply(preview.changes), [])
  assert.equal(vocabulary.get(sample.id)?.senses[0]?.meaning, sense.meaning)
  assert.equal(study.matchedCount, 1)
})

test('explicit updates preserve stable IDs and the updated card is shown after Rewind', () => {
  const vocabulary = new MemoryVocabulary(sampleWords)
  const study = new StudySession(vocabulary.ids(), 10)
  decide(study, 'dope', 11)
  const update = { operation: 'UPDATE', id: sample.id, senses: [{ senseKey: sense.senseKey, meaning: '和らげる', example: 'Trees mitigate urban heat.' }] }
  const preview = previewJsonl(jsonl([update]), vocabulary)
  assert.equal(preview.updated, 1)
  assert.deepEqual(preview.errors, [])
  assert.deepEqual(vocabulary.apply(preview.changes), [])
  assert.equal(study.matchedCount, 1)
  assert.equal(study.total, 5)
  assert.equal(study.rewind(), true)
  assert.equal(study.currentId, sample.id)
  const updated = vocabulary.get(sample.id)
  assert.equal(updated?.id, sample.id)
  assert.deepEqual(updated?.senses, [{ ...sense, meaning: '和らげる', example: 'Trees mitigate urban heat.' }])
  decide(study, 'nope', 12)
  assert.equal(study.matchedCount, 0)
})

test('merges successive keyed patches without replacing other senses', () => {
  const vocabulary = new MemoryVocabulary()
  importRows(vocabulary, [{
    ...legacy('fall back'),
    id: 'phrase-fb',
    senses: [sense, { ...sense, senseKey: 'retreat', meaning: '後退する' }],
  }])
  const preview = previewJsonl(jsonl([
    { operation: 'UPDATE', word: 'fall back', senses: [{ senseKey: 'retreat', example: 'We fell back behind the hill.' }] },
    { operation: 'UPDATE', word: 'fall back', senses: [{ senseKey: 'retreat', translation: '私たちは丘の後ろまで下がった。' }] },
    { operation: 'UPDATE', id: 'phrase-fb', sources: ['Source A', 'Source B'], cefr: 'B2' },
  ]), vocabulary)
  assert.deepEqual(preview.errors, [])
  assert.equal(preview.updated, 1)
  vocabulary.apply(preview.changes)
  const stored = vocabulary.get('phrase-fb')
  assert.equal(stored?.cefr, 'B2')
  assert.deepEqual(stored?.sources, ['Source A', 'Source B'])
  assert.deepEqual(stored?.senses[0], sense)
  assert.match(stored?.senses[1]?.example ?? '', /fell back/)
  assert.equal(stored?.senses[1]?.translation, '私たちは丘の後ろまで下がった。')
})

test('rejects incorrect target identity, ID collisions and ambiguous sense patches with line numbers', () => {
  const vocabulary = new MemoryVocabulary([sample])
  importRows(vocabulary, [{
    ...legacy('fall back'),
    senses: [sense, { ...sense, senseKey: 'retreat', meaning: '後退する' }],
  }])
  const preview = previewJsonl(jsonl([
    { operation: 'UPDATE', id: 'missing', word: sample.word },
    { ...legacy('different'), id: sample.id },
    { operation: 'UPDATE', id: sample.id, word: 'different' },
    { operation: 'UPDATE', word: 'fall back', senses: [{ meaning: '曖昧' }] },
  ]), vocabulary)
  assert.deepEqual(preview.errors.map(error => error.line), [1, 2, 3, 4])
  assert.equal(preview.changes.length, 0)
})
