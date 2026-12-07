import {test} from 'node:test';
import assert from 'node:assert/strict';
import {validateRequest,validatePlan,planInteraction,runInteraction} from './interaction-agent.mjs';
const control = () => ({ref:'c7',component:'select',label:'Region',actions:['setValue'],value:null,items:[{value:'',label:'All regions'},{value:'west',label:'West'},{value:'east',label:'East'}]});
const scope = {recordId:'record-A',revisionId:'2:2026-12-04'};
const action = (value='west') => ({kind:'act',ref:'c7',action:'setValue',value,message:'Select the requested region.'});
const done = {kind:'done',ref:'',action:'',value:null,message:'Region is selected.'};
const input = () => ({command:'Select West',scope,controls:[control()],history:[]});

test('boundary preserves null and empty choice; rejects absent value, unsupported actions and unsafe fields',()=>{
  assert.equal(validateRequest(input()).controls[0].value,null);
  assert.equal(validatePlan(action(''),[control()]).value,'');
  for (const change of [c=>delete c.value,c=>c.actions.push('export'),c=>c.ref='Region',c=>c.items.push({value:'west',label:'Duplicate'}),c=>c.token='secret']) {
    const request=input();change(request.controls[0]);assert.throws(()=>validateRequest(request));
  }
  assert.throws(()=>validateRequest({...input(),scope:{...scope,permission:'write'}}));
  assert.throws(()=>validateRequest({...input(),history:[{step:done,readback:[{...control(),secret:'hidden'}]}]}));
});

test('model plan validates exact presented refs and choices, ignoring non-schema replies',async()=>{
  for (const reply of [{...action(),ref:'c999'},{...action(),ref:'Region'},action('invented'),{...action(),action:'export'},'invalid JSON']) {
    await assert.rejects(planInteraction(input(),{complete:async()=>({content:typeof reply==='string'?reply:JSON.stringify(reply)})}));
  }
  const out=await planInteraction(input(),{complete:async request=>{assert.ok(request.schema.oneOf.some(s=>s.properties.ref.const==='c7'));return {content:JSON.stringify(action())};}});
  assert.equal(out.ref,'c7');
});

test('one model decision performs one action and returns actual readback',async()=>{
  const c=control(),events=[],calls=[];
  const result=await runInteraction({command:'Select West',scope,surface:{snapshot:async()=>structuredClone([c]),act:async step=>{calls.push(step);c.value=step.value;return {ok:true};}},plan:async request=>request.history.length?(assert.equal(request.controls[0].value,'west'),done):action(),onProgress:e=>events.push(e.type)});
  assert.equal(result.status,'applied');assert.equal(calls.length,1);assert.equal(result.history[0].readback[0].value,'west');assert.deepEqual(events,['snapshot','act','readback']);
});

test('manual change during planning cannot be overwritten',async()=>{
  const c=control();let acts=0;
  await assert.rejects(runInteraction({command:'Select West',scope,surface:{snapshot:async()=>structuredClone([c]),act:async()=>{acts++;}},plan:async()=>{c.value='east';return action();}}),/surface changed/);
  assert.equal(acts,0);
});

test('SDK failure, mismatched readback and cancellation are not success',async()=>{
  for (const result of [{ok:false,error:{message:'Denied by SDK'}},{ok:true}]) {
    await assert.rejects(runInteraction({command:'Select West',scope,surface:{snapshot:async()=>[control()],act:async()=>result},plan:async()=>action()}),/Denied|readback/);
  }
  const controller=new AbortController();controller.abort();let calls=0;
  await assert.rejects(runInteraction({command:'Select West',scope,signal:controller.signal,surface:{snapshot:async()=>[control()]},plan:async()=>{calls++;}}));assert.equal(calls,0);

});

test('planner cannot call an unexecuted command done',async()=>{await assert.rejects(planInteraction(input(),{complete:async()=>({content:JSON.stringify(done)})}),/Invalid plan kind/);});

test('model completion and client history cannot skip the action boundary',async()=>{
  assert.throws(()=>validateRequest({...input(),history:[{step:action(),readback:[control()]}]}),/history/);
  await assert.rejects(runInteraction({command:'Select West',scope,surface:{snapshot:async()=>[control()],act:async()=>assert.fail('No action allowed')},plan:async()=>done}),/Invalid plan kind/);
});
