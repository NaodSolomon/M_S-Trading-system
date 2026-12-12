package et.masterclass.receiver.parser

/**
 * DEVELOPMENT templates for the genuine CBE and Telebirr incoming-credit formats. PROVISIONAL:
 * derived from anonymized message structures only, not yet validated against matched evidence.
 * INACTIVE: no app flavor references these (production allowlist stays empty, synthetic flavor keeps
 * [SyntheticTemplates]) until matched evidence and approval clear release gates D02/D03.
 *
 * Neither template captures names, balances, URLs, receipt tokens or the unexplained Telebirr numeric field.
 */
object DevelopmentTemplates {
    private const val AMOUNT = """(?<amount>[\d,]+(?:\.\d{2})?)"""
    private const val BALANCE = """[\d,]+(?:\.\d{2})?"""

    val ALL = listOf(
        // No FT reference in this format: the receipt-link token is hashed into receiptKey. "mbreciept" is the
        // provider's own spelling. No time in the body, so occurredAt is the SMS receive time.
        Template(
            id = "dev-cbe-credit-v1",
            provider = Provider.CBE,
            senders = setOf("CBE"),
            kind = Kind.CREDIT,
            pattern = Regex(
                """(?i)^\s*Dear\s+.+?\s+You\s+have\s+received\s+ETB\s+$AMOUNT\s+from\s+account\s+\d+\*+\d*?(?<payer>\d{4})\s*\([^()]*\)""" +
                    """\s+to\s+your\s+account\s+\d+\*+\d*?(?<account>\d{4})\s*\.\s+Your\s+current\s+balance\s+is\s+ETB\s+$BALANCE\s*\.""" +
                    """\s+Thanks\s+for\s+Banking\s+with\s+CBE\s*\.?\s+(?-i:https://mbreciept\.cbe\.com\.et/)(?<receipt>(?-i:v2-)[A-Za-z0-9_-]+)""" +
                    """\s+for\s+feedback\s*:\s*\S+\s*$""",
            ),
        ),
        // PROVISIONAL sender: "127" has only been observed on outgoing Telebirr messages; unconfirmed for credits.
        // The number between the payer and "on" has unknown meaning: matched, never captured.
        Template(
            id = "dev-telebirr-credit-v1",
            provider = Provider.TELEBIRR,
            senders = setOf("127"),
            kind = Kind.CREDIT,
            pattern = Regex(
                """(?i)^\s*Dear\s+.+?\s+You\s+have\s+received\s+ETB\s+$AMOUNT\s+from\s+[^()]+?\s*\(\s*\+?\d*\*+\d*?(?<payer>\d{4})\s*\)""" +
                    """\s*(?:\d+\s+)?on\s+(?<date>\d{1,4}[/-]\d{1,2}[/-]\d{1,4})\s+(?<time>\d{2}:\d{2}(?::\d{2})?)\s*\.""" +
                    """\s+Your\s+transaction\s+number\s+is\s+(?<ref>[A-Za-z0-9]+)\s*\.""" +
                    """\s+Your\s+current\s+E-Money\s+Account\s+balance\s+is\s+ETB\s+$BALANCE\s*\.""" +
                    """\s+Thank\s+you\s+for\s+using\s+telebirr\s+Ethio\s+telecom\s*\.?\s*$""",
            ),
        ),
    )
}
