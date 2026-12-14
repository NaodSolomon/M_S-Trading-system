package et.masterclass.receiver.parser

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class SmsParserTest {
    private data class Fixture(val expect: List<String>, val sender: String, val body: String)

    private fun fixtures(): List<Fixture> {
        val text = javaClass.getResource("/synthetic-sms-v1.txt")!!.readText().replace("\r", "")
        return text.split("\n---\n").map { block ->
            val lines = block.lines().filterNot { it.startsWith("#") || it.isBlank() }
            Fixture(lines[0].removePrefix("EXPECT: ").split(" "), lines[1].removePrefix("SENDER: "), lines.drop(2).joinToString("\n"))
        }
    }

    @Test
    fun syntheticFixturesParseExactly() {
        val all = fixtures()
        assertTrue(all.size >= 9)
        for (f in all) {
            val r = SmsParser.parse(f.sender, f.body, SyntheticTemplates.ALL)
            val expected: ParseResult = when (f.expect[0]) {
                "credit" -> ParseResult.Credit(f.expect[6], Provider.valueOf(f.expect[1].uppercase()), f.expect[2], f.expect[3].toLong(), f.expect[4], f.expect[5])
                "reversal" -> ParseResult.Reversal(f.expect[3], Provider.valueOf(f.expect[1].uppercase()), f.expect[2])
                "unparsed" -> ParseResult.Unparsed(Provider.valueOf(f.expect[1].uppercase()))
                else -> ParseResult.Ignored
            }
            assertEquals(expected, r, "fixture: ${f.body}")
        }
    }

    @Test
    fun productionAllowlistIgnoresEverything() {
        for (f in fixtures()) assertEquals(ParseResult.Ignored, SmsParser.parse(f.sender, f.body, emptyList()))
    }

    @Test
    fun phoneQaTemplatesAcceptAnySenderButNeverReportPersonalMessages() {
        val qa = SyntheticTemplates.ALL + SyntheticTemplates.PHONE_QA
        val body = "SYNTHETIC CBE: Account ****0101 credited with ETB 3,000.00 from ****0001. Ref QATEST0001."
        assertEquals(ParseResult.Credit("synthetic-cbe-phone-v1", Provider.CBE, "QATEST0001", 300000, "0101", "0001"), SmsParser.parse("+251911000000", body, qa))
        // The emulator sender still uses its own template.
        assertEquals("synthetic-cbe-v1", (SmsParser.parse("SYN-CBE", body, qa) as ParseResult.Credit).templateId)
        // Personal messages and look-alikes from an unknown number: nothing leaves the phone (not even "unparsed").
        assertEquals(ParseResult.Ignored, SmsParser.parse("+251911000000", "See you at 5, bring the 3,000 ETB", qa))
        assertEquals(ParseResult.Ignored, SmsParser.parse("+251911000000", "CBE: Account ****0101 credited with ETB 3,000.00 from ****0001. Ref QATEST0001.", qa))
        assertEquals(ParseResult.Ignored, SmsParser.parse("+251911000000", "SYNTHETIC CBE: Credit Ref QATEST0001 has been reversed.", qa))
        // The production list (empty) and the emulator-only list still ignore phone senders.
        assertEquals(ParseResult.Ignored, SmsParser.parse("+251911000000", body, SyntheticTemplates.ALL))
        assertEquals(ParseResult.Ignored, SmsParser.parse("+251911000000", body, emptyList()))
        // An allowlisted sender with an unknown wording is still reported as unparsed (no content).
        assertEquals(ParseResult.Unparsed(Provider.CBE), SmsParser.parse("SYN-CBE", "SYNTHETIC CBE: something new", qa))
    }

    @Test
    fun amounts() {
        assertEquals(330000L, SmsParser.parseAmountMinor("3,300.00"))
        assertEquals(300000L, SmsParser.parseAmountMinor("3000"))
        assertNull(SmsParser.parseAmountMinor("3,30"))
        assertNull(SmsParser.parseAmountMinor("0"))
    }

    @Test
    fun eventJsonMatchesWorkerContractAndHasNoBody() {
        val body = "SYNTHETIC CBE: Account ****1234 credited with ETB 3,300.00 from ****9876. Ref FT00A1234567."
        val r = SmsParser.parse("SYN-CBE", body, SyntheticTemplates.ALL)
        val id = eventId("SYN-CBE", 1_765_443_600_000, body)
        assertEquals(id, eventId("SYN-CBE", 1_765_443_600_000, body), "duplicate broadcast keeps the same event id")
        val json = toEventJson(r, id, 1_765_443_600_000, synthetic = true)!!
        assertEquals(
            """{"eventId":"$id","type":"credit","provider":"cbe","reference":"FT00A1234567","amountMinor":330000,"currency":"ETB","accountRef":"1234","payerHint":"9876","templateId":"synthetic-cbe-v1","synthetic":true,"occurredAt":"2025-12-11T09:00:00Z","timeSource":"received"}""",
            json,
        )
        assertTrue("credited" !in json)
        assertNull(toEventJson(ParseResult.Ignored, id, 0, true))
    }

    @Test
    fun notificationChannelIsMarkedOnTheWireAndSmsStaysAsBefore() {
        val body = "SYNTHETIC CBE: Account ****1234 credited with ETB 3,300.00 from ****9876. Ref FT00A1234567."
        val r = SmsParser.parse("SYN-CBE", body, SyntheticTemplates.ALL)
        val sms = toEventJson(r, "sms-0123456789abcdef", 1_765_443_600_000, synthetic = true)!!
        val ntf = toEventJson(r, "ntf-0123456789abcdef", 1_765_443_600_000, synthetic = true, channel = "notification")!!
        assertTrue("channel" !in sms, "SMS events keep the wire format older Workers accept")
        assertEquals(sms.replace("sms-", "ntf-").removeSuffix("}") + ",\"channel\":\"notification\"}", ntf, "same facts on both channels")
    }

    @Test
    fun heartbeatStagesAreANestedObjectOfCounts() {
        assertEquals(
            "{\"lastSmsAt\":null,\"stages\":{\"received\":3,\"parsed\":1}}",
            Json.obj(mapOf("lastSmsAt" to null, "stages" to mapOf("received" to 3, "parsed" to 1))),
        )
    }

    @Test
    fun jsonEscaping() {
        assertEquals("\"a\\\"b\\\\c\\u000a\"", Json.str("a\"b\\c\n"))
    }
}
