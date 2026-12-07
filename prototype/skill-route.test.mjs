// Route tests for reusable skills on POST /api/work.
//
// These test the HTTP boundary only: status, when the stream opens, which events are
// emitted, and that a skill request never falls through to a normal model route.
// The rule itself is the engine's to prove (prototype/skills.test.mjs).
//
// Run with: node --test prototype/skill-route.test.mjs
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Agent, createServer} from 'node:http';
import {requestListener} from './live.mjs';

// “Need evidence” is the engine's own reserved gap, so an approved rule never uses it.
const skill={name:'Friday account review',instructions:'Rank accounts by slipped launches and flag any record that cannot carry the claim.',outcomes:['Act now','Watch','Escalate']};

// A model stub that answers whatever schema it is handed, so the real rule engine can
// be driven without a network model. Labels carry no digits: an invented number in a
// reason is exactly what the engine refuses to pass off as a decision.
function satisfySchema(schema,index=0){
  if(!schema||typeof schema!=='object')return null;
  if(Array.isArray(schema.enum))return schema.enum[0];
  if(schema.type==='array'){
    const count=Math.max(schema.minItems??1,2);
    return Array.from({length:count},(_,at)=>satisfySchema(schema.items,at));
  }
  if(schema.properties){
    const out={};
    for(const [key,sub] of Object.entries(schema.properties))out[key]=satisfySchema(sub);
    return out;
  }
  if(schema.type==='integer'||schema.type==='number')return 1;
  if(schema.type==='boolean')return false;
  if(schema.type==='string')return 'Stub value '+'abcdef'[index%6];
  return null;
}
function stubModel(options={}){
  const calls=[];
  return {
    calls,
    async rerank(args,signal){
      calls.push({route:'rerank',args});
      if(options.completeMs)await callUnder({signal},options.completeMs);
      return args.documents.map((_,index)=>({index,score:index===0?0.9:0.2}));
    },
    async complete(args,signal){
      calls.push({route:'complete',args});
      if(options.completeMs)await callUnder({signal},options.completeMs);
      return {content:JSON.stringify(satisfySchema(args.schema)),tokens:7};
    }
  };
}

// The listener is exported so a test can drive the real routes on an ephemeral port
// with a stubbed model call, exactly as live.test.mjs drives the live server.
async function workspace(options={}){
  const call=stubModel(options);
  const state={ready:{rank:'http://127.0.0.1:9',answer:'http://127.0.0.1:9'},call,authority:null};
  if(options.skills)state.skills=options.skills;
  if(options.policy)state.policy=options.policy;
  if(options.stepTimeoutMs)state.stepTimeoutMs=options.stepTimeoutMs;
  const server=createServer(requestListener(state));
  await new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok)});
  const authority='127.0.0.1:'+server.address().port;
  state.authority=authority;
  const origin='http://'+authority;
  const agent=new Agent({keepAlive:false});
  return {
    state,origin,calls:call.calls,server,
    async post(body,{origin:foreign,headers={},raw}={}){
      const response=await fetch(origin+'/api/work',{method:'POST',agent,headers:{Origin:foreign||origin,'Content-Type':'application/json',...headers},body:raw??JSON.stringify(body)});
      const text=await response.text();
      const type=response.headers.get('content-type');
      // A guard answer (403/503) is plain text, not NDJSON; only the NDJSON path has events.
      return {status:response.status,type,text,events:/x-ndjson/.test(type||'')?parse(text):[]};
    },
    close:()=>new Promise(ok=>{agent.destroy();server.close(ok)})
  };
}
function parse(text){
  return text.trim()?text.trim().split('\n').map(line=>JSON.parse(line)):[];
}

// Stands in for one model call: resolves after `ms`, or rejects as soon as it is aborted.
function callUnder({signal},ms){
  return new Promise((resolve,reject)=>{
    if(signal?.aborted)return reject(new Error('aborted'));
    const timer=setTimeout(resolve,ms);
    signal?.addEventListener('abort',()=>{clearTimeout(timer);reject(new Error('aborted'))},{once:true});
  });
}
const freshSources=[
  {id:'acct-a',title:'Account A · launch record',text:'Launch slipped from April 28 to May 12. Owner: Priya Shah.'},
  {id:'acct-b',title:'Account B · launch record',text:'Launch held on schedule. Owner: Leo Kim.'}
];

