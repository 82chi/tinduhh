import { normalizeWord, type ExampleType, type Sense, type VocabularyWord } from './vocabulary'

export interface ImportPreview {
  words: VocabularyWord[]
  duplicates: number
  errors: { line: number, message: string }[]
}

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
  return value.trim()
}

function optionalText(value: unknown, label: string): string {
  if (value == null) return ''
  if (typeof value !== 'string') throw new Error(`${label} must be a string if provided.`)
  return value.trim()
}

function parseSense(value: unknown, label: string): Sense {
  const item = object(value, label)
  const field = (name: string) => `${label}.${name}`
  if (!Array.isArray(item.synonyms) || !item.synonyms.every(synonym => typeof synonym === 'string')) {
    throw new Error(`${field('synonyms')} must be an array of strings.`)
  }
  const exampleType = item.exampleType
  const exampleTypes: readonly unknown[] = ['verified_quote', 'inspired', 'original']
  if (exampleType !== undefined && !exampleTypes.includes(exampleType)) {
    throw new Error(`${field('exampleType')} must be verified_quote, inspired, or original.`)
  }
  return {
    synonyms: item.synonyms.map((synonym: string) => synonym.trim()).filter(Boolean),
    definition: optionalText(item.definition, field('definition')),
    meaning: requiredText(item.meaning, field('meaning')),
    example: requiredText(item.example, field('example')),
    translation: requiredText(item.translation, field('translation')),
    exampleSource: optionalText(item.exampleSource, field('exampleSource')) || null,
    ...(exampleType !== undefined ? { exampleType: exampleType as ExampleType } : {}),
  }
}

function parseWord(value: unknown): VocabularyWord {
  const item = object(value, 'Line')
  const word = requiredText(item.word, 'word')
  const normalizedWord = normalizeWord(word)
  if (!normalizedWord) {
    throw new Error('word is empty after normalization.')
  }
  let senses: Sense[]
  if ('senses' in item) {
    if (!Array.isArray(item.senses) || !item.senses.length) {
      throw new Error('senses must be a non-empty array.')
    }
    senses = item.senses.map((sense, index) => parseSense(sense, `senses[${index + 1}]`))
  } else {
    senses = [parseSense(item, 'Word')]
  }
  return {
    word,
    normalizedWord,
    pos: requiredText(item.pos, 'pos'),
    ipa: optionalText(item.ipa, 'ipa'),
    source: requiredText(item.source, 'source'),
    senses,
  }
}

export function previewJsonl(raw: string, existingKeys: Iterable<string>): ImportPreview {
  const lines = raw.replace(/^\uFEFF/u, '').split(/\r\n|\n|\r/u)
  const first = lines.findIndex(line => line.trim())
  const last = lines.findLastIndex(line => line.trim())
  const fenced = first < last && /^```(?:jsonl|json|ndjson|txt)?$/iu.test(lines[first]?.trim() ?? '')
    && lines[last]?.trim() === '```'
  const keys = new Set(existingKeys)
  const result: ImportPreview = { words: [], duplicates: 0, errors: [] }

  lines.forEach((line, index) => {
    if (!line.trim() || (fenced && (index === first || index === last))) return
    try {
      let value: unknown
      try {
        value = JSON.parse(line)
      } catch {
        throw new Error('Invalid JSON.')
      }
      const word = parseWord(value)
      if (keys.has(word.normalizedWord)) {
        result.duplicates++
      } else {
        keys.add(word.normalizedWord)
        result.words.push(word)
      }
    } catch (error) {
      result.errors.push({ line: index + 1, message: error instanceof Error ? error.message : 'Invalid word data.' })
    }
  })
  return result
}
