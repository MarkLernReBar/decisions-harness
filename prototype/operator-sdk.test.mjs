// SDK_BROWSER=1 [SDK_LIVE=1] node --test prototype/operator-sdk.test.mjs
// The browser fixture serves the same checked-in SDK bundle as the workspace.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile,access} from 'node:fs/promises';
import {createServer} from 'node:http';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import vm from 'node:vm';
import {planInteraction} from './interaction-agent.mjs';
const cwd=fileURLToPath(new URL('..',import.meta.url));
const source=await readFile(new URL('./operator-sdk.js',import.meta.url),'utf8');
const exec=promisify(execFile);

test('only explicitly registered helper controls can be opted in',()=>{
  const context=vm.createContext({});vm.runInContext(source,context);
  assert.throws(()=>context.OperatorSDK.allowLocal({}),/Only OperatorSDK/);
  assert.throws(()=>context.OperatorSDK.createSurface({},{}),/bridge or element resolver/);
});

const html=`<!doctype html><html><meta charset="utf-8"><title>Private SDK check</title><body>
<script src="/sdk.js"></script><script src="/operator-sdk.js"></script>
<main id="panel"></main><aside id="outside"></aside><output id="value"></output><output id="presses">0</output>
<script>
window.events=[];workspaceBridge.subscribe(e=>events.push(e));
var panel=document.querySelector('#panel'), outside=document.querySelector('#outside');
var object={fields:['Region'],rows:[{cells:['West'],sources:[]}]};
var rev={at:'2026-12-04T12:00:00Z',object},record={id:'private-record',revisions:[rev],revisionIndex:0};
window.ctx={record,rev,object};
window.choice=OperatorSDK.allowLocal(OperatorSDK.select('Region',[{value:'west',label:'West'},{value:'east',label:'East'},{value:'',label:'All regions'}],'west',value=>{document.querySelector('#value').textContent=value; }));
panel.append(choice);
window.localButton=OperatorSDK.allowLocal(OperatorSDK.button('Show details',()=>{document.querySelector('#presses').textContent=String(Number(document.querySelector('#presses').textContent)+1);}));panel.append(localButton);
window.forbidden=OperatorSDK.button('Export CSV',()=>{throw Error('Forbidden callback executed');});panel.append(forbidden);
outside.append(OperatorSDK.allowLocal(OperatorSDK.button('Show details',()=>{throw Error('Outside callback executed');})));
window.surface=OperatorSDK.createSurface(ctx,panel);OperatorSDK.mountAgent(ctx,panel);
</script></body></html>`;

async function startModel() {
  const cache=join(homedir(),'Library/Caches/DecisionsHarness/inference');
  const binary=join(cache,'llama-b12962','llama-server'),gguf=join(cache,'answer4.gguf');
  await access(binary);await access(gguf);
  const probe=createServer();await new Promise(ok=>probe.listen(0,'127.0.0.1',ok));const port=probe.address().port;await new Promise(ok=>probe.close(ok));
  const token=randomUUID();
  const child=spawn(binary,['-m',gguf,'--alias','Qwen3-4B-Instruct-2507','--host','127.0.0.1','--port',String(port),'--api-key',token,'-c','4096','-np','1'],{stdio:'ignore',cwd});
  const base='http://127.0.0.1:'+port;
  try {
    for(let i=0;i<240;i++) {
      if(child.exitCode!==null) throw Error('Local model exited.');
      const response=await fetch(base+'/health',{headers:{Authorization:'Bearer '+token}}).catch(()=>null);
      if(response?.ok) return {child,call:{async complete({messages,schema,maxTokens},signal){
        const response=await fetch(base+'/v1/chat/completions',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify({model:'Qwen3-4B-Instruct-2507',messages,temperature:0,max_tokens:maxTokens,response_format:{type:'json_schema',json_schema:{name:'interaction',strict:true,schema}}}),signal});
        if(!response.ok) throw Error('Inference failed: '+await response.text());
        const body=await response.json(),choice=body.choices?.[0];
        if(choice?.finish_reason!=='stop'||!choice.message?.content) throw Error('Incomplete model output.');
        return {content:choice.message.content};
      }}};
      await new Promise(ok=>setTimeout(ok,250));
    }
    throw Error('Local model startup timed out.');
  } catch(error) {child.kill();throw error;}
}