// --- the two skill routes -------------------------------------------------------

test('a draft ends with one skill proposal and saves nothing',async()=>{
  const w=await workspace();
  try{
    const r=await w.post({prompt:'Always order accounts by slipped launches first; exclude any account with no launch date. Outcomes in order: Act now, Watch, Escalate.',sources:freshSources,history:[],previous:null,skillAction:{type:'draft'}});
    assert.equal(r.status,200);
    assert.match(r.type,/application\/x-ndjson/);
    const proposals=r.events.filter(e=>e.type==='skill-proposal');
    assert.equal(proposals.length,1,'exactly one terminal proposal');
    assert.equal(r.events.at(-1).type,'skill-proposal','the proposal is terminal');
    assert.ok(!r.events.some(e=>e.type==='answer'),'a draft is not an answer');
    const proposed=proposals[0].skill;
    assert.equal(typeof proposed.name,'string');
    assert.equal(typeof proposed.instructions,'string');
    assert.ok(Array.isArray(proposed.outcomes)&&proposed.outcomes.length>=2);
    for(const label of proposed.outcomes) assert.equal(typeof label,'string');
    // The person approves these words. A model may not restate the policy it was given.
    assert.ok(proposed.instructions.includes('exclude any account with no launch date'),'the operator’s own words survive into the proposal');
    assert.ok(!('saved' in proposed)||proposed.saved===false,'no automatic save');
    // Nothing was stored: a run that names no rule is refused, because the server kept
    // no copy of the proposal it just made. The browser owns which rules exist.
    const unnamed=await w.post({prompt:'Review.',sources:freshSources,history:[],previous:null,skillAction:{type:'run'}});
    assert.equal(unnamed.status,400,'the server did not save the drafted rule');
  }finally{await w.close()}
});

// A person corrects the object, then asks for the rule behind the correction. That is
// the one request a previous object belongs in, and the run guard must not reach it.
const corrected={title:'Friday account review',kind:'review',fields:['Account','Outcome'],rows:[{cells:['Account A','Act now'],sources:['acct-a']},{cells:['Account B','Watch'],sources:['acct-b']}],notes:[]};
// Whatever gate the engine applies to a thin prompt, the route must never hand the
// person a rule that quietly says something they did not.
test('a thin prompt yields a rule in the operator’s words or a refusal, never a rewrite',async()=>{
  const w=await workspace();
  try{
    const prompt='Turn that ordering into a rule I can reuse.';
    const r=await w.post({prompt,sources:freshSources,history:[],previous:null,skillAction:{type:'draft'}});
    assert.equal(r.status,200,'the stream had opened');
    const terminal=r.events.at(-1);
    if(terminal.type==='error'){
      assert.ok(!r.events.some(e=>e.type==='skill-proposal'),'a refusal proposes nothing');
      assert.ok(terminal.message.trim(),'the refusal says why');
    }else{
      assert.equal(terminal.type,'skill-proposal');
      assert.ok(terminal.skill.instructions.includes(prompt),'the rule text is what the operator wrote');
    }
  }finally{await w.close()}
});

test('a draft still accepts the corrected object and history it was taught from',async()=>{
  const w=await workspace();
  try{
    const r=await w.post({prompt:'I reordered these. Turn it into a rule.',sources:freshSources,history:[{role:'user',content:'Rank these.'}],previous:corrected,skillAction:{type:'draft'}});
    assert.equal(r.status,200);
    assert.equal(r.events.at(-1).type,'skill-proposal','the correction is what a draft learns from');
    assert.ok(w.calls.length>0);
  }finally{await w.close()}
});

