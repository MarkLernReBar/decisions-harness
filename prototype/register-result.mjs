import {createHash} from 'node:crypto';
import {keyedRegister} from './review-register.mjs';
import {checkedRegister} from './policy-checks.mjs';
import {fieldInventory} from './field-inventory.mjs';

function evidenceId(prefix,text) {
  return prefix+'-'+createHash('sha256').update(text).digest('hex').slice(0,16);
}

// Source-bound tools only run on recognized operational requests and intact inventories.
// A revision's edited rows take precedence over re-extracting the original material.
// A request to order an already checked queue should reorder its rows, not
// regenerate their evidence or reinterpret a contact deadline.
function prioritiseContactReview(input,validate) {
  const object=input.previous;
  if (object?.kind!=='Contact review' || !/\b(?:work(?:ed)? first|(?:tackle|call|handle|contact|do) first|prioriti[sz]e|rank|put .+ in order)\b/i.test(input.prompt)) return null;
  if (/\b(?:by|based on|according to|in order of|using)\s+(?!(?:the )?(?:time overdue|hours? (?:overdue|late)|deadline|lateness|SLA)\b)/i.test(input.prompt)) return null;
  if (/\b(?:add|delete|remove|rename|rewrite|new deadline|instead of|change .*hours)\b/i.test(input.prompt)) return null;
  const index=Object.fromEntries(object.fields.map((field,i)=>[field,i]));
  if (!['Record','Owner','Disposition','Reason','Source detail'].every(f=>f in index)) return null;
  const registers=input.sources.filter(s=>!s.parentId).map(keyedRegister).filter(Boolean);
  if (registers.length!==1) return null;
  const rule=input.sources.find(s=>s.id===evidenceId('rule',s.text) && object.rows.some(row=>row.sources.includes(s.id)));
  const checked=checkedRegister(registers,'Review first-contact timing for these inbound records.',rule ? requestedWindow(rule.text) : undefined);
  if (checked?.kind!=='Contact review') return null;
  const byEvidence=new Map(checked.rows.map(row=>[row.cells[4],row]));
  const facts=object.rows.map(row=>{
    const original=byEvidence.get(row.cells[index['Source detail']]);
    if (!original || original.cells[0]!==row.cells[index.Record]) return null;
    const late=original.cells[3].match(/([\d.]+) hours? past the deadline/);
    return {row,late:late?Number(late[1]):-1};
  });
  if (!facts.length || facts.some(r=>!r) || !facts.some(r=>r.late>=0)) return null;
  facts.sort((a,b)=>b.late-a.late);
  const notes=[...object.notes];
  const rows=facts.map(({row})=>{
    const cells=[...row.cells];
    const ownerInPacket=cells[index['Source detail']].match(/\bowner\s+([^|;.]+)/i)?.[1]?.trim();
    if (ownerInPacket && ownerInPacket!==cells[index.Owner]) {
      const originalOwner=/^(?:not assigned|unassigned|none|missing|n\/a)$/i.test(ownerInPacket) ? 'the source records no owner' : 'the source lists “'+ownerInPacket+'”';
      notes.push(cells[index.Record]+': local owner “'+cells[index.Owner]+'”; '+originalOwner+'.');
      if (cells[index.Disposition]==='Needs assignment') cells[index.Disposition]='Confirm assignment';
    }
    return {...row,cells};
  });
  const leaders=rows.filter((_,i)=>facts[i].late===facts[0].late);
  const first=leaders.map(row=>row.cells[index.Record]).join(' and ');
  const text=leaders.length===1 ? 'Work '+first+' first by time overdue ('+facts[0].late+' hours past the target).'
    : first+' are equally overdue ('+facts[0].late+' hours past the target).';
  return {text,object:validate({...object,rows,notes:[...new Set(notes)]}),citations:[...new Set(leaders.flatMap(row=>row.sources))],inlineSources:[]};
}

function requestedWindow(prompt) {
  const match=prompt.match(/\b(?:change|set|switch|update|revise)\s+(?:the |our )?(?:(?:first[- ]contact|first[- ]touch|contact|response)\s+)?(?:rule|target|deadline|window|SLA)\s+(?:from\s+\d+(?:\.\d+)?(?:\s*hours?)?\s+)?to\s+(\d+(?:\.\d+)?)\s*[- ]?(?:hours?|hrs?|h)\b/i);
  if (!match || /\b(?:business|working) hours?|\b(?:except|unless|only for)\b/i.test(prompt)) return null;
  return Number(match[1]);
}

