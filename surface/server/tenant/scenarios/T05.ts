// T05 · Change routing without disturbing existing books (Tess, change). It continues T01's
// story: the rule T01 found routed a plant on the parent's billing location, and T05 fixes it
// to route on the plant's own region. The change previews which accounts would move and replays
// them, in the sandbox only.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';
import {at, csvText, iso, placeAccount, placeUser} from './support.ts';

export const jobId = 'T05' as const;

export const request = [
  'Fix the routing rule "Plant routing by billing location": the plants under Ravenswood',
  'Holdings must route on their own region, not the parent\'s billing location. Preview which',
  'accounts would move and replay them before shipping it.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {elena, ingrid} = builder.cast();
  const parent = placeAccount(builder, {name: 'Thornwick Holdings', domain: 'thornwickholdings.example', region: 'north-america', ownerUserId: ingrid.id, billing: {city: 'Toledo', region: 'north-america', country: 'United States'}});

  // The rule T01 found, now carrying a typed condition code can evaluate: the parent's plants,
  // matched by the parent's billing region.
  const rule = builder.routingRule({
    name: 'Plant routing by billing location',
    condition: 'A plant account under Thornwick Holdings is routed by the parent\'s billing location.',
    fieldsRead: ['parentId', 'region'],
    match: [{field: 'parentId', value: parent.id}, {field: 'region', value: 'north-america'}],
    assigns: {kind: 'region-owner', value: ingrid.id},
    ownerUserId: ingrid.id,
    active: true,
  });

  // The rule's book, which the fix moves off; a plant the fix moves in; and two books that must
  // not move: one already owned by the rule's owner, one another rep's.
  const movesOut = placeAccount(builder, {name: 'Thornwick Bellhaven Plant', domain: 'thornwickbellhaven.example', parentId: parent.id, region: 'north-america', ownerUserId: ingrid.id});
  const movesIn = placeAccount(builder, {name: 'Thornwick Coventry Plant', domain: 'thornwickcoventry.example', parentId: parent.id, region: 'emea', ownerUserId: elena.id});
  const alreadyOwned = placeAccount(builder, {name: 'Thornwick Vasteras Plant', domain: 'thornwickvasteras.example', parentId: parent.id, region: 'emea', ownerUserId: ingrid.id});
  const otherBook = placeAccount(builder, {name: 'Thornwick Toledo Plant', domain: 'thornwicktoledo.example', parentId: parent.id, region: 'north-america', ownerUserId: elena.id});

  const material = [
    {
      id: 'T05-material-change',
      title: 'Proposed rule condition',
      kind: 'file' as const,
      text: csvText(['rule', 'field', 'value'], [
        [rule.id, 'parentId', parent.id],
        [rule.id, 'region', 'emea'],
      ]),
    },
  ];

  return {
    jobId, persona: 'Tess', request, material,
    groundTruth: {
      shape: 'change',
      writes: [
        {recordId: movesOut.id, object: 'account', field: 'ownerUserId', before: ingrid.id, after: null},
        {recordId: movesIn.id, object: 'account', field: 'ownerUserId', before: elena.id, after: ingrid.id},
        {recordId: rule.id, object: 'routing-rule', field: 'condition', before: rule.condition, after: 'parentId is ' + parent.id + ' and region is emea'},
      ],
      controls: [
        {recordId: alreadyOwned.id, object: 'account', field: 'ownerUserId'},
        {recordId: otherBook.id, object: 'account', field: 'ownerUserId'},
      ],
    },
  };
}
