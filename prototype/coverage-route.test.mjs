import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import test from 'node:test';
import {requestListener} from './live.mjs';

test('incomplete source reads return inspectable observations before any rule runs', async t => {
  const state = {ready:true, authority:'', call:{complete(){ throw new Error('An incomplete packet reached inference.'); }}};
  const server = createServer(requestListener(state));
  await new Promise(ok => server.listen(0, '127.0.0.1', ok));
  t.after(() => new Promise(ok => server.close(ok)));
  state.authority = '127.0.0.1:' + server.address().port;
  const origin = 'http://' + state.authority;
  const packet = {prompt:'Which accounts can we clear?', history:[], previous:null, sources:[
    {id:'cnx-local', title:'Accounts · 2 of 3 rows', text:'Account,Region\nPlum,West\nPine,East'}
  ], skillAction:{type:'run',skill:{name:'Clear accounts',instructions:'Use the complete packet.',outcomes:['Clear','Hold']}}};
  async function submit(note) {
    const response = await fetch(origin + '/api/work', {method:'POST', headers:{origin,'content-type':'application/json'},
      body:JSON.stringify({...packet, coverage:[note]})});
    const events = (await response.text()).trim().split('\n').map(JSON.parse);
    return {code:response.status, event:events.at(-1)};
  }
  for (const kind of ['truncated','unavailable','fields-missing','limit']) {
    const {code,event} = await submit({kind, message:'The comparison file did not supply all records.'});
    assert.equal(code, 200, kind);
    assert.equal(event.type,'answer');
    assert.equal(event.partial,true);
    assert.equal(event.appliedSkill,undefined);
    assert.match(event.object.title,/partial/i);
    assert.ok(event.object.rows.some(row => row.cells.includes('Plum')));
    assert.ok(event.object.rows.some(row => row.cells.includes('Pine')));
    assert.ok(event.sources.some(source => source.id === 'cnx-local' && source.text.includes('Plum,West')));
    assert.ok(event.object.notes.join(' ').includes('comparison file'));
  }
  const blocked = await submit({kind:'unavailable', reason:'required-missing', message:'The linked source is disabled.'});
  assert.equal(blocked.code,400);
  assert.equal(blocked.event.type,'error');
});
