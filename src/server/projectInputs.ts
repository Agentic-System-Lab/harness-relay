import { lstatSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isFolderAttachment, isInlineImage } from '../shared/types';
import { writeAttachmentsIn } from './attachments';
import { questionDir } from './cliSubModel';
import { projectInputsRoot } from './protect';
import type { Store } from './store';

/** Only the server writes this hierarchy. Refuse a replaced directory instead of following a link. */
function privateDirectory(path: string): void {
  try {
    mkdirSync(path, { mode: 0o700 });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST' || !lstatSync(path).isDirectory()) throw err;
  }
}

/** A previous server may have stopped before removing its copies. Keep the boundaries between
 * server generations: a surviving process may have mounted one by its existing inode. The files
 * directory of each previous generation includes its whole per-turn tree, now safe to discard. */
export function prepareProjectInputs(root = projectInputsRoot()): void {
  privateDirectory(root);
  const runs = join(root, 'runs');
  privateDirectory(runs);
  const pending = [runs];
  while (pending.length) {
    const node = pending.pop()!;
    for (const entry of readdirSync(node, { withFileTypes: true })) {
      const path = join(node, entry.name);
      if (!entry.isDirectory()) throw new Error(`Invalid project input directory: ${path}`);
      if (entry.name === '0' || entry.name === '1') pending.push(path);
      if (entry.name === 'files') rmSync(join(path, 'runs'), { recursive: true, force: true });
    }
  }
}

/** Numbered nodes of a binary tree: node 1 is the root, nodes 2 and 3 its children. Each node's
 * files have their own directory. The other branch and the parent's files at every fork, then both
 * children of this node, cover EVERY other reader, including slots that have never been allocated.
 * Native sandbox profiles need existing paths, so make these boundaries before launching the CLI. */
function projectInputSlot(root: string, slot: number): { files: string; denied: string[] } {
  if (!Number.isSafeInteger(slot) || slot < 1) throw new Error('Invalid project input slot');
  privateDirectory(root);
  let node = join(root, 'runs');
  privateDirectory(node);
  const denied: string[] = [];
  for (const bit of slot.toString(2).slice(1)) {
    denied.push(join(node, 'files'), join(node, bit === '0' ? '1' : '0'));
    node = join(node, bit);
    privateDirectory(node);
  }
  denied.push(join(node, '0'), join(node, '1'));
  for (const dir of denied) privateDirectory(dir);
  const files = join(node, 'files');
  privateDirectory(files);
  return { files, denied };
}

/** A server generation needs just one persistent number, allocated on its first authorized read.
 * Its per-turn directories can be retired together when the next server takes the data lock. */
export class ProjectInputReaders {
  private readonly generation: ReturnType<typeof projectInputSlot>;
  private lastSlot = 0;

  constructor(
    readonly root: string,
    generation: number,
  ) {
    this.generation = projectInputSlot(root, generation);
  }

  next(): ReturnType<typeof projectInputSlot> {
    const reader = projectInputSlot(this.generation.files, ++this.lastSlot);
    return { files: reader.files, denied: [...this.generation.denied, ...reader.denied] };
  }

  /**
   * Each member's own reader in each conversation (`memberReader()`), by conversation then member: made at its
   * first turn, kept until it leaves the team or the conversation goes (`forgetMemberReaders()`).
   */
  readonly members = new Map<string, Map<string, ReturnType<typeof projectInputSlot>>>();
}

/** What a turn's folder is made in, and the other readers' folders its run is kept from. */
export type InputReader = ReturnType<typeof projectInputSlot>;

const readersByStore = new WeakMap<Store, ProjectInputReaders>();

function readersOf(store: Store, root: string): ProjectInputReaders {
  let readers = readersByStore.get(store);
  if (readers?.root !== root) {
    readers = new ProjectInputReaders(root, store.nextProjectInputGeneration());
    readersByStore.set(store, readers);
  }
  return readers;
}

/**
 * A member's own reader in a conversation: the same at each of its turns and at each attempt of them (a repair's
 * too), so that the other readers' folders its run is kept from (`denied`) are the same from turn to turn, and a CLI
 * that resumes a session only under the sandbox it began in (Grok's profile, Muse's grant) resumes it. Kept until the
 * member leaves or the conversation goes (`forgetMemberReaders()`), or the server stops (a new generation). None when
 * its folders cannot be made: the run is then kept from every reader's (`protectedReads()`).
 */
