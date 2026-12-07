// Topics 3 of 3 of the hostile cases, in a file of their own so that CI runs it in parallel with
// the others. The lists are in hostile-topic-list.ts.

import { TOPIC_FILES } from './hostile-topic-list.ts'
import { defineTopicTests } from './hostile-topics.ts'

defineTopicTests(TOPIC_FILES[2] ?? [])
