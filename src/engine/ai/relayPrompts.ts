// The system prompts the web app sends to the model. The sites' relay
// (infra/appservice/claudeRelay.mjs) passes on only requests with one of these: their SHA-256 hashes
// are in infra/appservice/claude-prompts.json, written by scripts/relay-prompts.ts and checked
// against this list by tests/claudeRelay.test.ts. A new prompt, or a change to one, needs the file
// written again before the relay passes it on.

import { CONNECTION_TEST_SYSTEM } from './claude';
import { IMAGE_SYSTEM } from './second';
import { ASK_SYSTEM, DRAFT_SYSTEM, FIND_MANY_SYSTEM, FIND_SYSTEM } from './tasks';

export const SITE_PROMPTS: readonly string[] = [ASK_SYSTEM, FIND_SYSTEM, FIND_MANY_SYSTEM, DRAFT_SYSTEM, IMAGE_SYSTEM, CONNECTION_TEST_SYSTEM];
