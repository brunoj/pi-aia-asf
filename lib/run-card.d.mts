export const CARD_CEILING_BYTES: number;
export interface RunCardInput {
  phase?: string;
  scale?: string;
  workType?: string;
  objective?: string;
  openDod?: string[];
  nextStep?: string;
  remedy?: string;
  filesTouched?: string[];
  sourceExcluded?: string[];
  ticketId?: string;
  auto?: boolean;
  steers?: number;
  /** Standards ASF pointed at this run, split into read and still-unread. */
  standards?: { read?: string[]; unread?: string[] };
}
export function renderRunCard(o?: RunCardInput): { text: string; bytes: number; over: boolean };
export function cardSummary(o?: RunCardInput): string;
