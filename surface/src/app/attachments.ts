// Attachment intake: the rules a request's material must satisfy (the route's limits,
// surface/server/runtime.ts validateJobRequest). Each refusal says why, visibly.
export const REQUEST_LIMIT = 20000;
export const MATERIAL_TITLE_LIMIT = 300;
// The route accepts 1–20000 characters of text per file.
export const MATERIAL_TEXT_LIMIT = 20000;

export const ACCEPTED_EXTENSIONS = ['.csv', '.tsv', '.txt', '.md', '.json'] as const;

export interface MaterialInput {
  id: string;
  title: string;
  text: string;
}

export type AttachmentError = {message: string};

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/;

// Derives a material id from the file name under the route's pattern, unique within the
// request: disallowed characters become hyphens, a name that would not start with a letter
// or digit gains a `file-` prefix, and a collision gains -2, -3, …
export function materialIdFor(fileName: string, taken: ReadonlySet<string>): string {
  const base = fileName.split('/').at(-1) ?? fileName;
  const extension = base.includes('.') ? '.' + base.split('.').at(-1) : '';
  const stem = extension ? base.slice(0, base.length - extension.length) : base;
  let candidate = (stem.replace(/[^A-Za-z0-9._:-]/g, '-').slice(0, 160 - extension.length) + extension);
  if (!/^[A-Za-z0-9]/.test(candidate)) candidate = ('file-' + candidate).slice(0, 160);
  if (!ID_PATTERN.test(candidate)) candidate = ('file-' + Math.abs(hash(fileName)).toString(36)).slice(0, 160);
  let unique = candidate;
  for (let n = 2; taken.has(unique); n += 1) {
    const suffix = '-' + n;
    unique = candidate.slice(0, 160 - suffix.length) + suffix;
  }
  return unique;
}

const hash = (value: string): number => {
  let h = 0;
  for (let i = 0; i < value.length; i += 1) h = (h * 31 + value.charCodeAt(i)) | 0;
  return h;
};

const extensionOf = (fileName: string): string => {
  const name = fileName.split('/').at(-1) ?? fileName;
  const dot = name.lastIndexOf('.');
  return dot === -1 ? '' : name.slice(dot).toLowerCase();
};

// Reads a picked file into a request's material, or refuses it with the reason.
export async function readAttachment(
  file: File,
  existing: readonly MaterialInput[],
): Promise<{ok: true; material: MaterialInput} | {ok: false; error: AttachmentError}> {
  const title = file.name.split('/').at(-1) ?? file.name;
  if (!ACCEPTED_EXTENSIONS.includes(extensionOf(file.name) as (typeof ACCEPTED_EXTENSIONS)[number])) {
    return {ok: false, error: {message: 'Only CSV, TSV, TXT, MD and JSON files are accepted.'}};
  }
  if (existing.some((item) => item.title === title)) {
    return {ok: false, error: {message: 'A file named ' + title + ' is already attached.'}};
  }
  let text: string;
  try {
    text = await file.text();
  } catch {
    return {ok: false, error: {message: title + ' could not be read as text.'}};
  }
  if (text.length > MATERIAL_TEXT_LIMIT) {
    return {ok: false, error: {message: title + ' is ' + text.length.toLocaleString() + ' characters; the route accepts ' + MATERIAL_TEXT_LIMIT.toLocaleString() + '.'}};
  }
  if (!text.length) {
    return {ok: false, error: {message: title + ' is empty, and material must carry text.'}};
  }
  const id = materialIdFor(title, new Set(existing.map((item) => item.id)));
  return {ok: true, material: {id, title: title.slice(0, MATERIAL_TITLE_LIMIT), text}};
}
