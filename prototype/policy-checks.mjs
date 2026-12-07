// Small exact tools for explicit commitments. They apply only when the input
// supplies both a recognizable rule and its observations; otherwise the normal
// agent composition path owns the request.
function count(word) {
  const words = ['zero','one','two','three','four','five','six','seven','eight','nine','ten'];
  if (!word) return null;
  return /^\d+$/.test(word) ? Number(word) : words.indexOf(word.toLowerCase());
}
function ownerOf(line) {
  return line.match(/\bowner\s*[:=]?\s+([^|,;.]+)/i)?.[1]?.trim() || 'Unconfirmed';
}
function wholeItem(item) {
  return item.text.split(/\s*\|\s*/)[1]?.split(/[.,;]/)[0]?.trim() || '';
}
function deadlineDecision(item, limit) {
  const age = item.text.match(/\bage\s*[:=]?\s*(\d+(?:\.\d+)?)\s*(?:h\b|hours?\b)/i);
  if (!age) return null;
  const hours = Number(age[1]);
  const sent = item.text.match(/\b(?:sent|contacted|called|touched)\b[^.;|]{0,32}?\b(?:hour\s*(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*h\b)/i);
  const absent = /\b(?:no|zero)\s+(?:(?:first|meaningful|outreach|recorded)\s+)?touch(?:es)?\b|\buntouched\b/i.test(item.text);
  const owner = ownerOf(item.text);
  if (sent) {
    const when = Number(sent[1] || sent[2]);
    if (when <= limit) return [owner,'Contact logged in window','Contact at hour '+when+' against a '+limit+'-hour window. Confirm whether this channel qualifies as meaningful contact.'];
    return [owner,'Contact logged late','Contact at hour '+when+' against a '+limit+'-hour window.'];
  }
  if (!absent) return [owner,'Check contact history','Age is '+hours+' hours; the first-contact evidence is inconclusive.'];
  if (hours <= limit) return [owner,'Inside window',hours+' hours elapsed; '+(limit-hours)+' hours remain. No touch is recorded.'];
  const waitingForOwner = /unassigned|not assigned|none|missing|unconfirmed/i.test(owner);
  const regionMissing = /region (?:is )?missing|missing region/i.test(item.text);
  const reason = hours+' hours elapsed with no recorded touch, '+(hours-limit)+' hours past the deadline.';
  return [owner,waitingForOwner?'Needs assignment':'Needs follow-up',reason+(waitingForOwner && regionMissing?' The routing region is missing.':'')];
}

function cohortDecision(item, context) {
  const line=item.text, owner=ownerOf(line);
  if (/\b(?:existing|active|has an?|already an?)\s+open\s+opp(?:ortunit(?:y|ies))?\b|\bpipeline exclusion\b/i.test(line))
    return [owner,'Exclude','An existing opportunity is recorded.'];
  const touches = line.match(/\b(\d+|zero|one|two|three|four|five|six|seven|eight|nine|ten)\s+touch(?:es)?\b/i);
  const cap = (line+' '+context).match(/\bcap(?:ped|ping)?(?:\s+contact|\s+touches)?\s+(?:at\s+|of\s+)?(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b/i);
  if (touches && cap && count(touches[1]) >= count(cap[1]))
    return [owner,'Exclude','Recorded touches ('+count(touches[1])+') meet or exceed the stated cap ('+count(cap[1])+').'];
  const globalFit = /\b(?:all|every)\b[^.!?\n]{0,48}\b(?:are|is)\s+(?:target[- ]fit|qualified|eligible)\b/i.test(context);
  const localFit = /\b(?:target[- ]fit|qualified|eligible)\b/i.test(line) && !/\b(?:not|no longer)\s+(?:a\s+)?(?:target[- ]fit|qualified|eligible)\b|\b(?:unqualified|ineligible)\b/i.test(line);
  if (touches && count(touches[1]) === 0 && /\bno open opp/i.test(line) && (globalFit || localFit) && !/\b(?:unqualified|ineligible|not (?:a )?target[- ]fit)\b/i.test(line)) {
    const detail = line.split('|').slice(2).map(v => v.split(/\.\s|\.$/)[0].trim()).find(v => v && !/^(?:owner\b|(?:\d+|zero) touch|no open opp)/i.test(v));
    return [owner,'Ready to work',detail ? 'Zero touches, no open opportunity. '+detail : 'Target fit, zero touches, and no open opportunity.'];
  }
  return [owner,'Needs review','The supplied record does not establish eligibility under the stated criteria.'];
}

// Direction and event date are independent: a later close is only a slip
// this week if the update itself falls in the reporting week.
function reviewCloseDates(items, task, lead) {
  if (!/\b(?:slip(?:ped|page)?|pushed (?:out|back))\b/i.test(task) || !/\b(?:deals?|pipeline|clos(?:e|ing) dates?)\b/i.test(task)) return null;
  const stamp = value => {
    if (!value) return null;
    const n=Date.parse(value+'T00:00:00Z');
    return Number.isFinite(n) && new Date(n).toISOString().startsWith(value+'T') ? n : null;
  };
  const week = stamp((lead+' '+task).match(/\bweek of\s+(\d{4}-\d{2}-\d{2})/i)?.[1]);
  if (/\b(?:last|next) (?:week|month|quarter)|\b(?:this month|this quarter|yesterday|today)\b/i.test(task)) return null;
  if (/\bthis week\b/i.test(task) && week===null) return null;
  const fields=['Deal','Owner','Previous close','Current close','Change','Source detail'];
  const rows=[], matches=[], unresolved=[];
  for (const item of items) {
    const prior=item.text.match(/\b(?:prior|previous|original)\s+close(?: date)?\s*[:=]?\s*(\d{4}-\d{2}-\d{2})/i)?.[1];
    const current=item.text.match(/\b(?:current|new|revised)\s+close(?: date)?\s*[:=]?\s*(\d{4}-\d{2}-\d{2})/i)?.[1];
    const oldDate=stamp(prior), newDate=stamp(current);
    if (oldDate===null || newDate===null) return null;
    const days=(newDate-oldDate)/86400000;
    const event=stamp(item.text.match(/\b(?:moved|changed|updated|recorded)(?: (?:later|earlier))?\s+(?:on\s+)?(\d{4}-\d{2}-\d{2})/i)?.[1]);
    const label=wholeItem(item) || item.key;
    let disposition;
    if (days===0) disposition='Unchanged';
    else if (days<0) disposition='Moved earlier by '+(-days)+' days';
    else if (week!==null && event===null) {
      disposition='Later close; change date unconfirmed';
      unresolved.push(label);
    } else if (week!==null && (event<week || event>=week+7*86400000)) disposition='Moved later outside the reporting week';
    else {
      disposition='Slipped '+days+(days===1?' day':' days');
      matches.push(label+' ('+item.key+')');
    }
    rows.push({cells:[item.key+' · '+label,ownerOf(item.text),prior,current,disposition,item.text],sources:[item.source]});
  }
  let reply=matches.length ? 'Slipped'+(week!==null?' in the reporting week':'')+': '+matches.join(', ')+'.' : 'No confirmed slips in the supplied records.';
  if (unresolved.length) reply+=' The change date still needs checking for '+unresolved.join(', ')+'.';
  return {title:'Close-date handoff',kind:'Pipeline review',fields,rows,reply,notes:[],blocks:[{view:'table',title:'Close-date changes',fields:fields.slice(0,5)}]};
}

export function checkedRegister(registers,task,contactHours) {
  if(registers.length!==1)return null;
  const {lead,items}=registers[0];const material=lead+' '+task;
  const closeReview=reviewCloseDates(items,task,lead);
  if (closeReview) return closeReview;
  const window=material.match(/\b(?:due|respond|response|touch|contact)\b[^.\n]{0,70}?\bwithin\s+(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h)\b/i)
    || material.match(/\b(\d+(?:\.\d+)?)[ -]*(?:hours?|hrs?|h)\s+(?:first[- ](?:meaningful[- ])?)?(?:contact|touch|response)\s+(?:target|deadline|window|sla)\b/i);
  const hours = contactHours ?? (window ? Number(window[1]) : null);
  const asksAboutTiming = /\b(?:exceptions?|attention|breaches?|inbound|standup|overdue|follow[- ]?up|first[- ]touch|sla|triage|missed|within the window)\b/i.test(task);
  const isCohort = /\b(?:cohort|prospecting play|top(?:p?ing)?[ -]?up|enrichment budget|accounts? (?:to|worth) work)/i.test(task);
  if ((hours===null || !asksAboutTiming) && !isCohort) return null;
  if (/\b(?:alphabetiz\w*|translate|rename|transcribe)\b/i.test(task)) return null;
  const timing = hours!==null && asksAboutTiming;
  const choices = items.map(it => timing ? deadlineDecision(it, hours) : cohortDecision(it, lead));
  if (choices.some(c => !c) || choices.every(c => c[1] === 'Needs review')) return null;
  const fields = ['Record', 'Owner', 'Disposition', 'Reason', 'Source detail'];
  const rows = items.map((it,i) => ({
    cells:[it.key + (wholeItem(it) ? ' · '+wholeItem(it) : ''), ...choices[i], it.text], sources:[it.source]
  }));
  const actions = rows.filter(r => ['Needs follow-up','Needs assignment','Contact logged late','Ready to work'].includes(r.cells[2]));
  const exceptionsOnly = timing && actions.length && /\b(?:exceptions?|actually need attention|need attention at standup|which need [^.?]{0,50}to act|breaches only)\b/i.test(task);
  const notes = exceptionsOnly ? rows.filter(r => !actions.includes(r)).map(r => r.cells[0]+' — '+r.cells[2]+'. '+r.cells[3]) : [];
  const keys = actions.map(r => r.cells[0].split(' · ')[0]).join(', ');
  const budgetExhausted = /\b(?:no (?:fresh |new |additional )?(?:enrichment )?budget|zero (?:enrichment )?budget)\b/i.test(material);
  const reply = timing
    ? (keys ? 'Records needing attention: '+keys+'.' : 'No confirmed late or unassigned records need action under this rule.')
    : (keys ? (budgetExhausted ? 'Hold the top-up. ' : '')+'Work the eligible existing accounts first: '+keys+'.' : 'No accounts were confirmed ready under these criteria.');
  return {title:timing?'First-contact review':'Prospecting handoff',kind:timing?'Contact review':'Account handoff',fields,
    rows:exceptionsOnly?actions:rows,reply,notes,blocks:[{view:'table',title:timing?'Contact review':'Accounts to review',fields:fields.slice(0,4)}]};
}
