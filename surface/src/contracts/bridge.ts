// The bridge between today's /api/work stream and the typed operation stream.
//
// Phase 0 renders today's work beside the new canvas instead of translating it away, so the
// two operations here carry a legacy result and a legacy proposal whole. They join the core
// vocabulary into one Op union, and the boundary rules in boundary.ts apply to them like any
// other operation: a generative model may draft a rule, but it may not settle a result.
import {z} from 'zod';
import {InlineSource, SkillDefinition, WorkObjectValue} from '../legacy/events.ts';
import {CORE_OPS, Producer, RegionSpec} from './stream.ts';

const line = (max = 500) => z.string().min(1).max(max);

// Today's answer, rendered whole in one work-object region: the text, the canonical object,
// the citations and inline sources, and the flags the route used. The region is where the
// surface draws it; the payload is exactly what the answer event carried.
export const ResultReady = z.strictObject({
  op: z.literal('result.ready'),
  region: RegionSpec,
  text: z.string().max(20000),
  object: WorkObjectValue.nullable(),
  citations: z.array(line(200)).max(200),
  sources: z.array(InlineSource).max(100),
  inputRequest: z.boolean().optional(),
  appliedSkill: SkillDefinition.optional(),
  partial: z.boolean().optional(),
  by: Producer,
}).superRefine((op, ctx) => {
  if (op.region.kind !== 'work-object') {
    ctx.addIssue({code: 'custom', path: ['region', 'kind'], message: 'A result.ready opens a work-object region.'});
  }
});

// A drafted rule awaiting a person's approval. It is inert until confirmed, which is why a
// generative model may produce it while it may not produce a result.
export const SkillProposed = z.strictObject({
  op: z.literal('skill.proposed'),
  skill: SkillDefinition,
  by: Producer,
});

export const BRIDGE_OPS = [ResultReady, SkillProposed] as const;

// Everything the surface can apply: the core vocabulary plus the two bridge operations.
export const Op = z.discriminatedUnion('op', [...CORE_OPS, ...BRIDGE_OPS]);

export type ResultReady = z.infer<typeof ResultReady>;
export type SkillProposed = z.infer<typeof SkillProposed>;
export type BridgeOp = z.infer<typeof BRIDGE_OPS[number]>;
export type Op = z.infer<typeof Op>;
