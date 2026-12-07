import test from 'node:test';
import assert from 'node:assert/strict';
import {registerResult} from './register-result.mjs';
import {parseWorkRequest,validateWorkObject} from './work-object.mjs';

const contact = 'First response due within 8 hours. IN-81 | Pond | owner Rafi | age 13h | sent at hour 3. IN-82 | Glen | owner Uma | age 12h | no touch. IN-83 | Brook | owner not assigned | age 9h | no touch. IN-84 | Hill | owner Rafi | age 2h | no touch.';
const cohort = 'All four are target-fit. AC-81 | Pond | owner Ana | zero touches | no open opp | opened a plant. AC-82 | Glen | owner Eli | zero touches | existing open opportunity. AC-83 | Bloom | owner Kai | three touches | cap at three. AC-84 | Hill | owner Jo | zero touches | no open opportunity | posted a buyer role.';
const check = (prompt,sources=[])=>registerResult(parseWorkRequest({prompt,sources}),validateWorkObject);

test('a standup list distinguishes an assignment failure, late follow-up and logged contact',()=>{
  const result=check('Which inbound exceptions need attention? '+contact);
  assert.deepEqual(result.object.rows.map(row=>row.cells.slice(1,3)),[['Uma','Needs follow-up'],['not assigned','Needs assignment']]);
  assert.match(result.object.notes.join(' '),/hour 3/);
  assert.match(result.object.notes.join(' '),/6 hours remain/);
  for(const row of result.object.rows) {
    const source=result.inlineSources.find(s=>s.id===row.sources[0]);
    assert.ok(source.text.startsWith(row.cells[0].split(' ')[0]));
    assert.ok(result.inlineSources.some(s=>s.id===source.parentId));
  }
});

test('keep opportunity exclusions, touch caps, distinct buying signals and exact row evidence',()=>{
  const result=check('Should we top up? We have no new enrichment budget.',[{id:'material',title:'CRM export',text:cohort}]);
  assert.deepEqual(result.object.rows.map(r=>r.cells[2]),['Ready to work','Exclude','Exclude','Ready to work']);
  assert.match(result.text,/Hold the top-up/);
  assert.match(result.object.rows[0].cells[3],/opened a plant/);
  assert.match(result.object.rows[3].cells[3],/buyer role/);
  assert.ok(result.inlineSources.every(s=>s.parentId==='material'));
});

test('formatting requests and edited objects keep the ordinary generation path',()=>{
  assert.equal(check('Alphabetize these account names.',[{id:'source',title:'Cohort',text:cohort}]),null);
  const result=check('Which inbound exceptions need attention? '+contact);
  assert.equal(registerResult(parseWorkRequest({prompt:'Rename this for my standup',previous:result.object}),validateWorkObject),null);
});

test('an inventory-wide approval sentence stays out of the last dependency citation',()=>{
  const source='Operations is retiring Order.Old. B-10 | Start | report | owner Sales | reads Order.Old. B-11 | End | integration | owner Ops | dependency not inspected; no log access. No retirement approved.';
  const result=check('Make a dependency handoff for retiring Order.Old',[{id:'data',title:'Inventory',text:source}]);
  assert.match(result.text,/no retirement is approved/i);
  const excerpt=result.inlineSources.find(s=>s.id===result.object.rows[1].sources[0]);
  assert.doesNotMatch(excerpt.text,/approved/i);
  assert.match(excerpt.text,/no log access/i);
});

test('housekeeping and spend limits do not become claims about the last account',()=>{
  const text=cohort+' I have no fresh enrichment budget right now. Do not send anything or change any records.';
  const result=check('Should we top up this cohort?',[{id:'data',title:'Accounts',text}]);
  const excerpt=result.inlineSources.find(s=>s.id===result.object.rows.at(-1).sources[0]);
  assert.match(result.text,/Hold the top-up/);
  assert.match(excerpt.text,/posted a buyer role/);
  assert.doesNotMatch(excerpt.text,/budget|send/i);
});

