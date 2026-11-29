import {
  legacySenseKey, normalizeWord, vocabularyId,
  type CefrLevel, type ExampleType, type Sense, type VocabularyChange, type VocabularyLookup, type VocabularyWord,
} from './vocabulary'

export interface ImportPreview {
  changes: VocabularyChange[]
  added: number
  updated: number
  duplicates: number
  errors: { line: number, message: string }[]
}

const exampleTypes: readonly unknown[] = ['verified_quote', 'inspired', 'original']
const senseFields = ['senseKey', 'pos', 'synonyms', 'definition', 'meaning', 'example', 'translation', 'exampleSource', 'exampleType']
const encoder = new TextEncoder()

function object(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be a JSON object.`)
  }
  return value as Record<string, unknown>
}

function requiredText(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${label} must be a non-empty string.`)
  }
  return optionalText(value, label)
}

function optionalText(value: unknown, label: string): string {
  if (value == null) return ''
  if (typeof value !== 'string') throw new Error(`${label} must be a string if provided.`)
  if (value.includes('\0')) throw new Error(`${label} contains an invalid NUL character.`)
  return value.trim()
}

function databaseKey(value: string, label: string): string {
  if (encoder.encode(value).length > 1024) throw new Error(`${label} exceeds 1,024 UTF-8 bytes.`)
  return value
}

function parseSense(item: Record<string, unknown>, label: string, key: string, defaultPos: unknown, previous?: Sense): Sense {
  const field = (name: string) => `${label}.${name}`
  const value = (name: keyof Sense) => name in item ? item[name] : previous?.[name]
  const synonyms = value('synonyms')
  if (!Array.isArray(synonyms) || !synonyms.every(synonym => typeof synonym === 'string')) {
    throw new Error(`${field('synonyms')} must be an array of strings.`)
  }
  const exampleType = value('exampleType')
  if (exampleType != null && !exampleTypes.includes(exampleType)) {
    throw new Error(`${field('exampleType')} must be verified_quote, inspired, or original.`)
  }
  return {
    senseKey: key,
    pos: requiredText('pos' in item ? item.pos : previous?.pos ?? defaultPos, field('pos')),
    synonyms: synonyms.map(synonym => optionalText(synonym, field('synonyms'))).filter(Boolean),
    definition: optionalText(value('definition'), field('definition')),
    meaning: requiredText(value('meaning'), field('meaning')),
    example: requiredText(value('example'), field('example')),
    translation: requiredText(value('translation'), field('translation')),
    exampleSource: optionalText(value('exampleSource'), field('exampleSource')) || null,
    exampleType: (exampleType ?? null) as ExampleType | null,
  }
}

function parseSenses(item: Record<string, unknown>, previous: readonly Sense[] = []): readonly Sense[] {
  if (previous.length && !('senses' in item) && !senseFields.some(field => field in item)) return previous
  const patches = 'senses' in item ? item.senses : [item]
  if (!Array.isArray(patches) || !patches.length) throw new Error('senses must be a non-empty array.')
  const senses = new Map(previous.map(sense => [sense.senseKey, sense]))
  const patchedKeys = new Set<string>()
  patches.forEach((value, index) => {
    const label = 'senses' in item ? `senses[${index + 1}]` : 'Word'
    const patch = object(value, label)
    const fallbackKey = previous.length
      ? (previous.length === 1 && patches.length === 1 ? previous[0]?.senseKey : undefined)
      : legacySenseKey(index)
    const key = databaseKey(requiredText('senseKey' in patch ? patch.senseKey : fallbackKey, `${label}.senseKey`), `${label}.senseKey`)
    if (patchedKeys.has(key)) throw new Error(`Duplicate senseKey: ${key}.`)
    patchedKeys.add(key)
    senses.set(key, parseSense(patch, label, key, item.pos, senses.get(key)))
  })
  return [...senses.values()]
}

function parseSources(item: Record<string, unknown>, previous: readonly string[] = []): readonly string[] {
  if (!('source' in item) && !('sources' in item) && previous.length) return previous
  const values = 'sources' in item ? item.sources : []
  if (!Array.isArray(values)) throw new Error('sources must be an array of strings.')
  const sources = values.map((value, index) => requiredText(value, `sources[${index + 1}]`))
  if ('source' in item) sources.unshift(requiredText(item.source, 'source'))
  if (!sources.length) throw new Error('Provide source or at least one entry in sources.')
  return [...new Set(sources)]
}

function parseCefr(value: unknown): CefrLevel | null {
  if (value === null || value === undefined) return null
  const level = requiredText(value, 'cefr').toUpperCase()
  if (!/^[ABC][12]$/u.test(level)) throw new Error('cefr must be A1, A2, B1, B2, C1, or C2.')
  return level as CefrLevel
}

