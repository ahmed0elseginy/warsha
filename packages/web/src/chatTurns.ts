import type { ThreadItemRecord } from '@warsha/contracts';
import type { TFunction } from 'i18next';
import { isErrorLine } from './engineErrors.js';

/** One turn of the agent, as the person reads it: what it did, folded, then what it said. */
export interface Turn {
  turnId: string;
  seq: number;
  at: string;
  endAt: string;
  texts: string[];
  notices: string[];
  calls: { callId: string; tool: string; input: string; ok: boolean | null }[];
}

export function turnsOf(items: ThreadItemRecord[]): Turn[] {
  const byId = new Map<string, Turn>();
  for (const record of items) {
    let turn = byId.get(record.turnId);
    if (!turn) {
      turn = { turnId: record.turnId, seq: record.seq, at: record.at, endAt: record.at, texts: [], notices: [], calls: [] };
      byId.set(record.turnId, turn);
    }
    turn.endAt = record.at;
    const { item } = record;
    if (item.kind === 'text') {
      if (isErrorLine(item.text, 'text')) continue;
      turn.texts.push(item.text);
    } else if (item.kind === 'notice') {
      if (!isErrorLine(item.text)) turn.notices.push(item.text);
    } else if (item.kind === 'tool_call') {
      turn.calls.push({ callId: item.callId, tool: item.tool, input: item.input, ok: null });
    } else if (item.kind === 'tool_result') {
      const call = turn.calls.find((c) => c.callId === item.callId);
      if (call) call.ok = item.ok;
    }
  }
  return [...byId.values()];
}

const READS = /^(Read|Glob|Grep|LS|NotebookRead|read|list|glob|grep)$/;
const COMMANDS = /^(Bash|bash|shell|exec|command_execution)$/;
const EDITS = /^(Edit|MultiEdit|Write|NotebookEdit|edit|write|patch|file_change)$/;

/** "Read 4 · Commands 2 · Edits 1": what a turn did, in one line. */
export function stepsLine(calls: Turn['calls'], t: TFunction): string {
  const reads = calls.filter((c) => READS.test(c.tool)).length;
  const commands = calls.filter((c) => COMMANDS.test(c.tool)).length;
  const edits = calls.filter((c) => EDITS.test(c.tool)).length;
  const other = calls.length - reads - commands - edits;
  return [
    reads ? t('chat.steps_read', { n: reads }) : '',
    commands ? t('chat.steps_run', { n: commands }) : '',
    edits ? t('chat.steps_edit', { n: edits }) : '',
    other ? t('chat.steps_tool', { n: other }) : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