test('actual beta.23 bridge: keyboard, scoped refs, actions, readback and real-model loop', {skip:process.env.SDK_BROWSER!=='1',timeout:180000},async()=>{
  const bundle=await readFile(new URL('./sdk.js',import.meta.url),'utf8');
  const model=process.env.SDK_LIVE==='1'?await startModel():null;
  const plans=[];
  const server=createServer(async(req,res)=>{
    try {
      if(req.method==='POST'&&req.url==='/api/interactions/plan') {
        if(!model) throw Error('Real model not enabled.');
        const chunks=[];for await(const chunk of req)chunks.push(chunk);
        const input=JSON.parse(Buffer.concat(chunks).toString());
        const plan=await planInteraction(input,model.call,AbortSignal.timeout(60000));plans.push({controls:input.controls,history:input.history,plan});
        res.setHeader('Content-Type','application/json');res.end(JSON.stringify(plan));return;
      }
      const body=req.url==='/'?html:req.url==='/sdk.js'?bundle:req.url==='/operator-sdk.js'?source:req.url==='/interaction-agent.mjs'?await readFile(new URL('./interaction-agent.mjs',import.meta.url),'utf8'):null;
      res.writeHead(body===null?404:200,{'Content-Type':req.url==='/'?'text/html':'text/javascript'});res.end(body||'Not found');
    } catch(error){res.writeHead(400,{'Content-Type':'application/json'});res.end(JSON.stringify({error:error.message}));}
  });
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
  try {
    const url='http://127.0.0.1:'+server.address().port;
    const python=String.raw`
import json,sys
from playwright.sync_api import sync_playwright
with sync_playwright() as driver:
    browser=driver.chromium.launch(channel='chrome')
    page=browser.new_page()
    errors=[]
    page.on('pageerror',lambda error:errors.append(str(error)))
    page.goto(sys.argv[1])
    page.wait_for_function("workspaceBridge.snapshot().some(c=>c.component==='select')")
    print('SDK snapshot',json.dumps(page.evaluate('workspaceBridge.snapshot()')))
    controls=page.evaluate('surface.snapshot()')
    assert len(controls)==2,controls
    assert len([c for c in controls if c['label']=='Show details'])==1
    choice=next(c for c in controls if c['component']=='select')
    assert {i['value'] for i in choice['items']}=={'west','east','__operator_empty__'},choice
    page.locator('ui-select-trigger button').focus()
    page.keyboard.press('ArrowDown')
    page.keyboard.press('End')
    page.keyboard.press('Enter')
    page.wait_for_function("choice.value === '__operator_empty__'")
    assert page.locator('#value').inner_text()==''
    result=page.evaluate("async ref=>surface.act({kind:'act',ref,action:'setValue',value:'east',message:''})",choice['ref'])
    assert result['ok'],result
    assert page.evaluate('choice.value')=='east'
    assert page.locator('#value').inner_text()=='east'
    assert any(e['source']=='agent' and e['value']=='east' for e in page.evaluate('events'))
    local=next(c for c in controls if c['component']=='button')
    assert page.evaluate("async ref=>(await surface.act({ref,action:'press',value:null})).ok",local['ref'])
    assert page.locator('#presses').inner_text()=='1'
    for ref in page.evaluate("workspaceBridge.snapshot().filter(c=>c.label==='Export CSV'||(c.label==='Show details'&&!document.querySelector('#panel').contains(workspaceElementOf(c.ref)))).map(c=>c.ref)"):
        assert page.evaluate("async ref=>{try{await surface.act({ref,action:'press',value:null});return false;}catch(e){return true;}}",ref)
    if sys.argv[2]=='live':
        page.get_by_text('Operate this surface',exact=True).click()
        page.get_by_label('One local action').fill('Select West in Region.')
        page.get_by_role('button',name='Run local command',exact=True).click()
        page.wait_for_function("document.querySelector('[role=status]').textContent.startsWith('Applied:') || document.querySelector('[role=status]').textContent.startsWith('Not completed:')",timeout=90000)
        status=page.locator('[role=status]').inner_text()
        assert status.startswith('Applied:'),status
        assert page.evaluate('choice.value')=='west',(status,page.evaluate('choice.value'))
        assert page.locator('#value').inner_text()=='west'
        print('Real model result',status)
    # A callback may rerender its panel. The old scope must never claim it is current.
    page.evaluate("choice.addEventListener('valuechange',()=>queueMicrotask(()=>panel.replaceWith(document.createElement('main'))),{once:true})")
    result=page.evaluate("async ref=>{try{await surface.act({ref,action:'setValue',value:'east'});await surface.snapshot();return 'stale success';}catch(e){return e.message;}}",choice['ref'])
    # Ensure a change occurs even in the non-live run, where east is already selected.
    if result=='stale success':
        result=page.evaluate("async ref=>{try{await surface.act({ref,action:'setValue',value:'west'});await surface.snapshot();return 'stale success';}catch(e){return e.message;}}",choice['ref'])
    assert 'open object changed' in result,result
    assert not errors,errors
    print('Keyboard, agent-source event, scope exclusion, readback and stale rerender checks passed')
    browser.close()
`;
    const result=await exec('python3',['-c',python,url,model?'live':'offline'],{cwd,timeout:150000,maxBuffer:1000000}).catch(error=>{console.log('Plan diagnostics:',JSON.stringify(plans));throw error;});
    console.log(result.stdout);
    if(model){assert.equal(plans.length,1);assert.equal(plans[0].plan.kind,'act');assert.equal(plans[0].plan.value,'west');console.log('Real model plan/readback:',JSON.stringify(plans));}
  } finally {await new Promise(ok=>server.close(ok));model?.child.kill();}
});
