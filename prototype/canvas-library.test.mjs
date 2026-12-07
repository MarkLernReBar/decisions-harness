// Canvas library — focused tests. Run: node --test prototype/canvas-library.test.mjs
//
// Synthetic data only. The local service is stubbed here so parsing, mapping,
// storage and the prepare contract can be exercised precisely; the browser test
// (canvas-library.test.py) drives the real UI against the real local model.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const source=readFileSync(new URL('./canvas-library.js',import.meta.url),'utf8');
/* The file is a classic script, so it is loaded the way the page loads it. Same
   realm keeps array and object assertions honest. */
const browserWindow={crypto:globalThis.crypto,location:{origin:'https://workspace.example.test',pathname:'/',search:'',hash:''}};
const moduleShim={exports:{}};
const factory=new Function('window','module','crypto','URL','AbortSignal','console',source+'\nreturn module.exports;');
const Canvas=factory(browserWindow,moduleShim,globalThis.crypto,URL,AbortSignal,console);
const core=Canvas.core;

function memoryStorage(initial) {
  const data=new Map(Object.entries(initial||{}));
  return {
    getItem:key=>data.has(key)?data.get(key):null,
    setItem:(key,value)=>{data.set(key,String(value))},
    removeItem:key=>{data.delete(key)},
    dump:()=>Object.fromEntries(data)
  };
}
function jsonResponse(body,contentType='application/json') {
  const text=typeof body==='string'?body:JSON.stringify(body);
  return {ok:true,status:200,headers:{get:name=>name.toLowerCase()==='content-type'?contentType:null},text:async()=>text,json:async()=>JSON.parse(text)};
}
function failResponse(status,body='') {
  return {ok:false,status,headers:{get:()=>null},text:async()=>body};
}

const DEALS=[
  {id:'D-1',account:'Northwind Logistics',owner:'Priya Shah',stage:'Negotiation',amount:48000,renewal:true},
  {id:'D-2',account:'Cobalt Health',owner:'Priya Shah',stage:'Renewal',amount:12000,renewal:true},
  {id:'D-3',account:'Harborline Foods',owner:'Leo Kim',stage:'Discovery',amount:9000,renewal:false}
];
const CONNECTOR={
  id:'cnx-fixture',
  kind:'connector',
  name:'Open renewals',
  purpose:'Which renewals are in play this quarter',
  semantics:'One row is an open deal, not yet booked.',
  url:'https://reports.example.test/open-renewals',
  path:[],
  key:'id',
  fields:[{source:'id',label:'Deal'},{source:'account',label:'Account'},{source:'owner',label:'Owner'}],
  disabled:false,
  useOnce:false,
  createdAt:'2026-12-01T00:00:00.000Z',
  updatedAt:'2026-12-01T00:00:00.000Z'
};
function storeConnector(extra) {
  return memoryStorage({[core.STORAGE_KEY]:JSON.stringify({version:1,connectors:[Object.assign({},CONNECTOR,extra||{})],memories:[]})});
}
function selectStub(ids) {
  const calls=[];
  const fetch=async (url,options)=>{
    calls.push({url,options});
    if(url==='/api/canvas/select') return jsonResponse({ids});
    throw new Error('unexpected request '+url);
  };
  return {fetch,calls};
}

/* ------------------------------------------------------------------ CSV */

test('CSV: quoted commas, escaped quotes, embedded newlines and CRLF',()=>{
  const body='id,note\r\nD-1,"Said ""ship it"", then paused"\r\nD-2,"line one\nline two"\r\n';
  const snapshot=core.readSnapshot(body,'text/csv');
  assert.equal(snapshot.kind,'csv');
  assert.equal(snapshot.collections[0].recordCount,2);
  const first=snapshot.collections[0].preview[0];
  assert.equal(first.note,'Said "ship it", then paused');
  assert.equal(snapshot.data[1].note,'line one\nline two');
});

test('CSV: tab and semicolon delimiters, ragged rows and duplicate headers',()=>{
  const tabs=core.readSnapshot('a\tb\n1\t2\n3\t4\n','text/plain');
  assert.equal(tabs.delimiter,'\t');
  assert.equal(tabs.collections[0].recordCount,2);
  const semi=core.readSnapshot('a;b\n1;2\n','text/plain');
  assert.equal(semi.delimiter,';');
  const ragged=core.readSnapshot('a,b\n1,2,3\n4\n','text/csv');
  assert.equal(ragged.ragged,1);
  assert.deepEqual(ragged.data[0],{a:'1',b:'2'});
  assert.deepEqual(ragged.data[1],{a:'4',b:''});
  const dupes=core.readSnapshot('name,name,\nA,B,C\n','text/csv');
  assert.deepEqual(dupes.collections[0].fields,['name','name (2)','column 3']);
});

test('CSV: plain text and header-only responses are refused with a reason',()=>{
  assert.throws(()=>core.readSnapshot('just a sentence\nand another','text/plain'),/plain text/);
  assert.throws(()=>core.readSnapshot('a,b\n','text/csv'),/no data rows/);
  assert.throws(()=>core.readSnapshot('   ','text/csv'),/empty response/);
});

test('CSV writer quotes cells that need it and round-trips through the reader',()=>{
  const header=['Deal','Note'];
  const rows=[['D-1','Said "go", then stopped'],['D-2','plain'],['D-3','  padded  ']];
  const text=core.writeCsv(header,rows);
  const back=core.readSnapshot(text,'text/csv');
  assert.deepEqual(back.data[0],{Deal:'D-1',Note:'Said "go", then stopped'});
  assert.deepEqual(back.data[2],{Deal:'D-3',Note:'  padded  '});
});

/* ----------------------------------------------------------------- JSON */

test('JSON: root array, envelope discovery, scalar fields only, shallow preview',()=>{
  const rootArray=core.readSnapshot(JSON.stringify(DEALS),'application/json');
  assert.equal(rootArray.kind,'json');
  assert.deepEqual(rootArray.collections[0].path,[]);
  assert.deepEqual(rootArray.collections[0].fields,['id','account','owner','stage','amount','renewal']);
  assert.equal(rootArray.collections[0].preview.length,3);
  assert.equal(rootArray.data.length,3);

  const envelope=core.readSnapshot(JSON.stringify({meta:{page:2},data:{rows:DEALS}}),'application/json');
  assert.deepEqual(envelope.collections[0].path,['data','rows']);
  assert.equal(envelope.collections[0].recordCount,3);

  const nestedObjects=core.readSnapshot(JSON.stringify([{id:'A',deep:{nested:1},tags:['x'],ok:true}]),'application/json');
  assert.deepEqual(nestedObjects.collections[0].fields,['id','ok']);

  assert.throws(()=>core.readSnapshot(JSON.stringify({count:0,note:'no rows'}),'application/json'),/no array of records/);
});

test('JSON: an invalid or shapeless body fails rather than becoming a table',()=>{
  assert.throws(()=>core.readSnapshot('{"a":1','application/json'),/not valid JSON/);
  assert.throws(()=>core.readSnapshot('[1,2,3]','application/json'),/no records/);
});

/* ------------------------------------------------------------------- URL */

test('endpoint rules: https or loopback http only, no credentials, no redirects, no URL secrets',()=>{
  assert.equal(core.normalizeUrl('https://reports.example.test/x.json').ok,true);
  assert.equal(core.normalizeUrl('http://127.0.0.1:8080/rows').ok,true);
  assert.equal(core.normalizeUrl('http://localhost:8080/rows').ok,true);
  assert.equal(core.normalizeUrl('http://[::1]:8080/rows').ok,true);
  assert.equal(core.normalizeUrl('http://reports.example.test/x').ok,false);
  assert.equal(core.normalizeUrl('http://192.168.1.10/x').ok,false);
  assert.equal(core.normalizeUrl('https://user:pass@example.test/x').ok,false);
  assert.equal(core.normalizeUrl('https://example.test/x#frag').ok,false);
  assert.equal(core.normalizeUrl('javascript:alert(1)').ok,false);
  assert.equal(core.normalizeUrl('data:text/csv,a,b').ok,false);
  assert.equal(core.normalizeUrl('file:///etc/passwd').ok,false);
  assert.match(core.normalizeUrl('https://example.test/x?token=abc').message,/secret/);
  assert.match(core.normalizeUrl('https://example.test/x?api_key=abc').message,/secret/);
  assert.equal(core.normalizeUrl('not a url').ok,false);
});

/* -------------------------------------------------------------- crm sandbox */

test('the sandbox is recognised by its exact same-origin address only',()=>{
  const sandbox=core.sandboxUrl();
  assert.equal(sandbox,'https://workspace.example.test/api/crm-sandbox/deals');
  assert.equal(core.isSandboxUrl(sandbox),true);
  assert.equal(core.isSandboxUrl(sandbox+'?page=2'),false);
  assert.equal(core.isSandboxUrl(sandbox+'/'),false);
  assert.equal(core.isSandboxUrl('https://other.example.test/api/crm-sandbox/deals'),false);
  assert.equal(core.isSandboxUrl('https://workspace.example.test/api/crm-sandbox/other'),false);
});

