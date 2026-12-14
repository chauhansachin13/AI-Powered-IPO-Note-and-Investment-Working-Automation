// Types of the parts of accuracy-gate.mjs the tests use.

export interface HoldoutRow {
  gold: number;
  correct: number;
  wrongReliable: number;
  wrongFlagged?: number;
  disagree?: number;
  missing?: number;
  flaggedRight?: number;
  flaggedWrong?: number;
  sectionsPct?: number;
  calcsComputed?: number;
  criticalMissing?: number;
}

export function parseHoldout(text: string): Record<string, HoldoutRow>;
export function compareHoldout(now: Record<string, HoldoutRow>, base: Record<string, HoldoutRow> | undefined, acceptLower: boolean, sink?: { problems: string[]; lowered: string[] }): void;