test('a run returns an ordinary answer object traceable to the rule and fresh records',async()=>{
  const w=await workspace();
  try{
    const r=await w.post({prompt:'Review this week.',sources:freshSources,history:[],previous:null,skillAction:{type:'run',skill}});
    assert.equal(r.status,200);
    const answers=r.events.filter(e=>e.type==='answer');
    assert.equal(answers.length,1,'one terminal answer');
    assert.equal(r.events.at(-1).type,'answer',r.events.at(-1).message);
    const answer=answers[0];
    assert.equal(typeof answer.text,'string');
    assert.ok(answer.text.trim(),'the answer has text');
    assert.equal(typeof answer.object,'object');
    assert.ok(answer.object,'the answer carries a work object');
    assert.ok(Array.isArray(answer.citations),'citations is a list');
    assert.ok(Array.isArray(answer.sources),'sources is a list');
    assert.ok(!r.events.some(e=>e.type==='skill-proposal'),'a run never proposes');
    assert.ok(w.calls.length>0,'the approved rule is applied through the local model');
  }finally{await w.close()}
});

// --- contamination and shape, rejected before the stream opens -------------------

function contaminated(caseName,body,because){
  test('a run refuses '+caseName+' before the stream opens',async()=>{
    const w=await workspace();
    try{
      const r=await w.post(body);
      assert.equal(r.status,400,because);
      assert.ok(!r.events.some(e=>e.type==='answer'),'no answer was streamed');
      assert.ok(!r.events.some(e=>e.type==='skill-proposal'));
      assert.equal(r.events.at(-1)?.type,'error');
      assert.equal(w.calls.length,0,'the model was never asked to run a contaminated request');
    }finally{await w.close()}
  });
}
contaminated('a supplied previous object',{prompt:'Review.',sources:freshSources,history:[],previous:{title:'Acme',columns:[],rows:[],notes:[]},skillAction:{type:'run',skill}},'previous must be null');
contaminated('conversation history',{prompt:'Review.',sources:freshSources,history:[{role:'user',content:'Earlier turn.'}],previous:null,skillAction:{type:'run',skill}},'history must be empty');
contaminated('no fresh sources',{prompt:'Review.',sources:[],history:[],previous:null,skillAction:{type:'run',skill}},'a run needs fresh record-level evidence');

test('a malformed skill action is a 400 and never reaches a model',async()=>{
  const w=await workspace();
  try{
    const cases=[
      ['unknown type',{skillAction:{type:'save'}}],
      ['an 81 character name',{skillAction:{type:'run',skill:{...skill,name:'x'.repeat(81)}}}],
      ['2001 characters of instructions',{skillAction:{type:'run',skill:{...skill,instructions:'x'.repeat(2001)}}}],
      ['one outcome',{skillAction:{type:'run',skill:{...skill,outcomes:['Only one']}}}],
      ['seven outcomes',{skillAction:{type:'run',skill:{...skill,outcomes:['a','b','c','d','e','f','g']}}}],
      ['duplicate outcomes',{skillAction:{type:'run',skill:{...skill,outcomes:['Act','Act']}}}],
      ['a blank outcome',{skillAction:{type:'run',skill:{...skill,outcomes:['Act','   ']}}}],
      ['a reserved outcome',{skillAction:{type:'run',skill:{...skill,outcomes:['Act','Need evidence']}}}],
      ['a 61 character outcome',{skillAction:{type:'run',skill:{...skill,outcomes:['Act','y'.repeat(61)]}}}],
      ['an outcome that is not a string',{skillAction:{type:'run',skill:{...skill,outcomes:['Act',7]}}}],
      ['a run with no skill',{skillAction:{type:'run'}}]
    ];
    for(const [label,extra] of cases){
      w.calls.length=0;
      const r=await w.post({prompt:'Review.',sources:freshSources,history:[],previous:null,...extra});
      assert.equal(r.status,400,label);
      assert.equal(w.calls.length,0,label+' must not reach a model');
      assert.equal(r.events.at(-1)?.type,'error',label);
    }
  }finally{await w.close()}
});