test('a first-contact target stated before the rule filters records without treating every row as late',()=>{
  const prompt='Triage inbound records against our 10-hour first meaningful contact target and tell me which need our director to act. OP-31 | Mill | owner Jo | age 6h | no touch. OP-32 | Rock | owner Mei | age 12h | no touch. OP-33 | Pier | owner not assigned | age 18h | no touch; region missing.';
  const answer=check(prompt);
  assert.deepEqual(answer.object.rows.map(r=>r.cells[2]),['Needs follow-up','Needs assignment']);
  assert.match(answer.object.notes.join(' '),/OP-31.*4 hours remain/);
});

test('a pipeline slip must move later and the update must occur in the requested week',()=>{
  const input='Close-date history, week of 2026-12-07. D-12 | Elm | owner Ito | prior close 2026-12-12 | current close 2027-01-02 | changed on 2026-12-08. D-13 | Pine | owner Pam | prior close 2026-12-20 | current close 2026-12-12 | changed on 2026-12-08. D-14 | Oak | owner Ray | prior close 2026-12-09 | current close 2026-12-12 | changed on 2026-12-05. D-15 | Ash | owner Mo | prior close 2026-12-09 | current close 2026-12-12.';
  const r=check('Which of our deals slipped this week?',[{id:'crm',title:'Close log',text:input}]);
  assert.equal(r.text,'Slipped in the reporting week: Elm (D-12). The change date still needs checking for Ash.');
  assert.deepEqual(r.object.rows.map(x=>x.cells[4]),['Slipped 21 days','Moved earlier by 8 days','Moved later outside the reporting week','Later close; change date unconfirmed']);
});

test('ordering an existing contact review keeps exact excerpts and distinguishes a local owner correction',()=>{
  const prompt='Which inbound exceptions need attention? '+contact;
  const original=check(prompt);
  const previous=structuredClone(original.object);
  previous.rows[1].cells[1]='Mia';
  const input=parseWorkRequest({prompt:'Which of these should be worked first?',previous,sources:[{id:'screen',title:'Source',text:prompt}]});
  const ranked=registerResult(input,validateWorkObject);
  assert.match(ranked.text,/IN-82/);
  assert.deepEqual(ranked.object.rows.map(r=>r.sources),previous.rows.map(r=>r.sources));
  assert.equal(ranked.object.rows[1].cells[1],'Mia');
  assert.equal(ranked.object.rows[1].cells[2],'Confirm assignment');
  assert.match(ranked.object.notes.join(' '),/local owner “Mia”/);
});

test('priority follows the original time evidence and defers another sort criterion',()=>{
  const initial=check('Which inbound exceptions need attention? '+contact);
  const previous=structuredClone(initial.object);
  previous.rows[1].cells[3]='999 hours past the deadline per local estimate.';
  const rank=prompt=>registerResult(parseWorkRequest({prompt,previous,sources:[{id:'s',title:'Packet',text:contact}]}),validateWorkObject);
  assert.match(rank('Who should we work first?').text,/IN-82.*4 hours/);
  assert.equal(rank('Rank these by revenue'),null);
  assert.equal(rank('Who recorded first contact?'),null);
});

