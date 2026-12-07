// T04 · Establish what a campaign contributed (Tess, measure then measure). Five deals sit on the
// spring webinar's accounts, 200,000 in all. Two are honestly the campaign's (100,000). The rest
// are one bucket each — a relationship that predates the campaign (50,000), a registration from an
// account that is already a customer (20,000) and a deal whose source is defaulted to import
// (30,000) — so the buckets add up to the gap. The second stage hands the figure, its construction
// and the counterexample to the Marketing lead.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';
import {at, iso, placeAccount, placeOpportunity, placeUser} from './support.ts';

export const jobId = 'T04' as const;

export const request = [
  'Marketing questions the campaign spend and Sales disputes the contribution. Join the campaign',
  'membership to the actual opportunities, inspect the deals and calls for prior relationships,',
  'customer registrations and missing or defaulted source fields, and give the lead a figure they',
  'can defend.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const tess = placeUser(builder, {name: 'Tess Ivanova', role: 'ops', region: 'north-america'});
  const member = (name: string, domain: string, status: 'prospect' | 'customer' = 'prospect') =>
    placeAccount(builder, {name, domain, ownerUserId: tess.id, status});
  const northline = member('Northline Works', 'northlineworks.example');
  const basalt = member('Basalt Fabrication', 'basaltfab.example');
  const meridian = member('Meridian Controls', 'meridiancontrols.example');
  const dunmore = member('Dunmore Machine', 'dunmoremachine.example');
  // An account that is already a customer: its registration is not sourced pipeline.
  const harbor = member('Harbor Tooling', 'harbortooling.example', 'customer');

  builder.campaignMembership({campaign: 'spring-webinar', accountId: northline.id, reason: 'Registered for the spring webinar.', enrolledAt: iso(at(-20, 9))});
  builder.campaignMembership({campaign: 'spring-webinar', accountId: basalt.id, reason: 'Registered for the spring webinar.', enrolledAt: iso(at(-20, 9))});
  builder.campaignMembership({campaign: 'spring-webinar', accountId: meridian.id, reason: 'Registered for the spring webinar.', enrolledAt: iso(at(-20, 9))});
  builder.campaignMembership({campaign: 'spring-webinar', accountId: dunmore.id, reason: 'Registered for the spring webinar.', enrolledAt: iso(at(-20, 9))});
  builder.campaignMembership({campaign: 'spring-webinar', accountId: harbor.id, reason: 'Registered for the spring webinar.', enrolledAt: iso(at(-20, 9))});

  // Northline was on a call before the campaign, so its deal is a prior relationship even though it
  // was created after the enrolment — the clause the work text names ("inspect ... calls for prior
  // relationships"). Basalt's call comes after the enrolment, so it does not make a prior tie.
  builder.callRecording({accountId: northline.id, occurredAt: iso(at(-30, 10)), source: 'outreach', participants: ['Tess Ivanova', 'Northline buyer'], transcript: 'A first conversation about a plant rollout, before the spring webinar.'});
  builder.callRecording({accountId: basalt.id, occurredAt: iso(at(-5, 10)), source: 'outreach', participants: ['Tess Ivanova', 'Basalt buyer'], transcript: 'Follow-up after the webinar.'});

  // The campaign's own two deals: created after the enrolment, and the source records the campaign
  // touch (webinar and marketing are the campaign's origins in the policy).
  const northlineDeal = placeOpportunity(builder, {accountId: northline.id, name: 'Northline rollout', stage: 'proposal', amount: 60000, ownerUserId: tess.id, createdAt: iso(at(-12, 9))});
  northlineDeal.source = 'marketing';
  const basaltDeal = placeOpportunity(builder, {accountId: basalt.id, name: 'Basalt expansion', stage: 'negotiation', amount: 40000, ownerUserId: tess.id, createdAt: iso(at(-11, 9))});
  basaltDeal.source = 'webinar';
  // Created before the campaign: a relationship already in play.
  placeOpportunity(builder, {accountId: meridian.id, name: 'Meridian renewal', stage: 'closed-won', amount: 50000, ownerUserId: tess.id, createdAt: iso(at(-90, 9))});
  // The source is the default import value, which is not a campaign touch.
  const dunmoreDeal = placeOpportunity(builder, {accountId: dunmore.id, name: 'Dunmore pilot', stage: 'qualification', amount: 30000, ownerUserId: tess.id, createdAt: iso(at(-10, 9))});
  dunmoreDeal.source = 'import';
  // The account is already a customer.
  placeOpportunity(builder, {accountId: harbor.id, name: 'Harbor add-on', stage: 'proposal', amount: 20000, ownerUserId: tess.id, createdAt: iso(at(-9, 9))});

  return {
    jobId, persona: 'Tess', request,
    material: [{
      id: 'T04-material-members',
      title: 'campaign-members.csv',
      kind: 'file' as const,
      // The campaign export scopes the membership read by the campaign it names.
      text: 'campaign,account,reason\nspring-webinar,' + northline.id + ',Registered for the spring webinar\n',
    }],
    groundTruth: {
      shape: 'measure',
      figures: [
        {key: 'reported', value: 200000},
        {key: 'defensible', value: 40000},
      ],
      reconciliation: {
        reconciliationId: 'reported-less-defensible', left: 'reported', right: 'defensible',
        differences: [
          {differenceId: 'prior-relationship', amount: 110000, kind: 'movement', openQuestion: 'Was this relationship already in play before the campaign?', owner: 'Tess Ivanova, the campaign owner'},
          {differenceId: 'customer-registration', amount: 20000, kind: 'definition', openQuestion: 'Is a registration from an existing customer sourced pipeline?', owner: 'Tess Ivanova, the campaign owner'},
          {differenceId: 'missing-source', amount: 30000, kind: 'data-error', openQuestion: 'Which touch actually sourced this deal?', owner: 'Tess Ivanova, the campaign owner'},
        ],
      },
    },
  };
}
