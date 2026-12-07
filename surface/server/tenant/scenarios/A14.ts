// A14 · Supply a signal to a growth experiment (Asha, change). Ellis needs a product signal for
// a time-bounded test. Asha traces the signal to its source and gives the experiment a narrow,
// isolated output, so the experiment does not become a competing writer to the shared CS
// lifecycle field the existing consumers read. A consumer that already reads the shared field
// keeps reading it.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';
import {csvText, iso, at} from './support.ts';

export const jobId = 'A14' as const;

export const request = [
  'Ellis needs the product usage signal for a time-bounded experiment. Trace the signal to its',
  'source and give the experiment a narrow isolated output, so it does not become a competing',
  'writer to the shared CS lifecycle field the existing consumers read.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {asha, ellis} = builder.cast();

  // The signal, still a draft, currently pointed at the shared CS lifecycle field.
  const signal = builder.asset({
    name: 'Product usage signal', kind: 'signal', state: 'draft',
    description: 'The product usage signal the growth experiment reads.', system: 'growth-signals',
    region: 'north-america', ownerUserId: asha.id, cursor: null, version: 1,
    replacementId: null, field: 'csLifecycleStage', updatedAt: iso(at(-5, 9)),
  });
  // A signal already isolated: it keeps its field.
  const isolated = builder.asset({
    name: 'Trial activation signal', kind: 'signal', state: 'active',
    description: 'A signal already written to its own field.', system: 'growth-signals',
    region: 'emea', ownerUserId: ellis.id, cursor: null, version: 2,
    replacementId: null, field: 'trialActivationScore', updatedAt: iso(at(-20, 9)),
  });
  // The existing consumers of the shared CS lifecycle field: they keep reading it.
  const flow = builder.fieldConsumer({kind: 'flow', name: 'CS lifecycle sync', object: 'account', field: 'csLifecycleStage', ownerLabel: 'CS'});
  const report = builder.fieldConsumer({kind: 'report', name: 'CS lifecycle report', object: 'account', field: 'csLifecycleStage', ownerLabel: 'CS'});

  const material = [
    {
      id: 'A14-material-output',
      title: 'The signal and its isolated output',
      kind: 'file' as const,
      text: csvText(['signal', 'output'], [
        [signal.name, 'experimentUsageSignal'],
      ]),
    },
  ];

  return {
    jobId, persona: 'Asha', request, material,
    groundTruth: {
      shape: 'change',
      writes: [
        {recordId: signal.id, object: 'asset', field: 'state', before: 'draft', after: 'active'},
        {recordId: signal.id, object: 'asset', field: 'field', before: 'csLifecycleStage', after: 'experimentUsageSignal'},
      ],
      controls: [
        // The existing consumers of the shared field keep reading it.
        {recordId: flow.id, object: 'field-consumer', field: 'field'},
        {recordId: report.id, object: 'field-consumer', field: 'field'},
      ],
    },
  };
}
