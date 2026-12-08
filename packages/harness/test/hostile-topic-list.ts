// The hostile cases grouped by topic, and which test file runs which topics. `hostile.test.ts`
// fails when a topic is in no file or in two, so that a new topic cannot go unrun.
import { CASES, type HostileCase } from './hostile-cases.ts'
import { BYPASSES, FORGERIES, PAGE_HEADS, RESOURCES } from './hostile-cases-resources.ts'
import { OTHERS, STYLES } from './hostile-cases-style.ts'

const ALL_CASES: HostileCase[] = [
  ...CASES,
  ...STYLES,
  ...OTHERS,
  ...BYPASSES,
  ...FORGERIES,
  ...RESOURCES,
  ...PAGE_HEADS,
]

/** E2 and E8 count their cases by topic; a topic may hold more, never fewer. */
export const MINIMUM_PER_TOPIC: Record<string, number> = {
  'invalid nesting': 11,
  'markup breakouts': 12,
  'text and comment breakouts': 6,
  'page templates': 3,
  'text that changes in a file': 2,
  'foreign look-alikes': 5,
  'attribute names': 7,
  'nested srcdoc frames': 4,
  'declarative shadow roots': 3,
  'form clobbering': 2,
  style: 8,
  'forged tokens': 13,
  'E4 bypass inputs as page content': 2,
}

export const topics = Map.groupBy(ALL_CASES, (hostile) => hostile.topic)

/**
 * The topics of `hostile-topics-1.test.ts` to `-3`. Each file takes about 150 seconds alone on a CI
 * runner, so that no file is slower than the other heavy files and the Node shards can balance.
 * A topic that is in no list runs in no file.
 */
export const TOPIC_FILES: string[][] = [
  ['resources', 'markup breakouts', 'style', 'form clobbering'],
  [
    'foreign look-alikes',
    'invalid nesting',
    'other E2 cases',
    'page templates',
    'E4 bypass inputs as page content',
  ],
  [
    'attribute names',
    'forged tokens',
    'text and comment breakouts',
    'nested srcdoc frames',
    'declarative shadow roots',
    'text that changes in a file',
    'page head and body',
    'address secrets',
    'form secrets',
  ],
]
