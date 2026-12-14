// WO-183: the failure classifier blames the right pipeline stage.
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs benchmark helper without type declarations
import { classify } from '../bench/classify.mjs';

const auto = { score: { referenceAutomatic: true } };
const parserCan = { score: { referenceAutomatic: true } };

describe('receipt failure classification (WO-183)', () => {
  it('a correct automatic reference has no failure class', () => {
    expect(classify({ ok: true, ...auto, reasons: [] }, parserCan)).toEqual([]);
  });
  it('a misread reference that the check flagged is an OCR character failure', () => {
    expect(classify({ ok: true, reasons: ['reference_uncertain'], score: { reference: 'wrong_flagged' } }, parserCan)).toEqual([4]);
  });
  it('a correct reading held by the re-read check is a validation rejection, not an OCR failure', () => {
    expect(classify({ ok: true, reasons: ['reference_uncertain'], score: { reference: 'correct_flagged' } }, parserCan)).toEqual([8]);
  });
  it('a reference the parser cannot get from perfect text either is a structured-extraction failure', () => {
    expect(classify({ ok: true, kind: 'image', reasons: ['no_reference'], score: { reference: 'missing' } }, { score: { referenceAutomatic: false } })).toEqual([7]);
  });
  it('unsupported formats and conflicts keep their own classes; decoding errors are not OCR failures', () => {
    expect(classify({ ok: true, reasons: ['reference_unsupported_format', 'provider_unknown'], score: { reference: 'correct_absent', provider: 'correct_absent' } }, undefined)).toEqual([8]);
    expect(classify({ ok: true, reasons: ['reference_conflict'], score: { reference: 'extra' } }, undefined)).toEqual([9]);
    expect(classify({ ok: false, error: 'malformed', score: { reference: 'n/a' } }, undefined)).toEqual([2]);
    expect(classify({ ok: false, error: 'unreadable', score: { reference: 'n/a' } }, undefined)).toEqual([]);
  });
});
