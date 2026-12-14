package et.masterclass.receiver.parser

/**
 * SYNTHETIC templates. Invented wording, NOT derived from real CBE or Telebirr messages.
 * Only the `synthetic` app flavor references these; IDs start with "synthetic-" and the server
 * never allowlists them in production.
 */
object SyntheticTemplates {
    val ALL = listOf(
        Template(
            id = "synthetic-cbe-v1",
            provider = Provider.CBE,
            senders = setOf("SYN-CBE"),
            kind = Kind.CREDIT,
            pattern = Regex("""(?i)^SYNTHETIC CBE: Account \*+(?<account>\d{4}) credited with ETB (?<amount>[\d,]+(?:\.\d{2})?) from \*+(?<payer>\d{4})\. Ref (?<ref>[A-Z0-9]{6,32})\.$"""),
        ),
        Template(
            id = "synthetic-cbe-reversal-v1",
            provider = Provider.CBE,
            senders = setOf("SYN-CBE"),
            kind = Kind.REVERSAL,
            pattern = Regex("""(?i)^SYNTHETIC CBE: Credit Ref (?<ref>[A-Z0-9]{6,32}) has been reversed\.$"""),
        ),
        Template(
            id = "synthetic-telebirr-v1",
            provider = Provider.TELEBIRR,
            senders = setOf("SYNTELEBIRR"),
            kind = Kind.CREDIT,
            pattern = Regex("""(?i)^SYNTHETIC telebirr: You received ETB (?<amount>[\d,]+(?:\.\d{2})?) from \*+(?<payer>\d{4}) to wallet \*+(?<account>\d{4})\. Transaction ID (?<ref>[A-Z0-9]{6,32})\.$"""),
        ),
    )

    /**
     * Physical-phone QA (MC-INTEGRATION-007A): the same two SYNTHETIC credit wordings, accepted from ANY sender, so the
     * owner can text the test phone from a second phone. Only the synthetic (QA) app flavor includes these; every
     * event from that flavor is flagged synthetic=true and the Worker refuses synthetic events outside local/test.
     * The text must start with "SYNTHETIC": it imitates no bank, and anything else from an unknown sender is Ignored.
     */
    val PHONE_QA = ALL.filter { it.kind == Kind.CREDIT }.map {
        Template(it.id.replace("-v1", "-phone-v1"), it.provider, emptySet(), it.kind, it.pattern, anySender = true)
    }
}
