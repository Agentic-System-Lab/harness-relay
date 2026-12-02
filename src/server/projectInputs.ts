import { join } from 'node:path';
import { isFolderAttachment, isInlineImage } from '../shared/types';
import { writeAttachmentsIn } from './attachments';
import { questionDir } from './cliSubModel';
import type { Store } from './store';

/** A run's own copies of the originals. Never start a CLI inside an uploaded folder or put an upload
 * in a working repository. Each upload has a generated parent, including two with the same name. */
export function projectInputs(store: Store, group: string | null, tmp: string) {
  if (!group || !store.hasProjectFiles(group)) return;
  const own = questionDir(tmp);
  try {
    const parts = writeAttachmentsIn(own.cwd, store.storedFileData('project', group));
    const paths = parts.map((p) => ({ path: join(own.cwd, p.id, p.name), part: p }));
    const images = paths.filter(({ part }) => isInlineImage(part.mimeType)).map(({ path, part }) => ({ path, mimeType: part.mimeType }));
    // JSON strings keep a name with line breaks or quotes from creating another entry.
    const manifest = paths.map(({ path, part }) =>
      JSON.stringify({ name: part.name, kind: isFolderAttachment(part) ? 'folder' : 'file', path }),
    );
    const prompt = `\n\nThe user attached these files to the project's goal. Use them as source material. The paths are temporary for this turn. Refer to files by their names when communicating with other chats.\n${manifest.join('\n')}`;
    return { ...own, prompt, images };
  } catch (err) {
    own.remove();
    throw err;
  }
}
