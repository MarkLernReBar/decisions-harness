// The reconciliation region: two figures reconciled as of their date, the gap between them,
// and every difference listed with its amount, its kind, its cause or open question, its
// owner and its receipts — each difference's own construction a person can open. A line adds
// the amounts up against the gap and says how much of it rests on open questions (ADR 0012).
// When a figure has rolled since the reconciliation, the region says so plainly, with both
// values, because the reconciliation is then behind.
import {
  explainedAmount, openAmount, reconciliationOfRegion, reconciliationStanding,
  type Difference, type JobState, type RegionState,
} from '../../stream/store.ts';
import {sameNumber} from '../../contracts/construction.ts';
import {formatNumber, formatSigned} from '../labels.ts';
import {fadeIn} from '../motion.ts';
import {CheckIcon} from '../icons.tsx';
import {RegionShell} from './RegionShell.tsx';
import {ConstructionDisclosure, RollingValue} from './Construction.tsx';
import {useLayoutEffect, useRef} from 'react';

const KIND_LABEL: Record<NonNullable<Difference['kind']>, string> = {
  'data-error': 'Data error',
  definition: 'Definition',
  movement: 'Movement',
};

export function ReconciliationRegion({state, region}: {state: JobState; region: RegionState}) {
  const reconciliation = reconciliationOfRegion(state, region.spec.regionId);
  if (!reconciliation) {
    return (
      <RegionShell region={region}>
        <p className="region-notice">No reconciliation settled here yet.</p>
      </RegionShell>
    );
  }
  const standing = reconciliationStanding(state, reconciliation);
  const rolled = standing
    ? ([['left', reconciliation.left, standing.left], ['right', reconciliation.right, standing.right]] as const)
      .filter(([, named, figure]) => !sameNumber(named.value, figure.value))
      .map(([, named, figure]) => ({key: named.key, from: named.value, to: figure.value}))
    : [];
  const rebuilt = standing
    ? ([['left', reconciliation.leftConstruction, standing.left.construction], ['right', reconciliation.rightConstruction, standing.right.construction]] as const)
      .filter(([, named, now]) => named !== null && named !== now).length
    : 0;
  const gap = reconciliation.left.value - reconciliation.right.value;
  const explained = explainedAmount(reconciliation);
  const open = openAmount(reconciliation);
  const balances = sameNumber(explained, gap);
  const reconcilesRef = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (reconcilesRef.current && balances) fadeIn(reconcilesRef.current);
  }, [balances]);

  const side = (role: 'left' | 'right') => {
    const named = role === 'left' ? reconciliation.left : reconciliation.right;
    const figure = standing?.[role];
    return (
      <div className="recon-side" data-recon-side={role}>
        <span className="figure-label">{figure?.label ?? named.key}</span>
        <span className="recon-side-value">
          <RollingValue className="figure-amount" text={formatNumber(figure?.value ?? named.value)} />
        </span>
        <span className="figure-asof">{figure?.asOf ? 'as of ' + figure.asOf : null}</span>
      </div>
    );
  };

  return (
    <RegionShell region={region}>
      <div className="recon-figures" data-recon={reconciliation.reconciliationId} data-gap={gap}>
        {side('left')}
        <span className="recon-op">less</span>
        {side('right')}
        <span className="recon-op">=</span>
        <div className="recon-gap">
          <span className="k">Gap</span>
          <span className="recon-gap-value">{formatNumber(gap)}</span>
        </div>
      </div>
      {rolled.map((roll) => (
        <p key={roll.key} className="recon-behind" data-behind="value" role="alert">
          {roll.key} rolled since this reconciliation: {formatNumber(roll.from)} → {formatNumber(roll.to)}.
          The variance list is behind.
        </p>
      ))}
      {rolled.length === 0 && rebuilt > 0 ? (
        <p className="recon-behind" data-behind="construction" role="alert">
          {rebuilt === 1 ? 'One figure was' : 'Both figures were'} rebuilt from other records since this reconciliation,
          at the values it reconciled. The variance list is behind.
        </p>
      ) : null}
      <ul className="differences">
        {reconciliation.differences.map((difference) => (
          <DifferenceRow key={difference.differenceId} difference={difference} />
        ))}
      </ul>
      <p className="recon-tally" data-explained={explained}>
        Differences add to <span className="num">{formatNumber(explained)}</span>
        <span className="eq"> · </span>
        Gap <span className="num">{formatNumber(gap)}</span>
        {balances ? (
          <span ref={reconcilesRef} className="reconciles"><CheckIcon /> They account for the whole gap</span>
        ) : (
          <span className="reconciles" data-tone="off">They do not reach the gap</span>
        )}
      </p>
      {open !== 0 ? (
        <p className="recon-open" data-open-amount={open}>
          {formatNumber(Math.abs(open))} of the gap rests on an open question rather than a cause.
        </p>
      ) : null}
    </RegionShell>
  );
}

function DifferenceRow({difference}: {difference: Difference}) {
  const open = difference.openQuestion !== undefined;
  return (
    <li className="difference" data-difference={difference.differenceId} data-kind={difference.kind ?? 'unclassified'}
        data-open={open ? 'true' : 'false'}>
      <div className="difference-head">
        <span className="difference-label">{difference.label}</span>
        <span className="difference-amount num" data-amount={difference.amount}>{formatSigned(difference.amount)}</span>
      </div>
      <div className="difference-detail">
        {difference.kind ? <span className="difference-kind" data-kind-chip={difference.kind}>{KIND_LABEL[difference.kind]}</span> : null}
        {open ? (
          <span className="difference-question">
            <span className="difference-open-chip">Open question</span>
            {difference.openQuestion}
          </span>
        ) : (
          <span className="difference-cause">{difference.cause}</span>
        )}
        <span className="difference-owner">Owner: {difference.owner}</span>
      </div>
      <div className="cause-receipts">
        {difference.receipts.map((receipt, index) => (
          <span key={index} className="cause-receipt">
            {receipt.sourceId}
            {receipt.recordId ? ' · ' + receipt.recordId : ''}
            {receipt.field ? ' · ' + receipt.field : ''}
          </span>
        ))}
      </div>
      <ConstructionDisclosure steps={difference.construction} title="Where this amount comes from" defaultOpen={false} />
    </li>
  );
}
