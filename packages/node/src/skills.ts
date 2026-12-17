import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

/** Where a project keeps its skills, one folder each with a SKILL.md in it. */
export const PROJECT_SKILLS = join('.warsha', 'skills');
/** The most skills read from one project. */
export const MAX_PROJECT_SKILLS = 50;
/** The most of one SKILL.md that is read. */
export const MAX_SKILL_BYTES = 64 * 1024;
const FOLDER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export interface ParsedSkill {
  name: string;
  description: string;
  body: string;
}

/**
 * Reads a SKILL.md: an optional front matter between `---` lines with `name:` and
 * `description:`, then the instructions. Without a name the folder's is used; without a
 * description, the first line of the instructions.
 */
export function parseSkill(text: string, folder: string): ParsedSkill {
  let body = text.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n');
  const fields: Record<string, string> = {};
  const front = /^---\n([\s\S]*?)\n---\n?/.exec(body);
  if (front) {
    for (const line of (front[1] ?? '').split('\n')) {
      const field = /^([A-Za-z_-]+):\s*(.*)$/.exec(line);
      if (field?.[1] && field[2] !== undefined) fields[field[1].toLowerCase()] = field[2].trim().replace(/^(["'])(.*)\1$/, '$2');
    }
    body = body.slice(front[0].length);
  }
  const firstLine = body.split('\n').find((line) => line.trim() !== '')?.replace(/^#+\s*/, '').trim() ?? '';
  return {
    name: (fields.name || folder).slice(0, 80),
    description: (fields.description || firstLine).slice(0, 400),
    body: body.trim(),
  };
}

export interface ProjectSkill extends ParsedSkill {
  folder: string;
  /** The SKILL.md, as a path the agent can read. */
  file: string;
  truncated: boolean;
}

/** Reads one regular file, never through a link, up to `max` bytes. */
function readPlain(path: string, max: number): { text: string; truncated: boolean } | null {
  // Windows has no O_NOFOLLOW, so the path is checked with lstat first, and the file opened is
  // checked to be the one lstat saw, so a link swapped in between is not read either.
  let seen: ReturnType<typeof lstatSync>;
  let fd: number;
  try {
    seen = lstatSync(path);
    if (!seen.isFile()) return null;
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  } catch {
    return null;
  }
  try {
    const found = fstatSync(fd);
    if (!found.isFile() || found.dev !== seen.dev || found.ino !== seen.ino) return null;
    const length = Math.min(found.size, max);
    const buffer = Buffer.alloc(length);
    const got = readSync(fd, buffer, 0, length, 0);
    return { text: buffer.subarray(0, got).toString('utf8'), truncated: found.size > max };
  } finally {
    closeSync(fd);
  }
}

/**
 * The skills of one folder (the project's, or a task's copy). A skill folder that is a link,
 * or whose SKILL.md is a link or sits outside the folder once resolved, is passed over and
 * said so: a link could lead an agent to read something the owner never chose.
 */
export function readProjectSkills(root: string): { skills: ProjectSkill[]; problems: string[] } {
  const base = join(root, PROJECT_SKILLS);
  const skills: ProjectSkill[] = [];
  const problems: string[] = [];
  let entries;
  try {
    const found = lstatSync(base);
    if (!found.isDirectory()) return { skills, problems: found.isSymbolicLink() ? [`${PROJECT_SKILLS} is a link, so it is not read.`] : [] };
    const real = realpathSync(base);
    const inside = relative(realpathSync(root), real);
    if (inside.startsWith('..') || inside.split(sep)[0] === '..') return { skills, problems: [`${PROJECT_SKILLS} leads outside the project, so it is not read.`] };
    entries = readdirSync(base, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  } catch {
    return { skills, problems };
  }
  for (const entry of entries) {
    if (skills.length >= MAX_PROJECT_SKILLS) {
      problems.push(`Only the first ${MAX_PROJECT_SKILLS} skills are read.`);
      break;
    }
    if (entry.isSymbolicLink()) {
      problems.push(`${entry.name} is a link, so it is not read.`);
      continue;
    }
    if (!entry.isDirectory()) continue;
    if (!FOLDER.test(entry.name)) {
      problems.push(`${entry.name}: a skill folder's name uses only letters, digits, dots, dashes and underscores.`);
      continue;
    }
    const file = join(base, entry.name, 'SKILL.md');
    const read = readPlain(file, MAX_SKILL_BYTES);
    if (!read) {
      problems.push(`${entry.name} has no SKILL.md, or it is a link.`);
      continue;
    }
    if (read.text.includes('\0')) {
      problems.push(`${entry.name}/SKILL.md is not a text file.`);
      continue;
    }
    const parsed = parseSkill(read.text, entry.name);
    if (parsed.body === '') {
      problems.push(`${entry.name}/SKILL.md is empty.`);
      continue;
    }
    skills.push({ folder: entry.name, file, truncated: read.truncated, ...parsed });
  }
  return { skills, problems };
}

/** A skill as one turn gets it: what it is for, and the file to read. */
export interface TurnSkill {
  name: string;
  description: string;
  file: string;
}

const slug = (name: string, index: number): string => `${String(index + 1).padStart(2, '0')}-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'skill'}`;

/**
 * Writes one turn's skills into a folder of the node's, replacing what an earlier turn left
 * there, and gives each its file. The folder must be one the turn cannot write (the runtime
 * shows it read-only inside the sandbox), so nothing can be swapped in while it is written.
 * Each engine loads skills its own way; this way every engine gets the same ones.
 */
export function writeTurnSkills(dir: string, skills: ParsedSkill[]): TurnSkill[] {
  rmSync(dir, { recursive: true, force: true });
  if (skills.length === 0) return [];
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return skills.map((skill, index) => {
    const folder = join(dir, slug(skill.name, index));
    mkdirSync(folder, { mode: 0o700 });
    const file = join(folder, 'SKILL.md');
    writeFileSync(file, `# ${skill.name}\n\n${skill.description ? `${skill.description}\n\n` : ''}${skill.body}\n`, { mode: 0o600 });
    return { name: skill.name, description: skill.description, file };
  });
}

/** The part of an agent's standing instructions that lists its skills. */
export function skillsBlock(skills: TurnSkill[]): string | null {
  if (skills.length === 0) return null;
  return [
    'Skills the owner gave you. Each is a file of instructions. When a task matches what a skill is for, read its file with your file tools before you start, and follow it:',
    ...skills.map((s) => `- ${s.name}${s.description ? `: ${s.description}` : ''} (${s.file})`),
  ].join('\n');
}