test('the route hands the engine the skillAction value and nothing else',async()=>{
  // Observed directly at the seam rather than inferred from the absence of an answer:
  // a failed ordinary turn must not be able to make this test pass.
  const seen=[];
  let engineCalls=0;
  const real=await import('./skills.mjs');
  const skills=await engineWith({
    // Record what the route offers, then answer exactly as the real engine would.
    parseSkillAction(value){seen.push(value);return real.parseSkillAction(value)},
    async draftSkill(){engineCalls+=1;return definition},
    async runSkill(){engineCalls+=1;return {text:'x',object:{title:'x',kind:'x',fields:['A'],rows:[],notes:[]},citations:[],inlineSources:[]}}
  });
  const w=await workspace({skills});
  try{
    const base={prompt:'List the two accounts and their launch dates.',sources:freshSources,history:[],previous:null};
    await w.post({...base,type:'draft'});
    await w.post({...base,type:'run',skill});
    await w.post(base);
    await w.post({...base,skillAction:{type:'draft'}});
    // A wrapper-less type is not an action, and neither is a plain request.
    assert.deepEqual(seen.slice(0,4),[undefined,undefined,undefined,{type:'draft'}]);
    // The fifth offer is the route checking the rule it is about to propose.
    assert.deepEqual(seen[4],{type:'run',skill:definition});
    assert.equal(seen.length,5,'nothing else was offered to the engine');
    assert.equal(engineCalls,1,'only the request that named skillAction reached the engine');
  }finally{await w.close()}
});

// --- the route owns the terminal event ------------------------------------------

// A stub rule engine, so a shape the real engine cannot produce on demand can still be
// driven through the real route. Everything except the overridden calls is the real module.
async function engineWith(overrides){
  return {...(await import('./skills.mjs')),...overrides};
}
const definition={name:'Friday account review',instructions:'Order records by the agreed outcomes.',outcomes:['Act now','Watch','Escalate']};

test('progress from the rule engine never becomes a second terminal event',async()=>{
  const skills=await engineWith({
    async draftSkill({emit}){emit({type:'status',message:'Reading the correction…'});emit({type:'status',message:'Writing the rule…'});return definition},
    async runSkill({emit}){emit({type:'status',message:'Applying the rule…'});return {text:'One answer.',object:{title:'Review',kind:'review',fields:['Account'],rows:[],notes:[]},citations:['acct-a'],inlineSources:[]}}
  });
  const w=await workspace({skills});
  try{
    const draft=await w.post({prompt:'Make a rule.',sources:freshSources,history:[],previous:null,skillAction:{type:'draft'}});
    assert.deepEqual(draft.events.map(e=>e.type),['status','status','skill-proposal']);
    const run=await w.post({prompt:'Review.',sources:freshSources,history:[],previous:null,skillAction:{type:'run',skill}});
    assert.deepEqual(run.events.map(e=>e.type),['status','answer']);
    assert.equal(run.events.at(-1).text,'One answer.');
    assert.deepEqual(run.events.at(-1).citations,['acct-a']);
    assert.deepEqual(run.events.at(-1).sources,[],'inline sources come from the result');
  }finally{await w.close()}
});

test('a rule the engine could not name is offered with its warning, not dropped',async()=>{
  const warned={name:'Launch slip review',instructions:'Always order by slipped launches first.',outcomes:[],warning:'Automatic naming failed: the policy names no outcomes. Add 2–6 outcome labels before saving.'};
  const skills=await engineWith({async draftSkill(){return warned}});
  const w=await workspace({skills});
  try{
    const r=await w.post({prompt:'Always order by slipped launches first.',sources:freshSources,history:[],previous:null,skillAction:{type:'draft'}});
    const terminal=r.events.at(-1);
    assert.equal(terminal.type,'skill-proposal','the person’s policy is not lost because naming failed');
    assert.deepEqual(terminal.skill,warned,'offered unchanged, label list and warning intact');
    // It is not yet runnable: the person adds the labels, the engine checks them on run.
    const run=await w.post({prompt:'Review.',sources:freshSources,history:[],previous:null,skillAction:{type:'run',skill:terminal.skill}});
    assert.equal(run.status,400,'a warned rule cannot run until it has labels');
  }finally{await w.close()}
});

