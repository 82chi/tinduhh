export type ExampleType = 'verified_quote' | 'inspired' | 'original'
export type CefrLevel = 'A1' | 'A2' | 'B1' | 'B2' | 'C1' | 'C2'

export interface Sense {
  senseKey: string
  pos: string
  synonyms: readonly string[]
  definition: string
  meaning: string
  example: string
  translation: string
  exampleSource: string | null
  exampleType: ExampleType | null
}

export interface VocabularyWord {
  id: string
  word: string
  normalizedWord: string
  ipa: string
  cefr: CefrLevel | null
  sources: readonly string[]
  senses: readonly Sense[]
}

export interface VocabularyLookup {
  get(id: string): VocabularyWord | undefined
  getByNormalizedWord(normalizedWord: string): VocabularyWord | undefined
}

export interface VocabularyChange {
  operation: 'ADD' | 'UPDATE'
  word: VocabularyWord
}

export class MemoryVocabulary implements VocabularyLookup {
  #words = new Map<string, VocabularyWord>()
  #idsByWord = new Map<string, string>()

  constructor(words: readonly VocabularyWord[] = []) {
    this.apply(words.map(word => ({ operation: 'ADD', word })))
  }

  get(id: string): VocabularyWord | undefined {
    return this.#words.get(id)
  }

  getByNormalizedWord(normalizedWord: string): VocabularyWord | undefined {
    const id = this.#idsByWord.get(normalizedWord)
    return id === undefined ? undefined : this.get(id)
  }

  ids(): string[] {
    return [...this.#words.keys()]
  }

  apply(changes: readonly VocabularyChange[]): string[] {
    const writtenIds = new Set<string>()
    const newWords = new Set<string>()
    const addedIds: string[] = []
    for (const { operation, word } of changes) {
      if (writtenIds.has(word.id)) throw new Error('A batch can only apply one change per word ID.')
      writtenIds.add(word.id)
      const existing = this.get(word.id)
      if (operation === 'UPDATE') {
        if (existing?.normalizedWord !== word.normalizedWord) throw new Error('UPDATE must preserve the existing word identity.')
      } else {
        if (existing || this.#idsByWord.has(word.normalizedWord) || newWords.has(word.normalizedWord)) {
          throw new Error('ADD must use a new word and ID.')
        }
        newWords.add(word.normalizedWord)
        addedIds.push(word.id)
      }
    }
    for (const { word } of changes) {
      this.#words.set(word.id, word)
      this.#idsByWord.set(word.normalizedWord, word.id)
    }
    return addedIds
  }
}

export function normalizeWord(word: string): string {
  return word.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu, ' ')
}

export function vocabularyId(normalizedWord: string): string {
  return `word:${normalizedWord}`
}

export function legacySenseKey(index: number): string {
  return `sense-${index + 1}`
}
