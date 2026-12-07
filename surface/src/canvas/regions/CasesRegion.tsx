// The cases region (ADR 0013): each case with its facts by field, the class the definition gives
// it, and the records it cites. Grouped by class, and by the situations the definition names, so
// a record on either side of each boundary can be seen. A long list collapses with its count
// kept visible. The canvas shows the classes the stream states; it never classifies a case.
import {useLayoutEffect, useRef} from 'react';
import type {CasesView, CaseView, JobState, RegionState} from '../../stream/store.ts';
import {casesForRegion, definitionView} from '../../stream/store.ts';
import {enterStaggered} from '../motion.ts';
import {RegionShell} from './RegionShell.tsx';
import {FactsByField, ReceiptList} from './Phase4Bits.tsx';
import {evidenceAttributes} from '../evidence/tag.ts';
import {exactProducerOf, type EvidenceTarget} from '../evidence/evidence.ts';
import type {FieldSpec} from '../../contracts/stream.ts';

export function CasesRegion({region, job}: {region: RegionState; job: JobState}) {
  const views = casesForRegion(job, region.spec.regionId);
  return (
    <RegionShell region={region}>
      <div className="phase4-panes">
        {views.map((view) => (
          <CasesPane key={view.definitionId} view={view} fields={definitionView(job, view.definitionId)?.fields ?? []} job={job} regionId={region.spec.regionId} />
        ))}
      </div>
    </RegionShell>
  );
}

export function CasesPane({view, fields, job, regionId}: {view: CasesView; fields: ReadonlyArray<FieldSpec>; job: JobState; regionId: string}) {
  const classGroups = view.groups.filter((group) => group.kind === 'class').length;
  const situationGroups = view.groups.filter((group) => group.kind === 'situation').length;
  return (
    <article className="phase4-pane cases" data-definition={view.definitionId} data-version={view.version}>
      <p className="phase4-k">{view.total} cases · {classGroups} classes · {situationGroups} situations</p>
      {view.groups.map((group) => (
        <section key={group.kind + ':' + group.key} className="case-group" data-group={group.key} data-group-kind={group.kind}>
          <p className="case-group-head">
            <span className="case-group-kind">{group.kind === 'class' ? 'Class' : 'Situation'}</span>
            <span className="case-group-label">{group.label}</span>
            <span className="case-group-count">{group.cases.length} {group.cases.length === 1 ? 'case' : 'cases'} · {group.ownRecordCount} on a record of its own</span>
          </p>
          <details className="case-details" open={group.cases.length <= 5}>
            <summary>{group.cases.length} {group.cases.length === 1 ? 'case' : 'cases'}</summary>
            <ol className="case-list">
              {group.cases.map((entry, index) => (
                <CaseRow key={group.kind + ':' + group.key + ':' + entry.caseId} entry={entry} fields={fields} index={index} job={job} regionId={regionId} definitionId={view.definitionId} />
              ))}
            </ol>
          </details>
        </section>
      ))}
    </article>
  );
}

function CaseRow({entry, fields, index, job, regionId, definitionId}: {entry: CaseView; fields: ReadonlyArray<FieldSpec>; index: number; job: JobState; regionId: string; definitionId: string}) {
  const ref = useRef<HTMLLIElement>(null);
  useLayoutEffect(() => {
    if (ref.current) enterStaggered(ref.current, Math.min(index * 10, 200));
  }, [index]);
  const target: EvidenceTarget = {kind: 'case', regionId, definitionId, version: entry.definitionVersion, caseId: entry.caseId};
  return (
    <li
      ref={ref}
      className="case"
      {...evidenceAttributes(target, entry.label + ', ' + entry.classId, exactProducerOf(job, target))}
      data-case={entry.caseId} data-class={entry.classId} data-definition-version={entry.definitionVersion} data-earlier-version={entry.underEarlierVersion ? 'true' : 'false'} data-own-record={entry.onOwnRecord ? 'true' : 'false'}>
      <p className="case-label">
        <span className="case-name">{entry.label}</span>
        <span className="chip" data-tone="decided">{entry.classId}</span>
        <span className="case-version" data-earlier={entry.underEarlierVersion ? 'true' : 'false'}>
          {entry.underEarlierVersion ? 'made under version ' + entry.definitionVersion + ', an earlier version' : 'version ' + entry.definitionVersion}
        </span>
        {entry.onOwnRecord ? <span className="case-own">on a record of its own</span> : null}
      </p>
      <FactsByField facts={entry.facts} fields={fields} />
      <ReceiptList receipts={entry.receipts} />
    </li>
  );
}
