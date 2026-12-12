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
    fun jsonEscaping() {
        assertEquals("\"a\\\"b\\\\c\\u000a\"", Json.str("a\"b\\c\n"))
    }
}
