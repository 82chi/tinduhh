export type ExampleType = 'verified_quote' | 'inspired' | 'original'

export interface Sense {
  synonyms: string[]
  definition: string
  meaning: string
  example: string
  translation: string
  exampleSource: string | null
  exampleType?: ExampleType
}

export interface VocabularyWord {
  word: string
  normalizedWord: string
  pos: string
  ipa: string
  source: string
  senses: Sense[]
}

export function normalizeWord(word: string): string {
  return word.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu, ' ')
}