test('a warned rule over the instruction limit is still refused, not shortened',async()=>{
  const skills=await engineWith({async draftSkill(){return {name:'x',instructions:'z'.repeat(2001),outcomes:[],warning:'Automatic naming failed.'}}});
  const w=await workspace({skills});
  try{
    const r=await w.post({prompt:'Make a rule.',sources:freshSources,history:[],previous:null,skillAction:{type:'draft'}});
    assert.ok(!r.events.some(e=>e.type==='skill-proposal'),'no over-long rule was proposed');
    assert.equal(r.events.at(-1).type,'error');
  }finally{await w.close()}
});

test('an over-long drafted rule is refused, not quietly shortened',async()=>{
  const long='x'.repeat(2001);
  const skills=await engineWith({async draftSkill(){return {...definition,instructions:long}}});
  const w=await workspace({skills});
  try{
    const r=await w.post({prompt:'Make a rule.',sources:freshSources,history:[],previous:null,skillAction:{type:'draft'}});
    assert.equal(r.status,200,'the stream had already opened');
    assert.ok(!r.events.some(e=>e.type==='skill-proposal'),'no truncated rule was proposed');
    assert.equal(r.events.at(-1).type,'error');
  }finally{await w.close()}
});

test('a rule at the length limit comes back whole',async()=>{
  const exact='y'.repeat(2000);
  const skills=await engineWith({async draftSkill(){return {...definition,instructions:exact}}});
  const w=await workspace({skills});
  try{
    const r=await w.post({prompt:'Make a rule.',sources:freshSources,history:[],previous:null,skillAction:{type:'draft'}});
    const proposal=r.events.at(-1);
    assert.equal(proposal.type,'skill-proposal');
    assert.equal(proposal.skill.instructions,exact,'the rule is intact, character for character');
  }finally{await w.close()}
});

test('a run whose table rule cannot be compiled fails honestly, never with a made-up table',async()=>{
  const w=await workspace();
  try{
    const csv='id,account,launch_date,owner\n1,Acme,May 12,Priya Shah\n2,Northstar,April 28,Leo Kim';
    const r=await w.post({prompt:'Review these accounts.',sources:[{id:'cohort',title:'Cohort',text:csv}],history:[],previous:null,skillAction:{type:'run',skill}});
    assert.equal(r.status,200);
    const terminal=r.events.at(-1);
    if(terminal.type==='error'){
      assert.ok(!r.events.some(e=>e.type==='answer'),'no partial table was shipped');
      assert.match(terminal.message,/compile/i,'the refusal names the compile step');
    }else{
      assert.equal(terminal.type,'answer');
      assert.ok(Array.isArray(terminal.object?.rows),'a compiled run still returns rows');
    }
  }finally{await w.close()}
});

// --- the routes that were already there -----------------------------------------

test('a request without a skill action keeps the ordinary work route',async()=>{
  const w=await workspace();
  try{
    const r=await w.post({prompt:'List the two accounts and their launch dates.',sources:freshSources,history:[],previous:null});
    assert.equal(r.status,200);
    assert.ok(!r.events.some(e=>e.type==='skill-proposal'),'no skill events on a normal request');
    assert.ok(!r.events.some(e=>e.type==='answer'&&e.object&&e.skill),'no skill metadata on a normal answer');
    assert.ok(w.calls.length>0,'the ordinary route still calls the model');
  }finally{await w.close()}
});

test('the original guards still apply to a skill request',async()=>{
  const w=await workspace();
  try{
    const foreign=await w.post({prompt:'Review.',sources:freshSources,skillAction:{type:'draft'}},{origin:'http://example.test'});
    assert.equal(foreign.status,403,'a foreign origin cannot draft a rule');
    const oversized=await w.post(null,{raw:JSON.stringify({prompt:'Review.',sources:freshSources,skillAction:{type:'draft'},pad:'x'.repeat(262145)})});
    assert.equal(oversized.status,400,'the body cap still holds');
    assert.equal(w.calls.length,0);
    w.state.ready=null;
    const notReady=await w.post({prompt:'Review.',sources:freshSources,skillAction:{type:'draft'}});
    assert.equal(notReady.status,503,'a starting engine is still a 503');
  }finally{await w.close()}
});