export function memberReader(store: Store, convId: string, agentId: string, root = projectInputsRoot()): InputReader | undefined {
  try {
    const readers = readersOf(store, root);
    let members = readers.members.get(convId);
    if (!members) readers.members.set(convId, (members = new Map()));
    let own = members.get(agentId);
    if (!own) members.set(agentId, (own = readers.next()));
    return own;
  } catch (err) {
    console.warn("[inputs] could not make a member's reader:", (err as Error).message);
    return undefined;
  }
}

/** Forgets the readers of a conversation's members, but for those in `staying` (all of them when not given). */
export function forgetMemberReaders(store: Store, convId: string, staying?: ReadonlySet<string>): void {
  const members = readersByStore.get(store)?.members.get(convId);
  if (!members) return;
  for (const id of [...members.keys()]) if (!staying?.has(id)) members.delete(id);
  if (!members.size) readersByStore.get(store)?.members.delete(convId);
}

/** A run's own copies of the originals. Never start a CLI inside an uploaded folder or put an upload
 * in a working repository. Each upload has a generated parent, including two with the same name. */
export function projectInputs(store: Store, group: string | null, root = projectInputsRoot()) {
  return turnInputs(store, group, {}, root);
}

/**
 * A turn's own folder of files to read, which only the server writes: the copies of its project's files, when its
 * group has any, and `earlier`, the messages its session's summary stands for (`earlierMessages()`), as the chat has
 * them now, in a file of their own (`earlierPath`). None when there is neither. A new folder at each turn, made in its
 * `reader`'s (a member's own: `memberReader()`; a reader of its own when not given), which no other reader can read,
 * and removed whole when the turn ends (`remove()`, which never throws). Only the earlier messages: a folder or file
 * that cannot be made leaves them out (the summary still stands for them); the project's files cannot be left out.
 */
export function turnInputs(store: Store, group: string | null, o: { earlier?: string; reader?: InputReader }, root = projectInputsRoot()) {
  const project = Boolean(group && store.hasProjectFiles(group));
  if (!project && o.earlier === undefined) return;
  const leaveOut = (err: unknown) => {
    if (project) throw err;
    console.warn('[inputs] could not write the earlier messages:', (err as Error).message);
    return undefined;
  };
  let folder: { cwd: string; remove: () => void; denied: string[] };
  try {
    const reader = o.reader ?? readersOf(store, root).next();
    // Its reader's folder as the server made it, never a link put in its place.
    privateDirectory(reader.files);
    const made = questionDir(reader.files);
    const remove = () => {
      try {
        made.remove();
      } catch (err) {
        console.warn("[inputs] could not remove a turn's folder:", (err as Error).message);
      }
    };
    folder = { cwd: made.cwd, remove, denied: reader.denied };
  } catch (err) {
    return leaveOut(err);
  }
  try {
    const parts = project ? writeAttachmentsIn(folder.cwd, store.storedFileData('project', group!)) : [];
    const paths = parts.map((p) => ({ path: join(folder.cwd, p.id, p.name), part: p }));
    const images = paths.filter(({ part }) => isInlineImage(part.mimeType)).map(({ path, part }) => ({ path, mimeType: part.mimeType }));
    // JSON strings keep a name with line breaks or quotes from creating another entry.
    const manifest = paths.map(({ path, part }) =>
      JSON.stringify({ name: part.name, kind: isFolderAttachment(part) ? 'folder' : 'file', path }),
    );
    const prompt = project
      ? `\n\nThe user attached these files to the project's goal. Use them as source material. The paths are temporary for this turn. Refer to files by their names when communicating with other chats.\n${manifest.join('\n')}`
      : '';
    // Beside the uploads, whose folders are named by their ids: never one of theirs.
    let earlierPath: string | undefined;
    if (o.earlier !== undefined) {
      try {
        const path = join(folder.cwd, 'earlier-messages.txt');
        writeFileSync(path, o.earlier, { flag: 'wx', mode: 0o600 });
        earlierPath = path;
      } catch (err) {
        if (!project) throw err;
        console.warn('[inputs] could not write the earlier messages:', (err as Error).message);
      }
    }
    return { cwd: folder.cwd, remove: folder.remove, prompt, images, denied: folder.denied, ...(earlierPath ? { earlierPath } : {}) };
  } catch (err) {
    folder.remove();
    return leaveOut(err);
  }
}
