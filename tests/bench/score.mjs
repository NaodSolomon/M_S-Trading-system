// Field scoring shared by the parser-only (WO-185) and OCR (WO-193/197) benchmarks.
export const SCORED = ['provider', 'reference', 'amountMinor', 'status'];
const FLAGS = ['conflict', 'uncertain'];

/** One document: per-field verdicts. 'wrong_confident' = a value that is wrong and not flagged (the unsafe case). */
export function scoreDoc(doc, fields, exp = doc.parserExp) {
  const flagged = FLAGS.some((k) => fields?.[k]);
  const out = {};
  for (const k of SCORED) {
    const want = exp[k];
    const got = fields?.[k];
    const mustBeAbsent = doc.absent?.includes(k);
    let v;
    if (want === undefined && !mustBeAbsent) v = got === undefined ? 'n/a' : 'extra';
    else if (mustBeAbsent) v = got === undefined ? 'correct_absent' : flagged ? 'wrong_flagged' : 'wrong_confident';
    else if (got === undefined) v = 'missing';
    else if (got === want) v = flagged && k === 'reference' ? 'correct_flagged' : 'correct';
    else v = flagged ? 'wrong_flagged' : 'wrong_confident';
    out[k] = v;
  }
  if (doc.mustFlag && !fields?.[doc.mustFlag]) out.mustFlag = 'not_flagged';
  // Customer flow (007B): a claim is created without asking only for a confident, unflagged reference.
  out.referenceAutomatic = !!fields?.reference && !flagged;
  return out;
}

export function summarize(rows) {
  const s = { documents: rows.length, fields: {}, referenceAutomatic: 0, unsafe: 0, mustFlagMissed: 0 };
  for (const r of rows) {
    for (const k of SCORED) {
      const v = r.score[k];
      s.fields[k] ??= {};
      s.fields[k][v] = (s.fields[k][v] ?? 0) + 1;
      if (v === 'wrong_confident') s.unsafe++;
    }
    if (r.score.referenceAutomatic) s.referenceAutomatic++;
    if (r.score.mustFlag) s.mustFlagMissed++;
  }
  return s;
}