test('the browser client is actually served through the allowlist',async()=>{
  const w=await workspace();
  try{
    const r=await fetch(w.origin+'/skills-client.js',{headers:{Origin:w.origin}});
    const body=await r.text();
    // A 404 here means the route advertises a client that no delivery folder contains.
    assert.equal(r.status,200,'skills-client.js must ship beside live.mjs');
    assert.match(r.headers.get('content-type'),/text\/javascript/);
    assert.ok(body.trim().length>200,'the client is a real script, not a placeholder');
    assert.match(body,/window\.SkillsClient/,'the client exposes the interface the page uses');
    // Served but never loaded would be just as unreachable as missing.
    const page=await (await fetch(w.origin+'/',{headers:{Origin:w.origin}})).text();
    assert.match(page,/src="\/skills-client\.js"/,'the page loads the client it is served');
    // Paths outside the allowlist leak nothing.
    for(const path of ['/skills.mjs','/skill-table.mjs','/first-turn.mjs','/skills-client.js.bak']){
      const other=await fetch(w.origin+path,{headers:{Origin:w.origin}});
      assert.equal(other.status,404,path+' is not servable');
      assert.equal(await other.text(),'',path+' leaks nothing');
    }
  }finally{await w.close()}
});

// --- a stated policy on the ordinary route ---------------------------------------
//
// applyStatedPolicy returns null for every request that is not an explicit policy over a
// delimited packet. That null is the whole reason existing requests are untouched, so it
// is the first thing pinned here.

test('a request with no stated policy keeps the ordinary route exactly as it was',async()=>{
  let consulted=0;
  const w=await workspace({policy:async()=>{consulted+=1;return null}});
  try{
    const r=await w.post({prompt:'List the two accounts and their launch dates.',sources:freshSources,history:[],previous:null});
    assert.equal(r.status,200);
    assert.equal(consulted,1,'the policy step was consulted');
    assert.ok(w.calls.length>0,'the ordinary pipeline still ran when there was no policy');
  }finally{await w.close()}
});

test('a stated policy decides the packet before free-form composition runs',async()=>{
  const decided={text:'Applied “Late launches first” to 2 accounts.',object:{title:'Launch review',kind:'Launch review',fields:['Account','Disposition'],rows:[{cells:['Acme','Act now'],sources:['cohort','row-1','rule-1']},{cells:['Northstar','Watch'],sources:['cohort','row-2','rule-1']}],notes:[]},citations:['cohort','row-1'],inlineSources:[{id:'message',title:'Your request',text:'Always order by slipped launches.'},{id:'row-1',title:'Acme row',text:'Acme,May 12',parentId:'cohort'}]};
  let consulted=0;
  const w=await workspace({policy:async()=>{consulted+=1;return decided}});
  try{
    const r=await w.post({prompt:'Always order accounts by slipped launches first; exclude accounts with no launch date.',sources:[{id:'cohort',title:'Cohort',text:'id,account,launch_date\n1,Acme,May 12\n2,Northstar,April 28'}],history:[],previous:null});
    assert.equal(consulted,1);
    const answer=r.events.at(-1);
    assert.equal(answer.type,'answer',answer.message);
    assert.equal(answer.text,decided.text);
    assert.deepEqual(answer.object,decided.object,'the rule result reaches the person unchanged');
    assert.deepEqual(answer.citations,decided.citations);
    assert.deepEqual(answer.sources,decided.inlineSources,'inline sources pass through untouched, parents included');
    assert.equal(w.calls.length,0,'no free-form composition ran');
  }finally{await w.close()}
});

test('a policy that cannot name a disposition asks the person instead of answering',async()=>{
  const ask={text:'Which outcome should I use for accounts with no launch date?',object:null,citations:[],inlineSources:[],inputRequest:false};
  const w=await workspace({policy:async()=>ask});
  try{
    const r=await w.post({prompt:'Always order accounts by slipped launches first; exclude accounts with no launch date.',sources:freshSources,history:[],previous:null});
    const answer=r.events.at(-1);
    assert.equal(answer.type,'answer','asking is an answer, not a failure');
    assert.equal(answer.text,ask.text);
    assert.equal(answer.object,null);
    assert.equal(r.events.some(e=>e.type==='error'),false,'a question is not an error');
    assert.ok(!r.events.some(e=>e.type==='skill-proposal'),'a policy run never proposes a skill');
  }finally{await w.close()}
});

