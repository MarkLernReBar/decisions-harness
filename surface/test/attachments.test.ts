// Attachment intake: the route's rules, checked before a file joins a request.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {materialIdFor, readAttachment, REQUEST_LIMIT, MATERIAL_TEXT_LIMIT} from '../src/app/attachments.ts';

const file = (name: string, text: string): File => new File([text], name, {type: 'text/plain'});

test("a CSV becomes material under the route's id pattern", async () => {
  const result = await readAttachment(file('webinar-registrants.csv', 'company\nAlder'), []);
  assert.ok(result.ok);
  if (result.ok) {
    assert.equal(result.material.id, 'webinar-registrants.csv');
    assert.equal(result.material.title, 'webinar-registrants.csv');
    assert.equal(result.material.text, 'company\nAlder');
  }
});

test('refusals say why', async () => {
  const accepted = await readAttachment(file('list.csv', 'a\nb'), []);
  assert.ok(accepted.ok);
  const existing = accepted.ok ? [accepted.material] : [];

  // not an accepted kind of text file
  const wrongKind = await readAttachment(file('photo.png', 'data'), existing);
  assert.ok(!wrongKind.ok);
  if (!wrongKind.ok) assert.match(wrongKind.error.message, /Only CSV, TSV, TXT, MD and JSON/);

  // a second file with the same name
  const duplicate = await readAttachment(file('list.csv', 'a\nb'), existing);
  assert.ok(!duplicate.ok);
  if (!duplicate.ok) assert.match(duplicate.error.message, /already attached/);

  // over the size limit
  const tooLarge = await readAttachment(file('big.csv', 'x'.repeat(MATERIAL_TEXT_LIMIT + 1)), []);
  assert.ok(!tooLarge.ok);
  if (!tooLarge.ok) assert.match(tooLarge.error.message, /characters; the route accepts/);

  // empty
  const empty = await readAttachment(file('empty.csv', ''), []);
  assert.ok(!empty.ok);
  if (!empty.ok) assert.match(empty.error.message, /empty/);
});

test("ids stay inside the route's pattern and are unique within the request", () => {
  assert.equal(materialIdFor('calderbrook history.tsv', new Set()), 'calderbrook-history.tsv');
  assert.equal(materialIdFor('lead list (v2).md', new Set()), 'lead-list--v2-.md');
  // a name that could not start the id gains the file- prefix
  assert.equal(materialIdFor('-notes.txt', new Set()), 'file--notes.txt');
  const taken = new Set(['list.csv']);
  assert.equal(materialIdFor('list.csv', taken), 'list.csv-2');
  assert.equal(materialIdFor('list.csv', new Set(['list.csv', 'list.csv-2'])), 'list.csv-3');
  // long names are clipped to the route's 160-character id
  const long = 'a'.repeat(200) + '.csv';
  assert.ok(materialIdFor(long, new Set()).length <= 160);
  assert.match(materialIdFor(long, new Set()), /\.csv$/);
});

test("the request limit is the route's 1–20000 characters", () => {
  assert.equal(REQUEST_LIMIT, 20000);
});
