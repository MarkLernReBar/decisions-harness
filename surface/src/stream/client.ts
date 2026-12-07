// The stream client: reads an NDJSON Response body incrementally and validates every line
// with CoreOp from the contracts. An invalid line is an error naming the line number and
// the schema issue — it is never skipped.
import {type CoreOp, CoreOp as coreOpSchema} from '../contracts/stream.ts';
import type {StreamError} from './store.ts';

export type LineResult =
  | {ok: true; op: CoreOp | null} // null: a blank line, which carries no operation
  | {ok: false; error: StreamError; raw: string};

export function validateLine(raw: string, lineNumber: number): LineResult {
  const text = raw.trim();
  if (!text) return {ok: true, op: null};
  const parsed = coreOpSchema.safeParse(JSON.parse(text));
  if (parsed.success) return {ok: true, op: parsed.data};
  const issue = parsed.error.issues[0]!;
  const path = issue.path.length ? issue.path.join('.') + ': ' : '';
  return {ok: false, error: {line: lineNumber, message: path + issue.message}, raw: text};
}

export type LineHandler = (result: LineResult) => void;

// Incremental read: lines are handed over as they arrive, never buffered whole.
export async function readNdjson(body: ReadableStream<Uint8Array>, onLine: LineHandler): Promise<void> {
  const decoder = new TextDecoder();
  const reader = body.getReader();
  let buffer = '';
  let lineNumber = 0;
  for (;;) {
    const {done, value} = await reader.read();
    if (value) {
      buffer += decoder.decode(value, {stream: true});
      let index = buffer.indexOf('\n');
      while (index !== -1) {
        lineNumber += 1;
        onLine(validateLine(buffer.slice(0, index), lineNumber));
        buffer = buffer.slice(index + 1);
        index = buffer.indexOf('\n');
      }
    }
    if (done) {
      buffer += decoder.decode();
      if (buffer.trim()) {
        lineNumber += 1;
        onLine(validateLine(buffer, lineNumber));
      }
      return;
    }
  }
}