test('only an explicitly chosen sandbox read carries browser credentials',async()=>{
  const seen=[];
  const fetch=async (url,options)=>{ seen.push({url,credentials:options.credentials,redirect:options.redirect}); return jsonResponse(DEALS); };
  const sandbox=core.sandboxUrl();
  await core.fetchText(sandbox,{fetch},null,{sandbox:true});
  await core.fetchText('https://reports.example.test/open-renewals',{fetch},null,{sandbox:true});
  await core.fetchText(sandbox,{fetch},null,{});
  assert.deepEqual(seen.map(entry=>entry.credentials),['same-origin','omit','omit']);
  assert.deepEqual(seen.map(entry=>entry.redirect),['error','error','error']);
});

test('a read resolved from a description never acquires the sandbox session',async()=>{
  const sandbox=core.sandboxUrl();
  const seen=[];
  const fetch=async (url,options)=>{
    seen.push({url,credentials:options.credentials});
    if(url==='https://workspace.example.test/openapi.json'){
      return jsonResponse({openapi:'3.1.0',paths:{'/api/crm-sandbox/deals':{get:{operationId:'listDeals'}}}});
    }
    return jsonResponse(DEALS);
  };
  const snapshot=await core.fetchSnapshot('https://workspace.example.test/openapi.json',{
    fetch,canvasApi:{async resolve(){return {url:'/api/crm-sandbox/deals',operation:'GET deals'}}}
  },null,{task:'deals'});
  assert.deepEqual(seen.map(entry=>entry.credentials),['omit','omit']);
  assert.equal(snapshot.url,sandbox);
  assert.equal(snapshot.collections[0].recordCount,3);
});

test('a 401 is a sandbox reauthorization problem only for the sandbox resource',async()=>{
  const sandbox=core.sandboxUrl();
  const unauthorized=async ()=>failResponse(401,'');
  await assert.rejects(()=>core.fetchText(sandbox,{fetch:unauthorized},null,{sandbox:true}),error=>{
    assert.equal(error.kind,'sandbox-auth');
    assert.equal(error.status,401);
    assert.match(error.message,/\/crm-sandbox/);
    assert.match(error.message,/authorize read access/i);
    assert.match(error.message,/reconnect/i);
    return true;
  });
  await assert.rejects(()=>core.fetchText(sandbox,{fetch:unauthorized},null,{}),error=>{
    assert.equal(error.kind,'status');
    assert.equal(error.status,401);
    return true;
  });
  await assert.rejects(()=>core.fetchText('https://reports.example.test/open-renewals',{fetch:unauthorized},null,{sandbox:true}),error=>{
    assert.equal(error.kind,'status');
    return true;
  });
});

test('a saved sandbox definition is reread with credentials and a 401 names the reauthorization step',async()=>{
  const sandbox=core.sandboxUrl();
  const calls=[];
  const fetch=async (url,options)=>{
    calls.push({url,credentials:options.credentials});
    if(url==='/api/canvas/select') return jsonResponse({ids:[CONNECTOR.id]});
    return failResponse(401,'');
  };
  const result=await Canvas.prepare({prompt:'Deals by stage and amount?'},{storage:storeConnector({url:sandbox,sandbox:true}),fetch});
  const read=calls.find(entry=>entry.url===sandbox);
  assert.equal(read.credentials,'same-origin');
  assert.equal(result.state,'incomplete');
  const note=result.notes.find(entry=>entry.kind==='unavailable');
  assert.equal(note.reason,'sandbox-auth');
  assert.match(note.message,/authorize read access/i);
  assert.match(note.message,/reconnect/i);
  assert.match(note.repair,/\/crm-sandbox/);
});

test('a definition that merely resolved to the sandbox path never carries the session',async()=>{
  const sandbox=core.sandboxUrl();
  const calls=[];
  const fetch=async (url,options)=>{
    calls.push({url,credentials:options.credentials});
    if(url==='/api/canvas/select') return jsonResponse({ids:[CONNECTOR.id]});
    return jsonResponse(DEALS);
  };
  /* Saved without the sandbox marker: it came from a description, not the deep link. */
  const result=await Canvas.prepare({prompt:'Deals by stage and amount?'},{storage:storeConnector({url:sandbox}),fetch});
  assert.equal(result.sources.length,1);
  assert.equal(calls.find(entry=>entry.url===sandbox).credentials,'omit');
});

test('the sandbox marker only survives for the exact sandbox resource',()=>{
  const sandbox=core.sandboxUrl();
  const kept=core.readConnector(Object.assign({},CONNECTOR,{url:sandbox,sandbox:true}));
  assert.equal(kept.sandbox,true);
  const other=core.readConnector(Object.assign({},CONNECTOR,{url:'https://reports.example.test/rows',sandbox:true}));
  assert.equal(other.sandbox,false);
  assert.equal(core.readConnector(CONNECTOR).sandbox,false);
});

/* --------------------------------------------------------------- snapshot */

test('collection resolution and schema drift are reported, never as "no matches"',()=>{
  const fresh=core.readSnapshot(JSON.stringify({data:{rows:DEALS}}),'application/json');
  const connector=Object.assign({},CONNECTOR,{path:['data','rows']});
  const ok=core.validateSaved(fresh,connector);
  assert.equal(ok.ok,true);
  assert.equal(ok.rows.length,3);
  assert.equal(ok.total,3);

  const moved=core.validateSaved(core.readSnapshot(JSON.stringify({items:DEALS}),'application/json'),connector);
  assert.equal(moved.ok,false);
  assert.match(moved.message,/not in the current response/);

  const renamed=core.validateSaved(core.readSnapshot(JSON.stringify({data:{rows:DEALS.map(row=>({deal:row.id,account:row.account}))}}),'application/json'),connector);
  assert.equal(renamed.ok,false);
  assert.match(renamed.message,/"id" is missing/);

  const dropped=core.validateSaved(core.readSnapshot(JSON.stringify({data:{rows:DEALS.map(row=>({id:row.id,account:row.account}))}}),'application/json'),connector);
  assert.equal(dropped.ok,true);
  assert.deepEqual(dropped.missingFields,['owner']);

  const empty=core.validateSaved(core.readSnapshot(JSON.stringify({data:{rows:[]}}),'application/json'),connector);
  assert.equal(empty.ok,false);
});

/* ------------------------------------------------------------------- plan */

test('a plan must name this response, an observed identity and an observed field',()=>{
  const snapshot=core.readSnapshot(JSON.stringify(DEALS),'application/json');
  const collection=snapshot.collections[0];
  const good=core.readPlan({name:'Open renewals',purpose:'Renewals',path:[],key:'id',fields:[{source:'account',label:'Account'}]},snapshot,collection);
  assert.equal(good.key,'id');
  assert.deepEqual(good.fields,[{source:'account',label:'Account'}]);
  assert.equal(core.readPlan({name:'x',path:[],key:'id',fields:[{source:'account'}]},snapshot,collection).fields[0].label,'account');
  assert.throws(()=>core.readPlan({name:'x',path:[],key:'nope',fields:[{source:'account'}]},snapshot,collection),/identity field/);
  assert.throws(()=>core.readPlan({name:'x',path:['other'],key:'id',fields:[{source:'account'}]},snapshot,collection),/does not contain/);
  assert.throws(()=>core.readPlan({name:'x',path:[],key:'id',fields:[]},snapshot,collection),/maps no fields/);
  assert.throws(()=>core.readPlan(null,snapshot,collection),/no plan/);
  const long=core.readPlan({name:'n'.repeat(200),path:[],key:'id',fields:[{source:'id',label:'Deal'}]},snapshot,collection);
  assert.equal(long.name.length,Canvas.LIMITS.NAME_MAX);
});

test('a plan request carries only the observed collection candidates',()=>{
  const snapshot=core.readSnapshot(JSON.stringify({data:{rows:DEALS}}),'application/json');
  const request=core.planRequest('Which renewals matter?',snapshot,snapshot.collections[0]);
  assert.equal(request.task,'Which renewals matter?');
  assert.deepEqual(request.collections[0].path,['data','rows']);
  assert.deepEqual(request.collections[0].fields.slice(0,2),['id','account']);
  assert.equal(request.collections[0].preview.length,3);
  assert.equal(JSON.stringify(request).includes('https://'),false);
});

/* ---------------------------------------------------------------- storage */

test('stored sources round-trip; unusable entries are skipped and bad JSON is kept',()=>{
  const storage=memoryStorage();
  const connector=core.readConnector(CONNECTOR);
  const memory=core.readMemory({id:'mem-1',name:'Owner policy',text:'Priya owns renewals.'});
  const library={version:1,connectors:[connector],memories:[memory]};
  assert.equal(core.writeLibrary(storage,library),true);
  const back=core.readLibrary(storage);
  assert.equal(back.connectors.length,1);
  assert.equal(back.memories.length,1);
  assert.equal(back.connectors[0].url,CONNECTOR.url);

  assert.equal(core.readConnector(Object.assign({},CONNECTOR,{url:'http://example.test/x'})),null);
  assert.equal(core.readConnector(Object.assign({},CONNECTOR,{fields:[]})),null);
  assert.equal(core.readMemory({name:'x',text:''}),null);

  const broken=memoryStorage({[core.STORAGE_KEY]:'{not json'});
  const recovered=core.readLibrary(broken);
  assert.equal(recovered.connectors.length,0);
  assert.match(recovered.recovered,/could not be read/);
  assert.equal(broken.dump()[core.STORAGE_KEY+'.recovered'],'{not json');
});