test('changing the deadline recomputes every status, retains human annotations and cites the new rule',()=>{
  const packet={id:'packet',title:'Inbound records',text:contact};
  const first=check('Which inbound exceptions need attention?',[packet]);
  first.object.rows[0].cells[3]='Routing owner confirmed by phone.';
  first.object.rows[0].editedFields=['Reason'];
  const prompt='Change the rule to 24 hours instead of 8 and revise this object.';
  const changed=registerResult(parseWorkRequest({prompt,previous:first.object,sources:[packet]}),validateWorkObject);
  assert.equal(changed.text,'No confirmed late contacts under the 24-hour rule.');
  assert.deepEqual(changed.object.rows.map(r=>r.cells[2]),['Contact logged in window','Inside window','Inside window','Inside window']);
  const note=changed.object.fields.indexOf('Operator note');
  assert.match(changed.object.rows[1].cells[note],/confirmed by phone/);
  assert.deepEqual(changed.object.rows[1].editedFields,['Operator note']);
  const rule=changed.inlineSources.find(s=>s.text===prompt);
  assert.ok(changed.object.rows.every(r=>r.sources.includes(rule.id)));

  const shorter='Set the deadline to 2 hours.';
  const again=registerResult(parseWorkRequest({prompt:shorter,previous:changed.object,sources:[packet,rule]}),validateWorkObject);
  const current=again.inlineSources.find(s=>s.text===shorter);
  const priority=registerResult(parseWorkRequest({prompt:'Which should we work first?',previous:again.object,sources:[packet,current]}),validateWorkObject);
  assert.match(priority.text,/IN-82.*10 hours/);
});

// A sentence inventory routes to the field handoff instead of the general path,
// so the reply cannot call two reading consumers "confirmed safe".
const sentenceInventory='Welcome flow reads onboarding_code, owner CS Ops. Billing export reads contract_state only, owner Finance Systems. Weekly rollout report reads onboarding_code and launch_phase, owner Data. Partner bridge has no inspected mapping yet, owner Integrations.';

test('a pasted snake_case sentence inventory routes to the dependency handoff',()=>{
  const result=check('CS wants to retire onboarding_code. Here is the supplied inventory: '+sentenceInventory);
  assert.ok(result,'the blind case must not reach the general path');
  assert.equal(result.object.kind,'Field inventory');
  assert.equal(result.object.rows.length,4);
  assert.match(result.text,/Welcome flow \(CS Ops\) reads onboarding_code/);
  assert.match(result.text,/Not established: Partner bridge \(Integrations\)/);
  assert.doesNotMatch(result.text,/\bapprov\w*|confirmed safe|safe to (?:remove|drop|retire)/i);
  // Reads-only evidence: the impact column states no breakage and no all-clear.
  assert.deepEqual(result.object.rows.map(row=>row.cells[4]),[
    'Direct dependency; impact unverified','No direct read recorded',
    'Direct dependency; impact unverified','Unknown'
  ]);
  assert.doesNotMatch(result.text,/\bbreaks?\b|unaffected|no impact/i);
  // Each row cites exactly its own sentence, not the whole packet.
  for(const row of result.object.rows) {
    const excerpt=result.inlineSources.find(s=>s.id===row.sources[0]);
    assert.ok(excerpt,'missing excerpt for '+row.cells[0]);
    assert.equal(excerpt.text,row.cells[7],row.cells[0]+' cites a different sentence');
    assert.match(excerpt.text,new RegExp('owner '));
    assert.ok(result.inlineSources.some(s=>s.id===excerpt.parentId));
  }
  assert.equal(new Set(result.object.rows.map(row=>row.sources[0])).size,4,'one citation per consumer');
});

test('the same inventory attached as a source keeps one row per consumer',()=>{
  const result=check('CS wants to retire onboarding_code. Which consumers read it?',[{id:'inv-cs',title:'CS inventory',text:sentenceInventory}]);
  assert.ok(result);
  assert.equal(result.object.kind,'Field inventory');
  assert.deepEqual(result.object.rows.map(row=>row.cells[2]),['Yes','No','Yes','Unknown']);
  assert.deepEqual(result.object.rows.map(row=>row.cells[5]),['CS Ops','Finance Systems','Data','Integrations']);
  const excerpt=result.inlineSources.find(s=>s.id===result.object.rows[1].sources[0]);
  assert.equal(excerpt.text,'Billing export reads contract_state only, owner Finance Systems.');
  assert.doesNotMatch(result.text,/\bapprov\w*|confirmed safe/i);
});

test('sentence prose without a consumer never becomes a field handoff',()=>{
  assert.equal(check('Our owner Sarah reviewed the roadmap and shared a summary.'),null);
  assert.equal(check('CS wants to retire onboarding_code.'),null);
});
