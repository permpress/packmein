// Topics file 1 of 3 of the hostile cases, in a file of its own so that CI runs it in parallel
// with the others. The topic lists are in hostile-topic-list.ts.
import { defineTopicTests } from './hostile-topics.ts'

defineTopicTests(import.meta.filename)