/* --------------------------------------------------------------- prepare */

function prepareDeps({selectIds, snapshots, onSnapshot, memory, connector, extraFetch}) {
  const storage=memoryStorage(memory||{[core.STORAGE_KEY]:JSON.stringify({version:1,connectors:[connector||CONNECTOR],memories:[]})});
  const calls=[];
  const fetch=async (url,options)=>{
    calls.push({url,options});
    if(url==='/api/canvas/select') return jsonResponse({ids:selectIds});
    if(typeof snapshots==='function') return snapshots(url,options,calls);
    if(snapshots) return snapshots;
    throw Object.assign(new TypeError('Failed to fetch'),{name:'TypeError'});
  };
  const deps={storage,fetch};
  if(onSnapshot) onSnapshot(calls);
  return {deps,storage,calls,fetch};
}

test('prepare fetches current rows, maps the saved fields and reports the sample it read',async()=>{
  const {deps,calls}=prepareDeps({selectIds:[CONNECTOR.id],snapshots:async()=>jsonResponse(DEALS)});
  const seen=[],statuses=[],previews=[];
  const result=await Canvas.prepare({
    prompt:'Which renewals are in play?',
    onStatus:message=>statuses.push(message),
    onPreview:source=>previews.push(source)
  },deps);

  assert.equal(result.sources.length,1);
  const [source]=result.sources;
  assert.match(source.id,/^cnx-[0-9a-f]{8}-/);
  assert.match(source.title,/^Open renewals · 3 rows$/);
  assert.equal(source.text,'Deal,Account,Owner\nD-1,Northwind Logistics,Priya Shah\nD-2,Cobalt Health,Priya Shah\nD-3,Harborline Foods,Leo Kim');
  assert.ok(source.text.split('\n').length===4);
  assert.equal(result.skillId,undefined);
  assert.deepEqual(result.notes,[]);
  assert.equal(previews.length,1);
  assert.deepEqual(previews[0],source);
  assert.ok(statuses.some(message=>/3 current records read/.test(message)));

  const connectorCall=calls.find(call=>call.url===CONNECTOR.url);
  assert.equal(connectorCall.options.method,'GET');
  assert.equal(connectorCall.options.credentials,'omit');
  assert.equal(connectorCall.options.redirect,'error');
  assert.equal(connectorCall.options.redirect,'error');
  assert.equal(connectorCall.options.headers.Authorization,undefined);
  const selectCall=calls.find(call=>call.url==='/api/canvas/select');
  assert.equal(selectCall.options.credentials,'omit');
  const selectBody=JSON.parse(selectCall.options.body);
  assert.equal(selectBody.prompt,'Which renewals are in play?');
  assert.deepEqual(selectBody.catalog,[{id:CONNECTOR.id,kind:'connector',name:'Open renewals',description:'Open renewals — Which renewals are in play this quarter · One row is an open deal, not yet booked.'}]);
  assert.ok(seen.length>=0);
});

test('every run re-reads the endpoint: changed rows change the text and the id',async()=>{
  let version=0;
  const {deps}=prepareDeps({
    selectIds:[CONNECTOR.id],
    snapshots:async()=>jsonResponse(version++===0?DEALS:DEALS.map(row=>row.id==='D-2'?Object.assign({},row,{stage:'Closed won'}):row))
  });
  const first=await Canvas.prepare({prompt:'Renewals?'},deps);
  const second=await Canvas.prepare({prompt:'Renewals?'},deps);
  assert.notEqual(first.sources[0].id,second.sources[0].id);
  assert.match(first.sources[0].text,/Cobalt Health,Priya Shah/);
  assert.ok(!first.sources[0].text.includes('Closed won'));
  assert.ok(!second.sources[0].text.includes('Closed won')); /* stage is not mapped */
  const third=await Canvas.prepare({prompt:'Renewals?'},deps);
  assert.notEqual(third.sources[0].id,second.sources[0].id);
});

test('no matches and an unavailable endpoint are different results',async()=>{
  const none=await Canvas.prepare({prompt:'Draft a hiring plan'},prepareDeps({selectIds:[]}).deps);
  assert.deepEqual(none.sources,[]);
  assert.equal(none.notes[0].kind,'no-match');

  const down=prepareDeps({selectIds:[CONNECTOR.id],snapshots:async()=>{throw new TypeError('Failed to fetch')}});
  const statuses=[];
  const failed=await Canvas.prepare({prompt:'Renewals?',onStatus:message=>statuses.push(message)},down.deps);
  assert.deepEqual(failed.sources,[]);
  assert.equal(failed.notes[0].kind,'unavailable');
  assert.match(failed.notes[0].message,/Open renewals is unavailable: Could not reach reports\.example\.test\./);
  assert.match(failed.notes[0].message,/CORS/);
  assert.ok(statuses.some(message=>/is unavailable/.test(message)));
  assert.ok(!statuses.some(message=>/No saved source matched/.test(message)));

  const bad=await Canvas.prepare({prompt:'Renewals?'},prepareDeps({selectIds:[CONNECTOR.id],snapshots:async()=>failResponse(503,'busy')}).deps);
  assert.match(bad.notes[0].message,/answered 503/);

  const unreadable=await Canvas.prepare({prompt:'Renewals?'},prepareDeps({selectIds:[CONNECTOR.id],snapshots:async()=>jsonResponse('<html>login</html>','text/html')}).deps);
  assert.equal(unreadable.notes[0].kind,'unavailable');
  assert.match(unreadable.notes[0].message,/plain text/);
});

test('a saved schema that moved is unavailable, naming the location',async()=>{
  const moved=prepareDeps({selectIds:[CONNECTOR.id],snapshots:async()=>jsonResponse({payload:{list:DEALS}})});
  const result=await Canvas.prepare({prompt:'Renewals?'},moved.deps);
  assert.deepEqual(result.sources,[]);
  assert.match(result.notes[0].message,/record location \(whole response\) is not in the current response/);

  const missingKey=prepareDeps({selectIds:[CONNECTOR.id],snapshots:async()=>jsonResponse(DEALS.map(row=>({deal:row.id,account:row.account})))});
  const keyless=await Canvas.prepare({prompt:'Renewals?'},missingKey.deps);
  assert.match(keyless.notes[0].message,/"id" is missing/);

  const missingField=prepareDeps({selectIds:[CONNECTOR.id],snapshots:async()=>jsonResponse(DEALS.map(row=>({id:row.id,account:row.account})))});
  const narrowed=await Canvas.prepare({prompt:'Renewals?'},missingField.deps);
  assert.equal(narrowed.sources.length,1);
  assert.equal(narrowed.sources[0].text.split('\n')[0],'Deal,Account');
  assert.equal(narrowed.notes[0].kind,'fields-missing');
  assert.match(narrowed.notes[0].message,/no longer have owner/);
});

test('memory is its own clearly named source, separate from fetched records',async()=>{
  const memoryEntry=core.readMemory({id:'mem-policy',name:'Owner policy',text:'Priya Shah owns every renewal.'});
  const storage=memoryStorage({[core.STORAGE_KEY]:JSON.stringify({version:1,connectors:[CONNECTOR],memories:[memoryEntry]})});
  const calls=[];
  const fetch=async (url,options)=>{
    calls.push({url,options});
    if(url==='/api/canvas/select') return jsonResponse({ids:['mem-policy']});
    throw new Error('no connector should be read');
  };
  const previews=[];
  const result=await Canvas.prepare({prompt:'Who owns renewals?',onPreview:source=>previews.push(source)},{storage,fetch});
  assert.equal(result.sources.length,1);
  assert.match(result.sources[0].id,/^mem-/);
  assert.equal(result.sources[0].title,'Memory · Owner policy');
  assert.equal(result.sources[0].text,'Priya Shah owns every renewal.');
  assert.equal(previews.length,0);
  const catalog=JSON.parse(calls[0].options.body).catalog;
  const memoryEntryInCatalog=catalog.find(entry=>entry.kind==='memory');
  assert.deepEqual(memoryEntryInCatalog,{id:'mem-policy',kind:'memory',name:'Owner policy',description:'Operator memory · Priya Shah owns every renewal.'});
});

