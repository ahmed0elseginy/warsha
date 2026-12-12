import type { NoteView, ProjectState } from '@warsha/contracts';

/** How much of the prompt notes may take. Past it, agents are told to search. */
export const PROMPT_BUDGET = 12_000;

function author(note: NoteView, state: ProjectState): string {
  if (note.by.kind === 'human') return 'the owner';
  if (note.by.kind === 'node') return 'the workshop';
  const id = note.by.agentId;
  return state.agents.find((a) => a.id === id)?.name ?? 'an agent';
}

function taskKey(note: NoteView, state: ProjectState): string | null {
  return note.taskId === null ? null : (state.tasks.find((t) => t.id === note.taskId)?.key ?? null);
}

function entry(note: NoteView, state: ProjectState): string {
  const from = taskKey(note, state);
  const head = `${note.key} · ${note.title} (${note.kind === 'rule' ? 'rule from the owner' : `learned by ${author(note, state)}${from ? ` on ${from}` : ''}`})`;
  return note.body ? `${head}\n${note.body}` : head;
}

/**
 * The project's memory as an agent gets it at the start of a turn (plan 3.9): every rule,
 * then what agents learned, newest first, as far as the budget goes. Forgotten notes are
 * left out, so forgetting one stops its use from the next turn. Null when there are none.
 */
export function memoryForPrompt(state: ProjectState, budget = PROMPT_BUDGET): string | null {
  const live = state.notes.filter((n) => !n.forgotten);
  if (live.length === 0) return null;
  const rules = live.filter((n) => n.kind === 'rule');
  const learned = live.filter((n) => n.kind === 'learned').reverse();
  const parts: string[] = [];
  let used = 0;
  let left = 0;
  for (const note of [...rules, ...learned]) {
    const text = entry(note, state);
    if (used + text.length > budget) {
      left += 1;
      continue;
    }
    parts.push(text);
    used += text.length;
  }
  const lines = [
    'Memory of this project. Rules from the owner always apply. Notes learned by agents were true when written; if one turns out wrong, tell the owner.',
    parts.join('\n\n'),
  ];
  if (left > 0) lines.push(`${left} more ${left === 1 ? 'note does' : 'notes do'} not fit here. Use search_memory to find them.`);
  lines.push('When a note changes what you do, call note_used with its key and one line on how. When you learn something the next agent should know about this project, save it with remember.');
  return lines.join('\n\n');
}

/** Every note as one markdown file. Forgotten notes come last, in their own section. */
export function memoryMarkdown(state: ProjectState, projectName: string, at: string): string {
  const section = (title: string, notes: NoteView[]): string[] => {
    if (notes.length === 0) return [];
    const out = [`## ${title}`, ''];
    for (const note of notes) {
      const from = taskKey(note, state);
      out.push(`### ${note.key} · ${note.title}`, '');
      const meta = [
        note.kind === 'rule' ? 'Rule from the owner' : `Learned by ${author(note, state)}`,
        from ? `on ${from}` : null,
        `written ${note.createdAt.slice(0, 10)}`,
        note.editedAt ? `edited ${note.editedAt.slice(0, 10)}` : null,
        `used ${note.useCount} ${note.useCount === 1 ? 'time' : 'times'}`,
      ].filter((x) => x !== null);
      out.push(`_${meta.join(' · ')}_`, '');
      if (note.body) out.push(note.body, '');
    }
    return out;
  };
  const live = state.notes.filter((n) => !n.forgotten);
  return [
    `# Memory of ${projectName}`,
    '',
    `_Exported from Warsha on ${at.slice(0, 10)}._`,
    '',
    ...section('Rules from the owner', live.filter((n) => n.kind === 'rule')),
    ...section('Learned by agents', live.filter((n) => n.kind === 'learned')),
    ...section('Forgotten', state.notes.filter((n) => n.forgotten)),
  ]
    .join('\n')
    .trimEnd()
    .concat('\n');
}

/** A file name for the export, from the project's name. */
export function exportFileName(projectName: string): string {
  const slug = projectName
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return `${slug || 'project'}-memory.md`;
}
