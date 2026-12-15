// The system prompts the web app sends to the model, each with what one request of that task may
// ask for. The sites' relay (infra/appservice/claudeRelay.mjs) passes on only requests with one of
// these prompts and within its limits: the prompts' SHA-256 hashes and limits are in
// infra/appservice/claude-prompts.json, written by scripts/relay-prompts.ts and checked against this
// list by tests/claudeRelay.test.ts. A new prompt, a change to one, or a change to a limit needs the
// file written again, and the App Service deployed before the other sites, before the relay passes
// it on.
//
// Each task's limits on output and on text sent are SITE_TASKS in claude.ts, which the app's
// requests also keep to.

import { CONNECTION_TEST_SYSTEM, SITE_TASKS, type AiEffort, type SiteTask } from './claude';
import { TABLE_SYSTEM } from './anchorTable';
import { IMAGE_SYSTEM, TILES } from './second';
import { ASK_SYSTEM, DRAFT_SYSTEM, FIND_MANY_SYSTEM, FIND_SYSTEM } from './tasks';

export interface SitePrompt {
  task: SiteTask;
  system: string;
  /** max_tokens a request may ask for */
  maxOutputTokens: number;
  /** characters of text a request may send, the system prompt included */
  maxInputChars: number;
  /** images a request may send */
  maxImages: number;
  /** the efforts the site's connection runs the task at; more needs a person's own key */
  efforts: AiEffort[];
}

/** The efforts the site's own connection allows: its budget is shared by every visitor. */
export const SITE_EFFORTS: AiEffort[] = ['low', 'medium', 'high'];

const site = (task: SiteTask, system: string, maxImages = 0, efforts: AiEffort[] = SITE_EFFORTS): SitePrompt => ({
  task,
  system,
  maxOutputTokens: SITE_TASKS[task].outputTokens,
  maxInputChars: SITE_TASKS[task].inputChars,
  maxImages,
  efforts,
});

export const SITE_PROMPTS: readonly SitePrompt[] = [
  site('ask', ASK_SYSTEM),
  site('find', FIND_SYSTEM),
  site('find-many', FIND_MANY_SYSTEM),
  site('draft', DRAFT_SYSTEM),
  site('image', IMAGE_SYSTEM, TILES),
  site('table', TABLE_SYSTEM, TILES),
  site('connection-test', CONNECTION_TEST_SYSTEM, 0, ['low']),
];
