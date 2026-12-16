// OWNER-RUN, read-only (MC-FINAL-E2E-015; transaction-detail JSON added in MC-CBE-JSON-INTEGRATION-016, encoding in 017). Shows whether the
// processor can read an official CBE receipt, without showing the receipt. Makes two requests with the processor's own
// rules: the receipt page (mbreciept.cbe.com.et) and its transaction-detail JSON (mb.cbe.com.et, the fixed official path).
// Prints only shapes: kinds, sizes, HTTP status, field NAMES and yes/no answers. No link, token, name, amount, account,
// reference or raw response is printed or stored. LINK = the receipt link from the merchant phone's own CBE SMS.
//   PC (repo root):  $env:LINK = Read-Host 'CBE receipt link'; Get-Content scripts\cbe-receipt-probe.mjs | node --input-type=module -
//   VPS container:   see docs/reports/MC-CBE-JSON-INTEGRATION-016.md, section 6
const m = await import("./services/receipt-processor/cbe-receipt.mjs");
const r = await m.retrieveReceipt(process.env.LINK);
const html = r.ok && r.kind === "html" ? r.body.toString("utf8") : "";
const text = m.htmlToText(html);
const read = html
  ? await m.enrichReceipt(process.env.LINK, { retrieve: async () => r })
  : null;
console.log({
  page: r.ok
    ? {
        kind: r.kind,
        bytes: r.body.length,
        scripts: (html.match(/<script/gi) ?? []).length,
        textChars: text.length,
        textLines: text ? text.split("\n").length : 0,
        hasFT: /FT[0-9A-Z]{8,}/.test(text),
        amountLabel: /amount/i.test(text),
        result: read
          ? read.ok
            ? Object.keys(read.fields)
            : read.error
          : "document: read by the OCR reader (see the processor log)",
      }
    : r,
});
// The processor's own retrieval and decoding; this wrapper only notes the response's type and encoding headers.
const seen = {};
const j = await m.retrieveTransactionDetail(process.env.LINK, {
  get: async (url, o) => {
    const res = await m.httpsGet(url, o);
    seen.contentType = String(res.headers["content-type"] ?? "absent").split(";")[0].trim();
    seen.contentEncoding = res.headers["content-encoding"] ?? "none";
    return res;
  },
});
const f = j.ok ? m.fromTransactionDetail(j.data) : null;
console.log({
  transactionDetail: f
    ? {
        access: "granted (HTTP 200, JSON)",
        ...seen,
        fieldNames: Object.keys(j.data).sort(),
        referenceIsFT: f.reference !== undefined,
        principal: f.amountMinor !== undefined,
        total: f.totalMinor !== undefined,
        currencyETB: f.currency === "ETB",
        receivingAccount: f.receiverSuffix !== undefined,
        time: f.occurredAt !== undefined,
        status: f.status
          ? /^(complete|completed|success|successful)$/.test(f.status)
            ? "success word"
            : "other word"
          : "absent",
        conflict: f.conflict === true,
      }
    : {
        access:
          j.status === 401 || j.status === 403
            ? "REFUSED by CBE"
            : "not obtained",
        error: j.error,
        httpStatus: j.status ?? null,
        ...seen,
      },
});
