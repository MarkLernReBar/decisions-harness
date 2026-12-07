// Start the local workspace before running: node --test prototype/live.test.mjs
import {test} from 'node:test';
import assert from 'node:assert/strict';

const origin='http://127.0.0.1:'+(process.env.PORT||59560);
const stock=[
  {id:'acme',title:'Acme launch call',text:'Implementation lead Priya Shah confirmed May 12. She did not identify who completed the internal signoff.'},
  {id:'northstar',title:'Northstar email from Finance',text:'Finance director Leo Kim can confirm the renewal budget after the budget review on Tuesday.'},
  {id:'crm',title:'Acme CRM',text:'Current CRM launch date is April 28.'},
  {id:'brief',title:'Acme Finance brief',text:'Revision 1 still assumes April 28.'}
];
async function ask(prompt,sources=stock,history=[]) {
  const response=await fetch(origin+'/api/ask',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({prompt,sources,history,scope:'Friday review / Acme'})});
  assert.equal(response.status,200);
  const events=(await response.text()).trim().split('\n').map(line=>JSON.parse(line));
  assert.ok(events.some(e=>e.type==='evidence'&&e.model==='Qwen3-Reranker-0.6B'));
  const answer=events.at(-1);
  assert.equal(answer.type,'answer',answer.message);
  assert.ok(answer.tokens>0&&answer.ms>0);
  return answer;
}
test('a question about an existing account returns grounded evidence and a read-only response',async()=>{
  const a=await ask('Whose renewal depends on a finance decision, and when do we hear back?');
  assert.match(a.text,/northstar/i);assert.match(a.text,/tuesday/i);
  assert.equal(a.action,'answer');assert.ok(a.citations.includes('northstar'));
});
test('ambiguous update request leaves the record alone and asks for clarification',async()=>{
  const a=await ask('Fix it.');assert.equal(a.action,'answer');assert.match(a.text,/\?|clarif|specify/i);
});
test('a paraphrased brief change proposes the right action',async()=>{
  const a=await ask('Please amend Acme’s finance memo so it uses the launch date their lead confirmed.');assert.equal(a.action,'revise');
});
test('a new input date changes the actual generated answer to the identical question',async()=>{
  for(const date of ['August 17','September 23']){
    const a=await ask('What exact date did the team settle on for the cutover?',[
      {id:'note',title:'Operator note · Paloma cutover',text:'Paloma’s engineering lead confirmed the cutover on '+date+'.'},
      {id:'unrelated',title:'Northstar renewal',text:'Northstar has a budget meeting on Tuesday.'}
    ]);
    assert.equal(a.action,'answer');assert.ok(a.text.includes(date));assert.deepEqual(a.citations,['note']);
  }
});
test('negation and a missing fact cannot produce a CRM change',async()=>{
  const a=await ask('Leave the CRM alone. Did Priya name the lawyer who approved this?');
  assert.equal(a.action,'answer');assert.match(a.text,/no|not|doesn.t|unknown|unspecified|unavailable|identify|evidence|mention/i);
  assert.ok(!a.text.includes('Leo Kim'));
});
test('foreign web origins cannot invoke the local models',async()=>{
  const r=await fetch(origin+'/api/ask',{method:'POST',headers:{Origin:'http://example.test','Content-Type':'application/json'},body:'{}'});
  assert.equal(r.status,403);
});