test('a saved skill runs only on fresh records from this request',async()=>{
  const skills=[{id:'skl-triage',name:'Trial risk triage',instructions:'Mark trials with no activation call',outcomes:['Needs attention','Fine']}];

  const withRecords=await Canvas.prepare({prompt:'Triage the trial packet',skills},prepareDeps({selectIds:[CONNECTOR.id,'skl-triage'],snapshots:async()=>jsonResponse(DEALS)}).deps);
  assert.equal(withRecords.skillId,'skl-triage');

  const noRecords=prepareDeps({selectIds:['skl-triage'],snapshots:async()=>{throw new TypeError('Failed to fetch')}});
  const skipped=await Canvas.prepare({prompt:'Triage the trial packet',skills},noRecords.deps);
  assert.equal(skipped.skillId,undefined);
  const note=skipped.notes.find(entry=>entry.kind==='skill-skipped');
  assert.match(note.message,/no current records/);

  const memoryOnly=memoryStorage({[core.STORAGE_KEY]:JSON.stringify({version:1,connectors:[],memories:[core.readMemory({name:'Note',text:'Call first.'})]})});
  const memoryFetch=async url=>jsonResponse({ids:['skl-triage']});
  /* A memory id must be chosen too for the memory to be returned; the skill alone
     still needs records, so this proves a note is not a record set. */
  const withOnlySkill=await Canvas.prepare({prompt:'Triage',skills},{storage:memoryOnly,fetch:memoryFetch});
  assert.equal(withOnlySkill.skillId,undefined);
  assert.ok(withOnlySkill.notes.some(entry=>entry.kind==='skill-skipped'));
});

test('an explicit skill is never replaced by the model choice',async()=>{
  const skills=[
    {id:'skl-a',name:'Trial risk triage',instructions:'Mark at-risk trials'},
    {id:'skl-b',name:'Renewal brief',instructions:'Draft a renewal brief'}
  ];
  const result=await Canvas.prepare({prompt:'Run the renewal brief',skills,selectedSkillId:'skl-b'},prepareDeps({selectIds:['skl-a',CONNECTOR.id],snapshots:async()=>jsonResponse(DEALS)}).deps);
  assert.equal(result.skillId,'skl-b');
  assert.equal(result.sources.length,1);
});

test('select refuses to invent ids and a select failure throws',async()=>{
  const invented=await Canvas.prepare({prompt:'Renewals?'},prepareDeps({selectIds:['cnx-not-ours']}).deps);
  assert.deepEqual(invented.sources,[]);
  assert.equal(invented.notes[0].kind,'no-match');

  const storage=storeConnector();
  const brokenFetch=async ()=>failResponse(500,'boom');
  await assert.rejects(()=>Canvas.prepare({prompt:'Renewals?'},{storage,fetch:brokenFetch}),/Choosing saved sources failed \(500\)/);

  const shape=async ()=>({ok:true,status:200,headers:{get:()=>'application/json'},text:async()=>'{"ids":"nope"}',json:async()=>({ids:'nope'})});
  await assert.rejects(()=>Canvas.prepare({prompt:'Renewals?'},{storage,fetch:shape}),/returned no list/);
});

test('a large snapshot is cut to the source budget with an explicit row count',async()=>{
  const many=Array.from({length:3000},(_,index)=>({id:'D-'+index,account:'Account number '+index+' with a fairly long trading name',owner:'Priya Shah'}));
  const prepared=prepareDeps({selectIds:[CONNECTOR.id],snapshots:async()=>jsonResponse(many)});
  const result=await Canvas.prepare({prompt:'Renewals?'},prepared.deps);
  const [source]=result.sources;
  assert.equal(Canvas.LIMITS.SOURCE_TEXT_MAX,40000);
  assert.ok(source.text.length<=Canvas.LIMITS.SOURCE_TEXT_MAX);
  assert.ok(source.text.startsWith('Deal,Account,Owner\n'));
  assert.match(source.title,/· \d+ of 3000 rows$/);
  const note=result.notes.find(entry=>entry.kind==='truncated');
  assert.match(note.message,/\d+ of 3000 rows fit in one source/);
  assert.match(note.repair,/fewer fields|filtered export/);
  const lineCount=source.text.split('\n').length-1;
  assert.ok(lineCount>=100&&lineCount<3000);
});

test('a run stays inside the 16-source and 160000-character limits with an actionable note',async()=>{
  const rows=Array.from({length:3000},(_,index)=>({id:'D-'+index,account:'Account number '+index+' with a fairly long trading name',owner:'Priya Shah'}));
  const connectors=Array.from({length:6},(_,index)=>Object.assign({},CONNECTOR,{id:'cnx-'+index,name:'Source '+index}));
  const storage=memoryStorage({[core.STORAGE_KEY]:JSON.stringify({version:1,connectors,memories:[]})});
  const calls=[];
  const fetch=async (url,options)=>{
    calls.push({url,options});
    if(url==='/api/canvas/select') return jsonResponse({ids:connectors.map(entry=>entry.id)});
    return jsonResponse(rows);
  };
  const result=await Canvas.prepare({prompt:'Renewals?'},{storage,fetch});
  assert.equal(result.state,'incomplete');
  assert.ok(result.sources.length<=Canvas.LIMITS.MAX_SOURCES);
  const total=result.sources.reduce((sum,source)=>sum+source.text.length,0);
  assert.ok(total<=Canvas.LIMITS.MAX_TOTAL_SOURCE_TEXT);
  const budget=result.notes.find(entry=>entry.kind==='limit'&&entry.reason==='budget');
  assert.ok(budget,'one source is left out for the budget');
  assert.match(budget.repair,/Turn off a source|Map fewer fields/);
});

test('use-once entries are turned off after the run that used them',async()=>{
  const once=Object.assign({},CONNECTOR,{useOnce:true});
  const {deps,storage}=prepareDeps({selectIds:[CONNECTOR.id],snapshots:async()=>jsonResponse(DEALS),connector:once});
  const result=await Canvas.prepare({prompt:'Renewals?'},deps);
  assert.equal(result.sources.length,1);
  const saved=JSON.parse(storage.getItem(core.STORAGE_KEY));
  assert.equal(saved.connectors[0].disabled,true);
  assert.equal(saved.connectors[0].useOnce,false);
  assert.ok(result.notes.some(entry=>entry.kind==='used-once'));
});

test('prepare validates its input and stops on abort',async()=>{
  await assert.rejects(()=>Canvas.prepare(null),TypeError);
  await assert.rejects(()=>Canvas.prepare({prompt:'  '}),/needs the operator question/);
  const controller=new AbortController();
  controller.abort();
  const deps={
    storage:memoryStorage({[core.STORAGE_KEY]:JSON.stringify({version:1,connectors:[CONNECTOR],memories:[]})}),
    fetch:async()=>{const error=new Error('aborted');error.name='AbortError';throw error}
  };
  await assert.rejects(()=>Canvas.prepare({prompt:'Renewals?',signal:controller.signal},deps),/aborted|Stopped/);
});

test('prepare reports an empty library without calling the model',async()=>{
  let called=false;
  const result=await Canvas.prepare({prompt:'Renewals?'},{storage:memoryStorage(),fetch:async()=>{called=true}});
  assert.deepEqual(result.sources,[]);
  assert.equal(result.skillId,undefined);
  assert.equal(called,false);
});

test('source ids stay inside the workspace source-id grammar',()=>{
  const storage=memoryStorage();
  const ids=new Set();
  for(let index=0;index<50;index+=1){
    const id=core.takeSnapshotId(storage,'connector',CONNECTOR.id);
    assert.match(id,/^cnx-[a-zA-Z0-9_-]{1,60}$/);
    assert.ok(id.length<=64);
    assert.ok(!ids.has(id));
    ids.add(id);
  }
  const memoryId=core.takeSnapshotId(storage,'memory','mem-policy');
  assert.match(memoryId,/^mem-/);
  assert.ok(memoryId.length<=64);
});

/* ------------------------------------------- pagination, uniqueness, resolve */

test('an indicated partial page fails closed with a specific repair',async()=>{
  const nested=Object.assign({},CONNECTOR,{path:['data'],fields:[{source:'id',label:'Deal'},{source:'account',label:'Account'}]});
  const paged=prepareDeps({selectIds:[CONNECTOR.id],snapshots:async()=>jsonResponse({data:DEALS,has_more:true}),connector:nested});
  const envelope=await Canvas.prepare({prompt:'Renewals?'},paged.deps);
  assert.deepEqual(envelope.sources,[]);
  assert.equal(envelope.state,'incomplete');
  assert.equal(envelope.notes[0].kind,'unavailable');
  assert.equal(envelope.notes[0].reason,'pagination');
  assert.match(envelope.notes[0].message,/more rows exist \(has_more\)/);
  assert.match(envelope.notes[0].repair,/returns every row in one response/);

  const deeper=Object.assign({},nested,{path:['data','records']});
  const cursor=prepareDeps({selectIds:[CONNECTOR.id],snapshots:async()=>jsonResponse({data:{records:DEALS,next:'/v1/rows?page=2'}}),connector:deeper});
  const next=await Canvas.prepare({prompt:'Renewals?'},cursor.deps);
  assert.equal(next.notes[0].reason,'pagination');
  assert.match(next.notes[0].message,/data: next/);

  const finished=prepareDeps({selectIds:[CONNECTOR.id],snapshots:async()=>jsonResponse({data:DEALS,has_more:false,next:null}),connector:nested});
  const complete=await Canvas.prepare({prompt:'Renewals?'},finished.deps);
  assert.equal(complete.sources.length,1);
  assert.equal(complete.state,'complete');

  const linkStub=async url=>{
    if(url==='/api/canvas/select') return jsonResponse({ids:[CONNECTOR.id]});
    return {ok:true,status:200,headers:{get:name=>name.toLowerCase()==='link'?'<https://reports.example.test/x?page=2>; rel="next"':(name.toLowerCase()==='content-type'?'application/json':null)},text:async()=>JSON.stringify(DEALS),json:async()=>DEALS};
  };
  const linked=await Canvas.prepare({prompt:'Renewals?'},{storage:storeConnector(),fetch:linkStub});
  assert.equal(linked.notes[0].reason,'pagination');
  assert.match(linked.notes[0].message,/Link header/);
});