test('a policy step that fails is reported as a failure, not replaced by free-form answer',async()=>{
  const w=await workspace({policy:async()=>{throw new Error('The approved rule could not be applied to this packet.')}});
  try{
    const r=await w.post({prompt:'Always order accounts by slipped launches first; exclude accounts with no launch date.',sources:[{id:'cohort',title:'Cohort',text:'id,account\n1,Acme'}],history:[],previous:null});
    assert.equal(r.events.at(-1).type,'error','the failure is shown, not papered over');
    assert.ok(!r.events.some(e=>e.type==='answer'),'no free-form answer was substituted');
    assert.equal(w.calls.length,0,'the composers were not reached');
  }finally{await w.close()}
});

// --- how long an explicit skill run may take -------------------------------------
//
// A batch is bounded step by step, not as a whole. These use a millisecond budget and a
// stub engine, so the boundary is checked without waiting on a real clock or a real model.

const settle=ms=>new Promise(ok=>setTimeout(ok,ms));

test('a run that is longer in total than one step budget still finishes',async()=>{
  // Three model steps of 40 ms against a 60 ms per-step budget: a whole-request deadline
  // would have ended this batch, a per-step bound does not.
  const skills=await engineWith({
    async runSkill({call,emit,signal}){
      const keys=['E-61','E-62','E-63'];
      for(const key of keys){
        emit({type:'status',message:'Checking '+key+'…'});
        await call.complete({messages:[],schema:{type:'object',properties:{}},maxTokens:10},signal);
      }
      return {text:'Three records decided.',object:{title:'R',kind:'R',fields:['A'],rows:[],notes:[]},citations:[],inlineSources:[]};
    }
  });
  const w=await workspace({skills,stepTimeoutMs:60,completeMs:40});
  try{
    const r=await w.post({prompt:'Review.',sources:freshSources,history:[],previous:null,skillAction:{type:'run',skill}});
    const terminal=r.events.at(-1);
    assert.equal(terminal.type,'answer','a healthy batch is not expired by its total time');
    assert.equal(terminal.text,'Three records decided.');
    assert.equal(w.calls.length,3,'every step of the batch ran');
  }finally{await w.close()}
});

test('one model step that outlives its budget ends the run, it does not hang',async()=>{
  const skills=await engineWith({
    async runSkill({call,emit,signal}){
      emit({type:'status',message:'Checking E-61…'});
      await call.complete({messages:[],schema:{type:'object',properties:{}},maxTokens:10},signal);
      return {text:'never',object:null,citations:[],inlineSources:[]};
    }
  });
  const w=await workspace({skills,stepTimeoutMs:40,completeMs:400});
  try{
    const started=Date.now();
    const r=await w.post({prompt:'Review.',sources:freshSources,history:[],previous:null,skillAction:{type:'run',skill}});
    assert.equal(r.events.at(-1).type,'error','an unbounded step is not allowed');
    assert.ok(Date.now()-started<400,'the step was cut at its budget, not left to finish');
    assert.ok(!r.events.some(e=>e.type==='answer'),'no partial success was reported');
  }finally{await w.close()}
});

test('the ordinary route keeps its own deadline and is not cut by a step budget',async()=>{
  // The per-step budget belongs to explicit skill runs only. An ordinary request hands the
  // composer the request-level signal, so a slow composer call still completes.
  const w=await workspace({completeMs:80,stepTimeoutMs:20});
  try{
    const r=await w.post({prompt:'List the two accounts and their launch dates.',sources:freshSources,history:[],previous:null});
    assert.equal(r.status,200);
    assert.ok(w.calls.length>0);
    const message=r.events.at(-1)?.message||'';
    assert.ok(!/abort/i.test(message),'an ordinary route is not cut by the skill step budget: '+message);
  }finally{await w.close()}
});