function reviseWindow(input,validate) {
  const previous=input.previous;
  if (previous?.kind!=='Contact review') return null;
  const hours=requestedWindow(input.prompt);
  if (hours===null) return null;
  const packets=input.sources.map(source=>({source,register:keyedRegister(source)})).filter(p=>p.register);
  if (packets.length!==1) return null;
  const {source,register}=packets[0];
  const result=checkedRegister([register],'Review first-contact timing for all inbound records.',hours);
  if (result?.kind!=='Contact review') return null;

  const rule={id:evidenceId('rule',input.prompt),title:'Your updated contact rule',text:input.prompt};
  const recordIndex=previous.fields.indexOf('Record'), ownerIndex=previous.fields.indexOf('Owner');
  const noteIndex=previous.fields.indexOf('Operator note');
  const prior=new Map(previous.rows.map(row=>[row.cells[recordIndex],row]));
  const userNotes=new Map();
  for (const [key,row] of prior) {
    const edits=(row.editedFields || []).filter(field=>field!=='Owner' && field!=='Operator note');
    const parts=edits.map(field=>field+': '+row.cells[previous.fields.indexOf(field)]);
    if (noteIndex>=0 && row.cells[noteIndex]) parts.unshift(row.cells[noteIndex]);
    if (parts.length) userNotes.set(key,parts.join(' · '));
  }
  if (userNotes.size) {
    result.fields.push('Operator note');
    result.blocks[0].fields.push('Operator note');
  }
  for (const row of result.rows) {
    const key=row.cells[0], old=prior.get(key);
    if (old?.editedFields?.includes('Owner')) {
      row.cells[1]=old.cells[ownerIndex];
      row.editedFields=['Owner'];
      if (row.cells[2]==='Needs assignment' && old.cells[ownerIndex] && !/^(?:none|unassigned|not assigned)$/i.test(old.cells[ownerIndex])) row.cells[2]='Confirm assignment';
    }
    if (userNotes.size) {
      row.cells.push(userNotes.get(key) || '');
      if (userNotes.has(key)) row.editedFields=[...(row.editedFields || []),'Operator note'];
    }
  }
  const late=result.rows.filter(row=>['Needs follow-up','Needs assignment','Confirm assignment','Contact logged late'].includes(row.cells[2]));
  const unknown=result.rows.filter(row=>row.cells[2]==='Check contact history');
  result.reply=late.length ? 'Late under the '+hours+'-hour rule: '+late.map(row=>row.cells[0]).join(', ')+'.'
    : 'No confirmed late contacts under the '+hours+'-hour rule.';
  if (unknown.length) result.reply+=' Contact history still needs checking for '+unknown.map(row=>row.cells[0]).join(', ')+'.';
  result.notes.push('First meaningful contact is due within '+hours+' hours.');
  return registerAnswer(result,register,source,validate,[rule]);
}

export function registerResult(input,validate) {
  if (input.previous) return reviseWindow(input,validate) || prioritiseContactReview(input,validate);
  const message={id:evidenceId('message',input.prompt),title:'Your message',text:input.prompt};
  const sources=input.sources.length ? input.sources : [message];
  if (sources.length !== 1) return null;
  const source=sources[0], register=keyedRegister(source);
  const inlinePacket=!input.sources.length;
  if (register && register.items.length <= 100) {
    let result=checkedRegister([register],input.prompt);
    if (!result) {
      const inventory=fieldInventory([register],input.prompt);
      if (inventory) result={...inventory,title:'Dependency review · '+inventory.targetField,kind:'Field inventory'};
    }
    if (result) return registerAnswer(result,register,source,validate,[],inlinePacket);
  }
  // Consumers stated as ordinary sentences with an explicit owner and read.
  const inventory=fieldInventory([source],input.prompt);
  if (!inventory) return null;
  const result={...inventory,title:'Dependency review · '+inventory.targetField,kind:'Field inventory'};
  return registerAnswer(result,{items:inventory.units},source,validate,[],inlinePacket);
}

function registerAnswer(result,register,source,validate,rules,inlinePacket=false) {
  const excerpts=register.items.map(item=>({
    id:evidenceId('evidence',source.id+'\n'+item.key+'\n'+item.text),
    title:(item.key?item.key+' · ':'')+source.title.slice(0,85),text:item.text,parentId:source.id
  }));
  const byKey = new Map(register.items.flatMap((item,i)=>item.key?[[item.key,excerpts[i]]]:[]));
  // A sentence inventory has no keys: its rows are the supplied consumers in
  // source order, so each row cites its own sentence rather than the whole packet.
  const positional = register.items.length===result.rows.length && register.items.every(item=>!item.key);
  const rows = result.rows.map((row,i)=>{
    const key = row.cells.map(c=>c.match(/^[A-Za-z][A-Za-z0-9_-]*-\d+\b/)?.[0]).find(k=>byKey.has(k));
    const own = key ? byKey.get(key) : positional ? excerpts[i] : null;
    return {...row,sources:[own?own.id:source.id,...rules.map(rule=>rule.id)]};
  });
  const object=validate({title:result.title,kind:result.kind,fields:result.fields,blocks:result.blocks,rows,notes:result.notes});
  return {text:result.reply,object,citations:[source.id,...rules.map(rule=>rule.id)],inlineSources:[...(inlinePacket?[source]:[]),...excerpts,...rules]};
}