test('duplicate or empty identities fail closed instead of merging rows',async()=>{
  const duplicate=DEALS.concat([Object.assign({},DEALS[0],{account:'Twin account'})]);
  const twins=prepareDeps({selectIds:[CONNECTOR.id],snapshots:async()=>jsonResponse(duplicate)});
  const merged=await Canvas.prepare({prompt:'Renewals?'},twins.deps);
  assert.deepEqual(merged.sources,[]);
  assert.equal(merged.notes[0].reason,'duplicate-key');
  assert.match(merged.notes[0].message,/"D-1" in 2 current rows/);
  assert.match(merged.notes[0].repair,/unique per row/);

  const blank=prepareDeps({selectIds:[CONNECTOR.id],snapshots:async()=>jsonResponse(DEALS.map(row=>row.id==='D-3'?Object.assign({},row,{id:''}):row))});
  const unkeyed=await Canvas.prepare({prompt:'Renewals?'},blank.deps);
  assert.deepEqual(unkeyed.sources,[]);
  assert.match(unkeyed.notes[0].message,/"id" is empty in 1 of 3 current rows/);
});

test('a note always carries a repair the caller can show',async()=>{
  const down=await Canvas.prepare({prompt:'Renewals?'},prepareDeps({selectIds:[CONNECTOR.id],snapshots:async()=>{throw new TypeError('Failed to fetch')}}).deps);
  assert.ok(down.notes[0].repair.length>20);
  const none=await Canvas.prepare({prompt:'Hiring plan'},prepareDeps({selectIds:[]}).deps);
  assert.ok(none.notes[0].repair.length>20);
  const big=await Canvas.prepare({prompt:'Renewals?'},prepareDeps({selectIds:[CONNECTOR.id],snapshots:async()=>jsonResponse(Array.from({length:3000},(_,i)=>({id:'D-'+i,account:'Long account name '+i,owner:'Priya Shah'})))}).deps);
  assert.equal(big.state,'incomplete');
  assert.ok(big.notes.find(entry=>entry.kind==='truncated').repair.length>20);
});

test('a skill may run on caller-attached fresh records without a connector',async()=>{
  const skills=[{id:'skl-triage',name:'Trial risk triage',instructions:'Mark at-risk trials',outcomes:['Needs attention']}];
  const attached=prepareDeps({selectIds:['skl-triage']});
  const result=await Canvas.prepare({prompt:'Triage the attached packet',skills,hasFreshRecords:true},attached.deps);
  assert.equal(result.skillId,'skl-triage');
  assert.deepEqual(result.sources,[]);

  const stale=prepareDeps({selectIds:['skl-triage']});
  const refused=await Canvas.prepare({prompt:'Triage the attached packet',skills},stale.deps);
  assert.equal(refused.skillId,undefined);
  assert.ok(refused.notes.some(entry=>entry.kind==='skill-skipped'));
});