test('the person’s cancellation still stops a run step',async()=>{
  let sawAbort=false;
  const skills=await engineWith({
    async runSkill({emit,signal}){
      emit({type:'status',message:'Checking E-61…'});
      try{await callUnder({signal},2000)}catch{sawAbort=true;throw new Error('stopped')}
    }
  });
  const w=await workspace({skills});
  try{
    const controller=new AbortController();
    const request=fetch(w.origin+'/api/work',{method:'POST',headers:{Origin:w.origin,'Content-Type':'application/json'},body:JSON.stringify({prompt:'Review.',sources:freshSources,history:[],previous:null,skillAction:{type:'run',skill}}),signal:controller.signal});
    const response=await request;
    const reader=response.body.getReader();
    await reader.read();
    controller.abort();
    await request.catch(()=>{});
    await settle(80);
    assert.ok(sawAbort,'cancellation reached the running step');
  }finally{await w.close()}
});

test('a result that names the rule it applied carries it, and one that does not carries none',async()=>{
  const applied={name:'Hold / Review / Work policy',instructions:'Rule A: hold records with no open opportunity. Rule B: work records with a signed order.',outcomes:['Hold','Work','Review']};
  const withRule=await workspace({policy:async()=>({text:'Applied to 2 records.',object:{title:'R',kind:'R',fields:['A'],rows:[],notes:[]},citations:[],inlineSources:[],appliedSkill:applied})});
  try{
    const r=await withRule.post({prompt:'Always hold records with no open opportunity; work records with a signed order.',sources:freshSources,history:[],previous:null});
    const answer=r.events.at(-1);
    assert.equal(answer.type,'answer');
    assert.deepEqual(answer.appliedSkill,applied,'the canonical rule reaches the browser');
    assert.deepEqual(Object.keys(answer.appliedSkill).sort(),['instructions','name','outcomes'],'exactly the approved fields');
  }finally{await withRule.close()}
  const without=await workspace({policy:async()=>({text:'Applied to 2 records.',object:{title:'R',kind:'R',fields:['A'],rows:[],notes:[]},citations:[],inlineSources:[]})});
  try{
    const r=await without.post({prompt:'Summarise these notes.',sources:freshSources,history:[],previous:null});
    assert.equal('appliedSkill' in r.events.at(-1),false,'a result that names no rule adds no field');
  }finally{await without.close()}
});

// --- cancellation ---------------------------------------------------------------

test('an aborted run stops waiting and leaves the listener able to serve the next one',async()=>{
  // The run hangs until the client goes away, so the abort lands while the engine is
  // still working rather than after it finished.
  let aborted=false;
  const skills=await engineWith({
    async runSkill({emit,signal}){
      emit({type:'status',message:'Applying the approved rule…'});
      await new Promise((_,reject)=>{
        if(signal.aborted)return reject(new Error('aborted'));
        signal.addEventListener('abort',()=>{aborted=true;reject(new Error('The run was stopped.'))});
      });
    }
  });
  const w=await workspace({skills});
  try{
    const controller=new AbortController();
    const request=fetch(w.origin+'/api/work',{method:'POST',headers:{Origin:w.origin,'Content-Type':'application/json'},body:JSON.stringify({prompt:'Review.',sources:freshSources,history:[],previous:null,skillAction:{type:'run',skill}}),signal:controller.signal});
    const response=await request;
    assert.equal(response.status,200);
    const reader=response.body.getReader();
    const first=await reader.read();
    assert.match(new TextDecoder().decode(first.value),/"type":"status"/,'the run had started');
    controller.abort();
    await request.catch(()=>{});
    await new Promise(ok=>setTimeout(ok,50));
    assert.ok(aborted,'the run saw the abort instead of running to completion');
    const after=await w.post({prompt:'List the two accounts.',sources:freshSources,history:[],previous:null});
    assert.equal(after.status,200,'the listener survived the abort');
    assert.ok(w.server.listening);
  }finally{await w.close()}
});
