import { list, number, object, text } from './luna-schema.mjs';

// Existing Studio and image analysis still use the V0.2 contract.
export const analysisSchema = object({
  timeBase: { type: 'string', enum: ['source_seconds'] },
  description: text,
  contentTypes: list(text),
  tags: list(text),
  issues: list(object({ fromSec: number, toSec: number, reason: text })),
  usableRanges: list(object({
    fromSec: number,
    toSec: number,
    description: text,
    tags: list(text),
  })),
});
