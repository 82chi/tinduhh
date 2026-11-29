import { legacySenseKey, normalizeWord, vocabularyId, type Sense, type VocabularyWord } from '../utils/vocabulary'

const samples: {
  word: string
  pos: string
  ipa: string
  source: string
  senses: Omit<Sense, 'senseKey' | 'pos'>[]
}[] = [
  {
    word: 'mitigate',
    pos: 'verb',
    ipa: '/ˈmɪtɪɡeɪt/',
    source: 'Past Exam',
    senses: [{
      synonyms: ['alleviate', 'lessen'],
      definition: 'To make something less severe.',
      meaning: '軽減する',
      example: 'We must mitigate the risks.',
      translation: 'リスクを軽減しなければならない。',
      exampleSource: null,
      exampleType: 'original',
    }],
  },
  {
    word: 'ubiquitous',
    pos: 'adjective',
    ipa: '/juːˈbɪkwɪtəs/',
    source: 'Pass-tan B',
    senses: [{
      synonyms: ['widespread', 'omnipresent'],
      definition: 'Present almost everywhere.',
      meaning: '遍在する・至るところにある',
      example: 'Smartphones have become ubiquitous.',
      translation: 'スマートフォンは至るところに普及した。',
      exampleSource: null,
      exampleType: 'original',
    }],
  },
  {
    word: 'formidable',
    pos: 'adjective',
    ipa: '/ˈfɔːrmɪdəbəl/',
    source: 'Pass-tan A',
    senses: [{
      synonyms: ['daunting', 'imposing'],
      definition: 'Inspiring respect or fear.',
      meaning: '手強い・恐るべき',
      example: 'The team faced a formidable opponent.',
      translation: 'チームは手強い相手と対峙した。',
      exampleSource: null,
      exampleType: 'original',
    }],
  },
  {
    word: 'resilient',
    pos: 'adjective',
    ipa: '/rɪˈzɪliənt/',
    source: 'Reading',
    senses: [{
      synonyms: ['robust', 'adaptable'],
      definition: 'Able to recover from difficulties.',
      meaning: '回復力のある',
      example: 'She remained resilient under pressure.',
      translation: '彼女は重圧の中でもくじけなかった。',
      exampleSource: null,
      exampleType: 'original',
    }],
  },
  {
    word: 'scrutinize',
    pos: 'verb',
    ipa: '/ˈskruːtənaɪz/',
    source: 'Past Exam',
    senses: [{
      synonyms: ['examine', 'inspect'],
      definition: 'To examine very carefully.',
      meaning: '精査する',
      example: 'We need to scrutinize the evidence.',
      translation: '証拠を精査する必要がある。',
      exampleSource: null,
      exampleType: 'original',
    }],
  },
]

export const sampleWords: VocabularyWord[] = samples.map(({ word, ipa, source, pos, senses }) => {
  const normalizedWord = normalizeWord(word)
  return {
    id: vocabularyId(normalizedWord),
    word,
    normalizedWord,
    ipa,
    cefr: null,
    sources: [source],
    senses: senses.map((sense, index) => ({ ...sense, senseKey: legacySenseKey(index), pos })),
  }
})

export const importSample = [
  {
    word: 'UBIQUITOUS',
    pos: 'adjective',
    source: 'Reading',
    synonyms: ['widespread'],
    definition: 'Present almost everywhere.',
    meaning: '遍在する',
    example: 'Computers are ubiquitous.',
    translation: 'コンピューターは至るところにある。',
  },
  {
    word: 'concede',
    pos: 'verb',
    ipa: '/kənˈsiːd/',
    source: 'Reading',
    senses: [
      {
        synonyms: ['admit', 'acknowledge'],
        definition: 'To admit that something is true.',
        meaning: '認める',
        example: 'He conceded that the plan had failed.',
        translation: '彼は計画が失敗したことを認めた。',
        exampleSource: null,
        exampleType: 'original',
      },
      {
        synonyms: ['yield', 'surrender'],
        definition: 'To give something up, often unwillingly.',
        meaning: '譲る',
        example: 'They conceded control of the project.',
        translation: '彼らはプロジェクトの主導権を譲った。',
        exampleSource: null,
        exampleType: 'original',
      },
    ],
  },
  {
    word: 'tenacious',
    pos: 'adjective',
    source: 'Listening',
    synonyms: ['persistent', 'determined'],
    definition: 'Holding firmly to a purpose.',
    meaning: '粘り強い',
    example: 'She was tenacious in pursuing her goal.',
    translation: '彼女は目標を粘り強く追い求めた。',
  },
].map(word => JSON.stringify(word)).join('\n')
