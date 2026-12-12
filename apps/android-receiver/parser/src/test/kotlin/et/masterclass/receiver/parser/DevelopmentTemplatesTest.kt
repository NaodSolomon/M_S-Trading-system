package et.masterclass.receiver.parser

import java.time.Instant
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class DevelopmentTemplatesTest {
    private data class Fixture(val expect: List<String>, val sender: String, val forbid: List<String>, val body: String)

    private val received = 1_765_443_600_000L // 2025-12-11T09:00:00Z, the SMS receive time

    // Blank lines inside a body are kept: they are part of the whitespace-variation cases.
    private fun fixtures(): List<Fixture> {
        val text = javaClass.getResource("/dev-genuine-sms-v1.txt")!!.readText().replace("\r", "")
        return text.split("\n---\n").map { block ->
            val lines = block.lines().filterNot { it.startsWith("#") }.dropWhile { it.isBlank() }
            val forbid = lines.getOrNull(2)?.takeIf { it.startsWith("FORBID: ") }
            Fixture(
                lines[0].removePrefix("EXPECT: ").split(" "),
                lines[1].removePrefix("SENDER: "),
                forbid?.removePrefix("FORBID: ")?.split("|").orEmpty(),
                lines.drop(if (forbid == null) 2 else 3).joinToString("\n").trimEnd(),
            )
        }
    }

    private fun opt(s: String) = s.takeUnless { it == "-" }

    @Test
    fun fixturesParseExactly() {
        val all = fixtures()
        assertTrue(all.size >= 20)
        assertTrue(all.count { it.expect[0] == "credit" } >= 5)
        for (f in all) {
            val r = SmsParser.parse(f.sender, f.body, DevelopmentTemplates.ALL)
            val e = f.expect
            val expected: ParseResult = when (e[0]) {
                "credit" -> ParseResult.Credit(
                    templateId = e[6], provider = Provider.valueOf(e[1].uppercase()), reference = opt(e[2]),
                    amountMinor = e[3].toLong(), accountRef = opt(e[4]), payerHint = opt(e[5]),
                    receiptKey = opt(e[7])?.let(::sha256Hex), occurredAtMillis = opt(e[8])?.let { Instant.parse(it).toEpochMilli() },
                )
                "unparsed" -> ParseResult.Unparsed(Provider.valueOf(e[1].uppercase()))
                else -> ParseResult.Ignored
            }
            assertEquals(expected, r, "fixture: ${f.body}")
            if (r is ParseResult.Credit) assertTrue((r.reference == null) != (r.receiptKey == null), "exactly one of reference/receiptKey")
        }
    }

    @Test
    fun emittedJsonNeverLeaksSensitiveText() {
        for (f in fixtures().filter { it.expect[0] == "credit" }) {
            val r = SmsParser.parse(f.sender, f.body, DevelopmentTemplates.ALL)
            val json = toEventJson(r, eventId(f.sender, received, f.body), received, synthetic = false)!!
            val token = opt(f.expect[7])
            val leaks = f.forbid + listOfNotNull(token) + listOf("http", "balance", "Dear")
            for (s in leaks) assertFalse(s.lowercase() in json.lowercase(), "'$s' leaked in $json")
        }
    }

    @Test
    fun cbeJsonHasNullReferenceReceiptKeyAndReceivedTime() {
        val f = fixtures().first()
        val r = SmsParser.parse(f.sender, f.body, DevelopmentTemplates.ALL)
        val id = eventId(f.sender, received, f.body)
        val key = sha256Hex("v2-Q7xK9mP2wL4nR8tY_vB3-zH6")
        assertTrue(Regex("^[a-f0-9]{64}$").matches(key))
        assertEquals(
            """{"eventId":"$id","type":"credit","provider":"cbe","reference":null,"receiptKey":"$key","amountMinor":330000,"currency":"ETB","accountRef":"1234","payerHint":"4321","templateId":"dev-cbe-credit-v1","synthetic":false,"occurredAt":"2025-12-11T09:00:00Z","timeSource":"received"}""",
            toEventJson(r, id, received, synthetic = false),
        )
    }

    @Test
    fun telebirrJsonUsesMessageTime() {
        val f = fixtures().first { it.expect.getOrNull(6) == "dev-telebirr-credit-v1" }
        val r = SmsParser.parse(f.sender, f.body, DevelopmentTemplates.ALL)
        val id = eventId(f.sender, received, f.body)
        assertEquals(
            """{"eventId":"$id","type":"credit","provider":"telebirr","reference":"CLB0SYN123","amountMinor":300000,"currency":"ETB","accountRef":null,"payerHint":"5678","templateId":"dev-telebirr-credit-v1","synthetic":false,"occurredAt":"2025-12-11T11:05:30Z","timeSource":"message"}""",
            toEventJson(r, id, received, synthetic = false),
        )
    }

    @Test
    fun duplicateMessageKeepsEventId() {
        val f = fixtures().first()
        assertEquals(eventId(f.sender, received, f.body), eventId(f.sender, received, f.body))
        assertNotEquals(eventId(f.sender, received, f.body), eventId(f.sender, received + 1, f.body))
    }

    @Test
    fun messageTimeFormats() {
        val expected = Instant.parse("2025-12-11T11:05:00Z").toEpochMilli()
        assertEquals(expected, SmsParser.parseMessageTime("11/12/2025", "14:05"))
        assertEquals(expected, SmsParser.parseMessageTime("2025-12-11", "14:05:00"))
        assertNull(SmsParser.parseMessageTime("31/02/2025", "14:05"))
        assertNull(SmsParser.parseMessageTime("2025/12/11", "14:05"))
        assertNull(SmsParser.parseMessageTime("11/12/2025", "24:00"))
    }

    @Test
    fun developmentTemplatesStayOutOfSyntheticSet() {
        val devIds = DevelopmentTemplates.ALL.map { it.id }
        assertEquals(listOf("dev-cbe-credit-v1", "dev-telebirr-credit-v1"), devIds)
        assertTrue(devIds.all { it.startsWith("dev-") })
        assertTrue(devIds.none { id -> SyntheticTemplates.ALL.any { it.id == id } })
    }

    @Test
    fun syntheticTemplatesIgnoreGenuineFormats() {
        for (f in fixtures()) assertFalse(SmsParser.parse(f.sender, f.body, SyntheticTemplates.ALL) is ParseResult.Credit)
    }
}