function parseWord(item: Record<string, unknown>, previous?: VocabularyWord): VocabularyWord {
  const word = requiredText('word' in item ? item.word : previous?.word, 'word')
  const normalizedWord = databaseKey(normalizeWord(word), 'normalized word')
  if (!normalizedWord) throw new Error('word is empty after normalization.')
  if (previous && normalizedWord !== previous.normalizedWord) {
    throw new Error('UPDATE cannot change the normalized word.')
  }
  return {
    id: previous?.id ?? databaseKey('id' in item ? requiredText(item.id, 'id') : vocabularyId(normalizedWord), 'id'),
    word,
    normalizedWord,
    ipa: 'ipa' in item ? optionalText(item.ipa, 'ipa') : previous?.ipa ?? '',
    cefr: 'cefr' in item ? parseCefr(item.cefr) : previous?.cefr ?? null,
    sources: parseSources(item, previous?.sources),
    senses: parseSenses(item, previous?.senses),
  }
}

export function importLookupKeys(raw: string) {
  const ids = new Set<string>()
  const words = new Set<string>()
  for (const line of raw.replace(/^\uFEFF/u, '').split(/\r\n|\n|\r/u)) {
    if (!line.trim()) continue
    try {
      const item: unknown = JSON.parse(line)
      if (!item || typeof item !== 'object') continue
      if ('id' in item && typeof item.id === 'string' && !item.id.includes('\0')) ids.add(item.id.trim())
      if ('word' in item && typeof item.word === 'string' && !item.word.includes('\0')) {
        const key = normalizeWord(item.word)
        words.add(key)
        ids.add(vocabularyId(key))
      }
    } catch {
      // The line validator reports parsing errors with physical line numbers.
    }
  }
  return { ids: [...ids], words: [...words] }
}

function selectUpdateTarget(item: Record<string, unknown>, vocabulary: VocabularyLookup): VocabularyWord {
  const target = 'id' in item
    ? vocabulary.get(requiredText(item.id, 'id'))
    : vocabulary.getByNormalizedWord(normalizeWord(requiredText(item.word, 'word')))
  if (!target) throw new Error('UPDATE target does not exist. Check id or word.')
  return target
}

export function previewJsonl(raw: string, existing: VocabularyLookup): ImportPreview {
  const lines = raw.replace(/^\uFEFF/u, '').split(/\r\n|\n|\r/u)
  const first = lines.findIndex(line => line.trim())
  const last = lines.findLastIndex(line => line.trim())
  const fenced = first < last && /^```(?:jsonl|json|ndjson|txt)?$/iu.test(lines[first]?.trim() ?? '')
    && lines[last]?.trim() === '```'
  const planned = new Map<string, VocabularyChange>()
  const stagedIds = new Map<string, string>()
  const vocabulary: VocabularyLookup = {
    get: id => planned.get(id)?.word ?? existing.get(id),
    getByNormalizedWord: (word) => {
      const id = stagedIds.get(word)
      return id === undefined ? existing.getByNormalizedWord(word) : planned.get(id)?.word
    },
  }
  const result: ImportPreview = { changes: [], added: 0, updated: 0, duplicates: 0, errors: [] }

  lines.forEach((line, index) => {
    if (!line.trim() || (fenced && (index === first || index === last))) return
    try {
      let value: unknown
      try {
        value = JSON.parse(line)
      } catch {
        throw new Error('Invalid JSON.')
      }
      const item = object(value, 'Line')
      const operation = 'operation' in item ? requiredText(item.operation, 'operation').toUpperCase() : 'ADD'
      if (operation === 'UPDATE') {
        const previous = selectUpdateTarget(item, vocabulary)
        const word = parseWord(item, previous)
        stagedIds.set(word.normalizedWord, word.id)
        planned.set(word.id, { operation: planned.get(word.id)?.operation ?? 'UPDATE', word })
      } else if (operation === 'ADD') {
        const word = parseWord(item)
        if (vocabulary.getByNormalizedWord(word.normalizedWord)) {
          result.duplicates++
          return
        }
        if (vocabulary.get(word.id)) throw new Error('ID already belongs to a different word.')
        stagedIds.set(word.normalizedWord, word.id)
        planned.set(word.id, { operation, word })
      } else {
        throw new Error('operation must be ADD or UPDATE.')
      }
    } catch (error) {
      result.errors.push({ line: index + 1, message: error instanceof Error ? error.message : 'Invalid word data.' })
    }
  })
  for (const change of planned.values()) {
    result.changes.push(change)
    if (change.operation === 'ADD') result.added++
    else result.updated++
  }
  return result
}
