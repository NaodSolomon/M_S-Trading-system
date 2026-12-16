// MC-FINAL-E2E-015: OWNER-RUN, read-only. Shows WHY an official CBE receipt is "unreadable" without showing the receipt.
// Makes one request to the official CBE host with the processor's own retrieval rules and prints only the shape of the
// answer: its kind, size, how much visible text it has and the NAMES of the fields the processor would read. No link,
// name, amount, account or reference is printed or stored. LINK = the receipt link from the merchant phone's own CBE SMS.
//   PC (repo root):  $env:LINK = Read-Host 'CBE receipt link'; Get-Content scripts\cbe-receipt-probe.mjs | node --input-type=module -
//   VPS container:   see docs/reports/MC-FINAL-E2E-015.md, section 12
const m = await import("./services/receipt-processor/cbe-receipt.mjs");
const r = await m.retrieveReceipt(process.env.LINK);
const html = r.ok && r.kind === "html" ? r.body.toString("utf8") : "";
const text = m.htmlToText(html);
const read = html
  ? await m.enrichReceipt(process.env.LINK, { retrieve: async () => r })
  : null;
console.log(
  r.ok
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
);