test('an OpenAPI description is resolved, verified and used as the saved address',async()=>{
  const description={openapi:'3.1.0',paths:{'/v1/trials':{get:{operationId:'listTrials'}}}};
  const calls=[];
  const storage=storeConnector({url:'https://reports.example.test/openapi.json'});
  const fetch=async (url,options)=>{
    calls.push({url,options});
    if(url==='/api/canvas/select') return jsonResponse({ids:[CONNECTOR.id]});
    if(url==='https://reports.example.test/openapi.json') return jsonResponse(description);
    if(url==='https://reports.example.test/v1/trials') return jsonResponse(DEALS);
    throw new Error('unexpected '+url);
  };
  const canvasApi={calls:[],async resolve(input){this.calls.push(input);return {url:'/v1/trials',operation:'listTrials'}}};
  const result=await Canvas.prepare({prompt:'Renewals?'},{storage,fetch,canvasApi});
  assert.equal(result.sources.length,1);
  assert.match(result.sources[0].text,/Northwind Logistics/);
  assert.equal(canvasApi.calls.length,1);
  assert.deepEqual(canvasApi.calls[0].document,description);
  assert.equal(canvasApi.calls[0].url,'https://reports.example.test/openapi.json');
  assert.equal(canvasApi.calls[0].task,'Renewals?');
  assert.ok(result.notes.some(entry=>entry.kind==='resolved'&&entry.message.includes('listTrials')));
  assert.equal(result.state,'complete');

  const crossOrigin={async resolve(){return {url:'https://elsewhere.test/rows',operation:'x'}}};
  const ignored=await Canvas.prepare({prompt:'Renewals?'},{storage,fetch:async url=>url==='/api/canvas/select'?jsonResponse({ids:[CONNECTOR.id]}):jsonResponse(description),canvasApi:crossOrigin});
  assert.deepEqual(ignored.sources,[]);
  assert.equal(ignored.notes[0].reason,'schema');
  assert.match(ignored.notes[0].message,/API description, not records/);
  assert.match(ignored.notes[0].message,/not on this endpoint's origin/);
});

test('a resolution that returns no records falls back to the address the operator entered',async()=>{
  const data=DEALS;
  const fetch=async url=>{
    if(url==='/api/canvas/select') return jsonResponse({ids:[CONNECTOR.id]});
    if(url==='https://reports.example.test/openapi.json') return jsonResponse(data);
    if(url==='https://reports.example.test/v1/trials') return jsonResponse({items:[],meta:{}});
    throw new Error('unexpected '+url);
  };
  const canvasApi={async resolve(){return {url:'/v1/trials',operation:'listTrials'}}};
  const result=await Canvas.prepare({prompt:'Renewals?'},{storage:storeConnector({url:'https://reports.example.test/openapi.json'}),fetch,canvasApi});
  assert.equal(result.sources.length,1);
  assert.match(result.sources[0].text,/Northwind Logistics/);
});

/* --------------------------------------------- stable identity and required sources */

test('every prepared source carries a stable capability binding, not its title',async()=>{
  const memoryEntry=core.readMemory({id:'mem-policy',name:'Owner policy',text:'Priya Shah owns renewals.'});
  const storage=memoryStorage({[core.STORAGE_KEY]:JSON.stringify({version:1,connectors:[CONNECTOR],memories:[memoryEntry]})});
  const fetch=async (url)=>{
    if(url==='/api/canvas/select') return jsonResponse({ids:[CONNECTOR.id,'mem-policy']});
    return jsonResponse(DEALS);
  };
  const result=await Canvas.prepare({prompt:'Renewals?'},{storage,fetch});
  assert.equal(result.sources.length,2);
  assert.deepEqual(result.bindings,result.sources.map(source=>({
    sourceId:source.id,
    capabilityId:source.capabilityId,
    kind:source.title.startsWith('Memory · ')?'memory':'connector'
  })));
  assert.equal(result.bindings[0].capabilityId,'mem-policy');
  assert.equal(result.bindings[0].kind,'memory');
  assert.equal(result.bindings[1].capabilityId,CONNECTOR.id);
  assert.equal(result.bindings[1].kind,'connector');
  assert.match(result.bindings[1].sourceId,/^cnx-/);
  /* A rename keeps the same capabilityId: the title is not the identity. */
  const renamed=storage;
  const saved=JSON.parse(renamed.getItem(core.STORAGE_KEY));
  saved.connectors[0].name='Renamed source';
  renamed.setItem(core.STORAGE_KEY,JSON.stringify(saved));
  const again=await Canvas.prepare({prompt:'Renewals?'},{storage:renamed,fetch});
  assert.equal(again.bindings[1].capabilityId,CONNECTOR.id);
  assert.notEqual(again.bindings[1].sourceId,result.bindings[1].sourceId);
});

test('a linked skill forces its source, and reports a missing or disabled one instead of running',async()=>{
  const skills=[{id:'skl-triage',name:'Trial risk triage',instructions:'Mark at-risk trials',outcomes:['Needs attention']}];

  // The selector chooses nothing, but a linked source must still be read.
  const forced=await Canvas.prepare({prompt:'Renewals?',skills,selectedSkillId:'skl-triage',requiredConnectorIds:[CONNECTOR.id]},prepareDeps({selectIds:[],snapshots:async()=>jsonResponse(DEALS)}).deps);
  assert.equal(forced.sources.length,1);
  assert.equal(forced.bindings[0].capabilityId,CONNECTOR.id);
  assert.equal(forced.skillId,'skl-triage');

  const disabled=prepareDeps({selectIds:[],snapshots:async()=>jsonResponse(DEALS),connector:Object.assign({},CONNECTOR,{disabled:true})});
  const off=await Canvas.prepare({prompt:'Renewals?',skills,requiredConnectorIds:[CONNECTOR.id]},disabled.deps);
  assert.deepEqual(off.sources,[]);
  assert.equal(off.skillId,undefined);
  assert.equal(off.state,'incomplete');
  assert.equal(off.notes[0].reason,'required-missing');
  assert.match(off.notes[0].message,/turned off/);
  assert.match(off.notes[0].repair,/Turn that source back on/);

  const absent=await Canvas.prepare({prompt:'Renewals?',skills,selectedSkillId:'skl-triage',requiredConnectorIds:['cnx-never-saved']},prepareDeps({selectIds:[],snapshots:async()=>jsonResponse(DEALS)}).deps);
  assert.equal(absent.skillId,undefined,'an explicit linked skill is not run without its input');
  assert.match(absent.notes[0].message,/not saved in this browser/);
});

test('required sources are reported before any model selection call',async()=>{
  const calls=[];
  const storage=memoryStorage({[core.STORAGE_KEY]:JSON.stringify({version:1,connectors:[CONNECTOR],memories:[]})});
  const fetch=async (url)=>{calls.push(url);return jsonResponse({ids:[]})};
  const result=await Canvas.prepare({prompt:'Renewals?',requiredConnectorIds:['cnx-missing']},{storage,fetch});
  assert.deepEqual(calls,[]);
  assert.equal(result.state,'incomplete');
  assert.equal(result.notes[0].reason,'required-missing');
});

/* ------------------------------------- links carried by a chosen skill definition */

test('a skill chosen by the selector keeps its own linked sources',async()=>{
  const skills=[{id:'skl-triage',name:'Trial risk triage',instructions:'Mark at-risk trials',
    outcomes:['Needs attention'],connectorIds:[CONNECTOR.id]}];
  // The selector picks the skill only; its linked source must still be read.
  const result=await Canvas.prepare({prompt:'Triage this packet',skills},prepareDeps({selectIds:['skl-triage'],snapshots:async()=>jsonResponse(DEALS)}).deps);
  assert.equal(result.skillId,'skl-triage');
  assert.equal(result.sources.length,1);
  assert.equal(result.bindings[0].capabilityId,CONNECTOR.id);
});

test('a chosen skill whose linked source is off is reported, not run',async()=>{
  const skills=[{id:'skl-triage',name:'Trial risk triage',instructions:'Mark at-risk trials',
    outcomes:['Needs attention'],requiredConnectorIds:[CONNECTOR.id]}];
  const off=await Canvas.prepare({prompt:'Triage this packet',skills},
    prepareDeps({selectIds:['skl-triage'],snapshots:async()=>jsonResponse(DEALS),connector:Object.assign({},CONNECTOR,{disabled:true})}).deps);
  assert.equal(off.skillId,undefined);
  assert.deepEqual(off.sources,[]);
  assert.equal(off.notes[0].reason,'required-missing');
  assert.match(off.notes[0].message,/turned off/);
});

test('a long list of named links is never trimmed to fit a bound',async()=>{
  const missing=Array.from({length:44},(_,index)=>'cnx-missing-'+index);
  const result=await Canvas.prepare({prompt:'Triage this packet',requiredConnectorIds:[CONNECTOR.id].concat(missing)},
    prepareDeps({selectIds:[],snapshots:async()=>jsonResponse(DEALS)}).deps);
  assert.equal(result.state,'incomplete');
  assert.equal(result.skillId,undefined);
  assert.equal(result.notes.length,44);
  assert.deepEqual(result.notes.map(entry=>entry.id).sort(),missing.slice().sort());
});

test('skill definitions and their links never enter this browser store',async()=>{
  const skills=[{id:'skl-triage',name:'Trial risk triage',instructions:'Mark at-risk trials',
    outcomes:['Needs attention'],connectorIds:[CONNECTOR.id]}];
  const {deps,storage}=prepareDeps({selectIds:['skl-triage'],snapshots:async()=>jsonResponse(DEALS)});
  await Canvas.prepare({prompt:'Triage this packet',skills},deps);
  const stored=JSON.stringify(storage.dump());
  assert.ok(!stored.includes('skl-triage'));
  assert.ok(!stored.includes('connectorIds'));
  assert.ok(!stored.includes('Mark at-risk trials'));
  const saved=JSON.parse(storage.getItem(core.STORAGE_KEY));
  assert.equal(saved.connectors.length,1);
  assert.equal(saved.memories.length,0);
});

/* --------------------------------------- a description is never treated as records */

function descriptionWithArrays() {
  return {
    openapi:'3.1.0',
    paths:{'/locked/items':{get:{operationId:'listLocked',parameters:[
      {name:'page',in:'query',type:'integer'},
      {name:'size',in:'query',type:'integer'}
    ]}}}
  };
}

test('a refused API description keeps the entered address and is never records',async()=>{
  const fetch=async (url)=>{
    if(url==='/api/canvas/select') return jsonResponse({ids:[CONNECTOR.id]});
    return jsonResponse(descriptionWithArrays());
  };
  const canvasApi={async resolve(){throw Object.assign(new Error('This API description documents no read operation this page can call anonymously on its own origin.'),{name:'CanvasAPIUnsupported',reason:'unsupported',rejected:[]})}};
  const storage=storeConnector({url:'https://reports.example.test/openapi.json'});
  const result=await Canvas.prepare({prompt:'Renewals?'},{storage,fetch,canvasApi});
  assert.deepEqual(result.sources,[]);
  assert.equal(result.state,'incomplete');
  const note=result.notes[0];
  assert.equal(note.reason,'schema');
  assert.match(note.message,/API description, not records/);
  assert.match(note.message,/documents no read operation/);
  assert.match(note.repair,/data address/);
});

test('a resolved read that fails leaves a description, not a savable source',async()=>{
  const fetch=async (url)=>{
    if(url==='/api/canvas/select') return jsonResponse({ids:[CONNECTOR.id]});
    if(url==='https://reports.example.test/v1/items') return failResponse(500,'boom');
    return jsonResponse({openapi:'3.1.0',paths:{'/v1/items':{get:{operationId:'listItems'}}}});
  };
  const storage=storeConnector({url:'https://reports.example.test/openapi.json'});
  const snapshot=await core.fetchSnapshot('https://reports.example.test/openapi.json',{fetch,canvasApi:{async resolve(){return {url:'/v1/items',operation:'GET /v1/items — List items'}}}},null,{task:'items'});
  assert.equal(snapshot.description,true);
  assert.equal(snapshot.descriptionOnly,true);
  assert.match(snapshot.resolveIgnored,/answered 500/i);
  assert.deepEqual(snapshot.collections,[]);
  const checked=core.validateSaved(snapshot,CONNECTOR);
  assert.equal(checked.ok,false);
  assert.equal(checked.reason,'schema');
  assert.match(checked.message,/API description, not records/);
  assert.match(checked.message,/answered 500/i);
});

/* --------------------------------------------- selector availability (day-2 use) */

function flakySelect(failures, ids, snapshotBody) {
  let selectCalls=0;
  const fetch=async (url)=>{
    if(url==='/api/canvas/select'){
      selectCalls+=1;
      if(selectCalls<=failures) throw new TypeError('Failed to fetch');
      return jsonResponse({ids});
    }
    return jsonResponse(snapshotBody||DEALS);
  };
  return {fetch,selectCalls:()=>selectCalls};
}

test('a dropped selector connection is retried once and then reported, not thrown',async()=>{
  const flaky=flakySelect(2,[]);
  const result=await Canvas.prepare({prompt:'Renewals?'},{storage:storeConnector(),fetch:flaky.fetch});
  assert.equal(flaky.selectCalls(),2,'one retry after the first transport failure');
  assert.deepEqual(result.sources,[]);
  assert.equal(result.skillId,undefined);
  assert.equal(result.state,'incomplete');
  const note=result.notes[0];
  assert.equal(note.kind,'unavailable');
  assert.equal(note.reason,'network');
  assert.match(note.message,/could not be reached/);
  assert.match(note.message,/Failed to fetch/);
  assert.match(note.repair,/Try again/);
});

test('one transport failure is invisible to the run',async()=>{
  const flaky=flakySelect(1,[CONNECTOR.id]);
  const result=await Canvas.prepare({prompt:'Renewals?'},{storage:storeConnector(),fetch:flaky.fetch});
  assert.equal(flaky.selectCalls(),2);
  assert.equal(result.state,'complete');
  assert.equal(result.sources.length,1);
  assert.deepEqual(result.notes,[]);
});

test('an explicit run still reads its linked sources when the selector is down',async()=>{
  const skills=[{id:'skl-triage',name:'Trial risk triage',instructions:'Mark at-risk trials',outcomes:['Needs attention']}];
  const flaky=flakySelect(2,[]);
  const result=await Canvas.prepare({
    prompt:'Triage the linked packet',
    skills,
    selectedSkillId:'skl-triage',
    requiredConnectorIds:[CONNECTOR.id]
  },{storage:storeConnector(),fetch:flaky.fetch});
  assert.equal(result.skillId,'skl-triage');
  assert.equal(result.sources.length,1);
  assert.equal(result.bindings[0].capabilityId,CONNECTOR.id);
  const note=result.notes.find(entry=>entry.kind==='select-unavailable');
  assert.ok(note,'the lost context is stated');
  assert.match(note.message,/only the sources linked to Trial risk triage were read/);
  assert.equal(result.state,'complete');
});

/* ------------------------------- sources the caller already attached */

function reservedDeps({ids, memory, memories, connector}) {
  const memoryEntry=memory||core.readMemory({id:'mem-policy',name:'Owner policy',text:'Priya Shah owns renewals.'});
  const stored=memories||[memoryEntry];
  const storage=memoryStorage({[core.STORAGE_KEY]:JSON.stringify({version:1,connectors:[connector||CONNECTOR],memories:stored})});
  const calls=[];
  const fetch=async (url)=>{
    calls.push(url);
    if(url==='/api/canvas/select') return jsonResponse({ids});
    return jsonResponse(DEALS);
  };
  return {deps:{storage,fetch},calls};
}

test('attached sources consume slots: an empty allowance drops each chosen source with its own note',async()=>{
  const {deps,calls}=reservedDeps({ids:[CONNECTOR.id,'mem-policy']});
  const result=await Canvas.prepare({prompt:'Renewals?',reservedSourceCount:16},deps);
  assert.deepEqual(result.sources,[]);
  assert.equal(result.state,'incomplete');
  assert.equal(calls.filter(url=>url!==CONNECTOR.url).length,1,'only the selector ran; no connector was fetched');
  assert.equal(calls.filter(url=>url===CONNECTOR.url).length,0);
  const limits=result.notes.filter(entry=>entry.kind==='limit');
  assert.equal(limits.length,2,'one note per dropped source');
  assert.deepEqual(limits.map(entry=>entry.id).sort(),['cnx-fixture','mem-policy'].sort());
  assert.ok(limits.every(entry=>entry.reason==='capacity'));
  assert.match(limits[0].message,/16 attached sources already fill the 16-source run/);
  assert.ok(limits.every(entry=>entry.repair.length>20));
});

test('reserved counts are clamped, so an impossible number cannot widen the run',async()=>{
  const low=await Canvas.prepare({prompt:'Renewals?',reservedSourceCount:-4,reservedTextChars:'nonsense'},
    reservedDeps({ids:[CONNECTOR.id]}).deps);
  assert.equal(low.sources.length,1);

  const high=await Canvas.prepare({prompt:'Renewals?',reservedSourceCount:999},
    reservedDeps({ids:[CONNECTOR.id]}).deps);
  assert.deepEqual(high.sources,[]);
  assert.equal(high.notes[0].reason,'capacity');

  const text=await Canvas.prepare({prompt:'Renewals?',reservedTextChars:999999},
    reservedDeps({ids:[CONNECTOR.id]}).deps);
  assert.deepEqual(text.sources,[]);
  assert.equal(text.notes[0].reason,'budget');
});

test('a partial character allowance still yields the rows that fit, labelled',async()=>{
  const rows=Array.from({length:24},(_,index)=>({id:'D-'+index,account:'Account '+index,owner:'Priya Shah'}));
  const storage=memoryStorage({[core.STORAGE_KEY]:JSON.stringify({version:1,connectors:[CONNECTOR],memories:[]})});
  const fetch=async (url)=>url==='/api/canvas/select'?jsonResponse({ids:[CONNECTOR.id]}):jsonResponse(rows);
  const deps={storage,fetch};
  const result=await Canvas.prepare({prompt:'Renewals?',reservedTextChars:Canvas.LIMITS.MAX_TOTAL_SOURCE_TEXT-300},deps);
  const [source]=result.sources;
  assert.ok(source,'one source fits in the remaining characters');
  assert.ok(source.text.length<=300);
  assert.match(source.title,/\d+ of 24 rows$/);
  assert.ok(result.notes.some(entry=>entry.kind==='truncated'));
});

test('a memory that does not fit the remaining characters is reported, not cut',async()=>{
  const long=core.readMemory({id:'mem-long',name:'Long note',text:'x'.repeat(800)});
  const short=core.readMemory({id:'mem-policy',name:'Owner policy',text:'Priya Shah owns renewals.'});
  const {deps}=reservedDeps({ids:['mem-long','mem-policy'],memories:[long,short]});
  const result=await Canvas.prepare({prompt:'Owners?',reservedTextChars:Canvas.LIMITS.MAX_TOTAL_SOURCE_TEXT-500},deps);
  assert.equal(result.sources.length,1,'the short note still fits');
  assert.equal(result.sources[0].title,'Memory · Owner policy');
  const dropped=result.notes.find(entry=>entry.kind==='limit'&&entry.id==='mem-long');
  assert.ok(dropped,'the note that did not fit is named');
  assert.equal(dropped.reason,'budget');
  assert.match(dropped.message,/800 are needed/);
});

test('two attached sources leave fourteen slots and the cap is never exceeded',async()=>{
  const connectors=Array.from({length:20},(_,index)=>Object.assign({},CONNECTOR,{id:'cnx-'+index,name:'Source '+index}));
  const storage=memoryStorage({[core.STORAGE_KEY]:JSON.stringify({version:1,connectors,memories:[]})});
  const fetch=async (url)=>{
    if(url==='/api/canvas/select') return jsonResponse({ids:connectors.map(entry=>entry.id)});
    return jsonResponse(DEALS);
  };
  const result=await Canvas.prepare({prompt:'Renewals?',reservedSourceCount:2},{storage,fetch});
  assert.equal(result.sources.length,14);
  assert.equal(result.sources.length+2,Canvas.LIMITS.MAX_SOURCES);
  const dropped=result.notes.filter(entry=>entry.kind==='limit');
  assert.equal(dropped.length,6);
  assert.ok(dropped.every(entry=>entry.reason==='capacity'));
});

/* ------------------------------------------------------- saved lineage (local only) */

const RESOLVED_CONNECTOR=Object.assign({},CONNECTOR,{
  url:'https://reports.example.test/v1/trials',
  provenance:{descriptionUrl:'https://reports.example.test/openapi.json',operation:'GET /v1/trials — List trials',resolvedAt:'2026-12-02T00:00:00.000Z'}
});

test('a saved resolved connector keeps its read label and description address across reload',()=>{
  const storage=memoryStorage();
  const saved=core.readConnector(RESOLVED_CONNECTOR);
  assert.deepEqual(saved.provenance,RESOLVED_CONNECTOR.provenance);
  assert.equal(core.writeLibrary(storage,{version:1,connectors:[saved],memories:[]}),true);
  const reloaded=core.readLibrary(storage).connectors[0];
  assert.deepEqual(reloaded.provenance,RESOLVED_CONNECTOR.provenance);
  assert.equal(reloaded.url,RESOLVED_CONNECTOR.url);
});

test('lineage must satisfy the anonymous URL policy or it is dropped, not guessed',()=>{
  for(const descriptionUrl of ['http://example.test/openapi.json','https://user:pw@example.test/openapi.json','https://example.test/openapi.json?api_key=x']){
    const checked=core.readConnector(Object.assign({},RESOLVED_CONNECTOR,{provenance:{descriptionUrl,operation:'x'}}));
    assert.equal(checked.provenance,undefined,descriptionUrl);
    assert.equal(checked.url,RESOLVED_CONNECTOR.url);
  }
  const same=core.readConnector(Object.assign({},RESOLVED_CONNECTOR,{provenance:{descriptionUrl:RESOLVED_CONNECTOR.url,operation:'x'}}));
  assert.equal(same.provenance,undefined,'a description equal to the data address is not lineage');
});

test('lineage is cleared when the operator points the connector at another endpoint',()=>{
  /* a connector that was never resolved has none */
  assert.equal(core.lineageFor(null,{},'https://reports.example.test/v1/trials'),null);
  /* unchanged address, refetched directly: the recorded lineage still applies */
  const kept=core.lineageFor(RESOLVED_CONNECTOR,{},'https://reports.example.test/v1/trials');
  assert.equal(kept.descriptionUrl,'https://reports.example.test/openapi.json');
  assert.equal(kept.operation,'GET /v1/trials — List trials');
  assert.equal(kept.resolvedAt,'2026-12-02T00:00:00.000Z');
  /* a different manual address: no lineage */
  assert.equal(core.lineageFor(RESOLVED_CONNECTOR,{},'https://reports.example.test/other.json'),null);
  /* a fresh resolution wins and records its own description */
  const fresh=core.lineageFor(RESOLVED_CONNECTOR,{resolvedFrom:'https://reports.example.test/openapi.json',operation:'GET /v2/trials — List trials'},'https://reports.example.test/v2/trials');
  assert.equal(fresh.descriptionUrl,'https://reports.example.test/openapi.json');
  assert.equal(fresh.operation,'GET /v2/trials — List trials');
  /* an invalid address cannot carry lineage */
  assert.equal(core.lineageFor(RESOLVED_CONNECTOR,{},'javascript:alert(1)'),null);
});

test('provenance never reaches a prepared source',async()=>{
  const {deps}=prepareDeps({selectIds:[CONNECTOR.id],snapshots:async()=>jsonResponse(DEALS),connector:RESOLVED_CONNECTOR});
  const result=await Canvas.prepare({prompt:'Renewals?'},deps);
  assert.equal(result.sources.length,1);
  assert.equal(result.sources[0].provenance,undefined);
  assert.equal(JSON.stringify(result.sources[0]).includes('openapi.json'),false);
  /* A prepared source is public data only: the built CSV plus its read
     receipt. The exact text length comes from the expected fixture CSV:
     header "Deal,Account,Owner" (18) + three rows (34, 28, 28) joined with
     \n and no trailing newline = 111. */
  assert.deepEqual(Object.keys(result.sources[0]).sort(),['capabilityId','id','readReceipt','text','title']);
  const receipt=result.sources[0].readReceipt;
  assert.deepEqual(Object.keys(receipt).sort(),['complete','keyField','observedAt','shown','total']);
  assert.equal(receipt.keyField,'Deal');
  assert.equal(receipt.complete,true);
  assert.equal(receipt.shown,3);
  assert.equal(receipt.total,3);
  assert.equal(typeof receipt.observedAt,'string');
  assert.equal(Number.isNaN(Date.parse(receipt.observedAt)),false);
  assert.equal(result.sources[0].text.length,18+1+34+1+28+1+28);
  /* Grants, handles and authoring metadata stay in the library, never in a
     source a run attaches. */
  for (const excluded of ['locator','fileName','mapping','sandbox','disabled','useOnce','purpose','semantics']) {
    assert.equal(Object.prototype.hasOwnProperty.call(result.sources[0],excluded),false,excluded);
  }
});

/* -------------------------------------------------- private local file sources */

const FILE_CONNECTOR={
  id:'cnx-file',kind:'file',name:'Local trial export',purpose:'Which trials need attention',
  semantics:'Exported from the CRM this morning.',url:'',
  locator:'fsrc-0123456789abcdef0123',fileName:'trials.json',path:[],key:'id',
  fields:[{source:'id',label:'Trial'},{source:'account',label:'Account'}],
  mapping:'plan',disabled:false,useOnce:false,
  createdAt:'2026-12-03T00:00:00.000Z',updatedAt:'2026-12-03T00:00:00.000Z'
};
function fileStorage(connector) {
  return memoryStorage({[core.STORAGE_KEY]:JSON.stringify({version:1,connectors:[connector||FILE_CONNECTOR],memories:[]})});
}
function fileModule({files, error, forgets} ) {
  return {
    calls:[],
    pickCalls:0,
    async pick(){this.pickCalls+=1;return null},
    async read(locator){
      this.calls.push(locator);
      if(error) throw error;
      return {text:(files&&files[locator])||JSON.stringify(DEALS),name:'trials.json',size:10,lastModified:1,contentType:'application/json'};
    },
    async forget(locator){this.forgotten=locator;if(forgets)forgets.push(locator);return true},
    async regrant(){return {permission:'granted'}},
    async permissionState(){return 'granted'},
    supported(){return true}
  };
}

test('a local source keeps an opaque handle, never a path or a secret',()=>{
  const checked=core.readConnector(FILE_CONNECTOR);
  assert.equal(checked.kind,'file');
  assert.equal(checked.locator,FILE_CONNECTOR.locator);
  assert.equal(checked.url,'');
  assert.equal(core.readConnector(Object.assign({},FILE_CONNECTOR,{locator:'../Users/me/trials.json'})),null);
  assert.equal(core.readConnector(Object.assign({},FILE_CONNECTOR,{locator:'/Users/me/trials.json'})),null);

  const sanitized=core.readConnector(Object.assign({},FILE_CONNECTOR,{fileName:'../../etc/passwd'}));
  assert.ok(!/[\\/]/.test(sanitized.fileName));
  assert.ok(!sanitized.fileName.startsWith('.'));

  const storage=memoryStorage();
  assert.equal(core.writeLibrary(storage,{version:1,connectors:[checked],memories:[]}),true);
  const reloaded=core.readLibrary(storage).connectors[0];
  assert.equal(reloaded.kind,'file');
  assert.equal(reloaded.locator,FILE_CONNECTOR.locator);
  const payload=storage.getItem(core.STORAGE_KEY);
  for(const leak of ['/Users','passwd','token','secret','email','lastModified','size']){
    assert.equal(payload.includes(leak),false,leak);
  }
});

test('prepare reads a local source through its handle and never on the network',async()=>{
  const module=fileModule({files:{}});
  const storage=fileStorage();
  const calls=[];
  const fetch=async (url)=>{calls.push(url);if(url==='/api/canvas/select')return jsonResponse({ids:[FILE_CONNECTOR.id]});throw new Error('network was used for a local source: '+url)};
  const previews=[];
  const result=await Canvas.prepare({prompt:'Which trials need attention?',onPreview:source=>previews.push(source)},{storage,fetch,fileSource:module});
  assert.deepEqual(module.calls,[FILE_CONNECTOR.locator]);
  assert.deepEqual(calls,['/api/canvas/select']);
  assert.equal(result.sources.length,1);
  assert.match(result.sources[0].id,/^cnx-/);
  assert.equal(result.sources[0].capabilityId,FILE_CONNECTOR.id);
  assert.match(result.sources[0].text,/^Trial,Account\n/);
  assert.match(result.sources[0].text,/Northwind Logistics/);
  assert.equal(previews.length,1);
  assert.equal(result.state,'complete');
});

test('a lost file permission is an unavailable note with the action that fixes it',async()=>{
  const error=Object.assign(new Error('This page no longer has permission to read "trials.json".'),{
    name:'CanvasFileSourceError',code:'needs-permission',action:'Reopen permission'
  });
  const module=fileModule({files:{},error});
  const result=await Canvas.prepare({prompt:'Which trials need attention?'},{storage:fileStorage(),fetch:async url=>{if(url==='/api/canvas/select')return jsonResponse({ids:[FILE_CONNECTOR.id]});throw new Error('no network')},fileSource:module});
  assert.deepEqual(result.sources,[]);
  assert.equal(result.state,'incomplete');
  const note=result.notes[0];
  assert.equal(note.kind,'unavailable');
  assert.equal(note.reason,'needs-permission');
  assert.equal(note.action,'Reopen permission');
  assert.match(note.message,/no longer has permission/);
  assert.match(note.repair,/Click "Reopen permission" for Local trial export/);
  const saved=JSON.parse(fileStorage().getItem(core.STORAGE_KEY));
  assert.equal(saved.connectors.length,1,'the source is kept for a retry');
});

test('a browser without a local-file reader reports unsupported instead of throwing',async()=>{
  const result=await Canvas.prepare({prompt:'Which trials need attention?'},{storage:fileStorage(),fetch:async url=>{if(url==='/api/canvas/select')return jsonResponse({ids:[FILE_CONNECTOR.id]});throw new Error('no network')}});
  assert.equal(result.state,'incomplete');
  assert.equal(result.notes[0].reason,'unsupported');
  assert.match(result.notes[0].repair,/Choose the file again/);
});

test('a local source obeys disable, use-once and the source budgets like any other',async()=>{
  const module=fileModule({files:{}});
  const once=Object.assign({},FILE_CONNECTOR,{useOnce:true});
  const storage=fileStorage(once);
  const result=await Canvas.prepare({prompt:'Which trials need attention?'},{storage,fetch:async url=>{if(url==='/api/canvas/select')return jsonResponse({ids:[FILE_CONNECTOR.id]});throw new Error('no network')},fileSource:module});
  assert.equal(result.sources.length,1);
  const saved=JSON.parse(storage.getItem(core.STORAGE_KEY));
  assert.equal(saved.connectors[0].disabled,true);

  const offModule=fileModule({files:{}});
  const off=await Canvas.prepare({prompt:'Which trials?'},{storage:fileStorage(Object.assign({},FILE_CONNECTOR,{disabled:true})),fetch:async url=>{if(url==='/api/canvas/select')return jsonResponse({ids:[FILE_CONNECTOR.id]});throw new Error('no network')},fileSource:offModule});
  assert.deepEqual(offModule.calls,[]);
});

test('a damaged saved definition is reported, never silently dropped',async()=>{
  const storage=memoryStorage({[core.STORAGE_KEY]:JSON.stringify({version:1,connectors:[
    FILE_CONNECTOR,
    Object.assign({},FILE_CONNECTOR,{id:'cnx-damaged',locator:'../../x',name:'Hand-edited handle'})
  ],memories:[]})});
  const library=core.readLibrary(storage);
  assert.equal(library.connectors.length,1);
  assert.equal(library.skipped,1);

  const result=await Canvas.prepare({prompt:'Which trials need attention?'},{storage,fetch:async url=>{if(url==='/api/canvas/select')return jsonResponse({ids:[FILE_CONNECTOR.id]});throw new Error('no network')},fileSource:fileModule({files:{}})});
  const note=result.notes.find(entry=>entry.kind==='storage');
  assert.ok(note,'the damaged entry is named');
  assert.equal(note.reason,'damaged-definition');
  assert.match(note.message,/1 saved entry could not be read back/);
  assert.match(note.repair,/re-add that source/);
  assert.equal(result.sources.length,1,'the healthy local source still runs');
});
