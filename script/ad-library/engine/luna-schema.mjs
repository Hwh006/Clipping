export const text = { type: 'string' };
export const number = { type: 'number' };
export const list = (items) => ({ type: 'array', items });
export const object = (properties) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});

export const previousIndexAnalysisSchema = object({
  timeBase: { type: 'string', enum: ['source_seconds'] },
  description: text,
  tags: list(text),
  segments: list(object({
    fromSec: number,
    toSec: number,
    description: text,
    usability: { type: 'string', enum: ['usable', 'degraded', 'unusable'] },
    reason: { type: ['string', 'null'] },
  })),
});

export const indexAnalysisSchema = object({
  ...previousIndexAnalysisSchema.properties,
  segments: list(object({
    ...previousIndexAnalysisSchema.properties.segments.items.properties,
    displayCount: { type: ['string', 'null'], enum: ['single', 'multiple', null] },
  })),
});
