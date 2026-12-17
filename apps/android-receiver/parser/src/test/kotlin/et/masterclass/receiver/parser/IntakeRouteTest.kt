package et.masterclass.receiver.parser

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * MC-TELEBIRR-RECEIVER-001: the phone-side route of one SMS, end to end through the parser and the capture screen.
 * ALL VALUES ARE INVENTED (names, phones, amounts, references); only the sentence structure follows the provider formats.
 */
class IntakeRouteTest {
    private val telebirr = "Dear QA Recipient\n\nYou have received ETB 3,000.00 from QA Sample Payer(2519****0001) 100209 on 15/12/2026 19:58:21. " +
        "Your transaction number is QAREF0001. Your current E-Money Account balance is ETB 15,416.30.\n\nThank you for using telebirr\n\nEthio telecom"
    private val cbe = "Dear QA Recipient You have received ETB 3,300.00 from account 1****4321 (QA PAYER) to your account 1****1234. " +
        "Your current balance is ETB 12,345.67. Thanks for Banking with CBE. https://mbreciept.cbe.com.et/v2-QA0000TOKEN for feedback: https://feedback.example.invalid/f"
    private val authorized = setOf("127", "CBE")
    private val production = emptyList<Template>() // the production flavor parses nothing on the phone
    private val qa = DevelopmentTemplates.ALL

    private fun route(sender: String, body: String, consent: Boolean = true, templates: List<Template> = production, senders: Set<String> = authorized) =
        IntakeRoute.of(SmsParser.parse(sender, body, templates), MerchantCapture.screen(sender, body, senders), consent)

    @Test fun telebirr127IsCapturedAsRawTextInProductionAndParsedInTheQaBuild() {
        assertEquals(IntakeRoute.Route("captured", IntakeRoute.Action.RAW), route("127", telebirr))
        assertEquals(IntakeRoute.Route("parsed", IntakeRoute.Action.EVENT), route("127", telebirr, templates = qa))
        // Sender case and surrounding whitespace do not matter; no alias ("+127", "telebirr") is adopted.
        assertEquals("captured", route(" 127 ", telebirr).stage)
        assertEquals("ignSender", route("+127", telebirr).stage)
        assertEquals("ignSender", route("TELEBIRR", telebirr).stage)
    }

    @Test fun cbeNoticeWithoutFtReferenceIsStillCapturedForTheBackendCandidate() {
        assertEquals(IntakeRoute.Route("captured", IntakeRoute.Action.RAW), route("cbe", cbe))
        val json = MerchantCapture.toRawEventJson("sms-0123456789abcdef", "CBE", cbe, 1_765_443_600_000, 1)
        assertTrue(json.contains("\"type\":\"sms_raw\"") && json.contains("mbreciept"))
    }

    @Test fun multipartPartsJoinedInOrderAreOneMessageAndOneEvent() {
        // Telephony delivers every part of one concatenated SMS in one broadcast; SmsReceiver joins them in order per sender.
        val parts = telebirr.chunked(67) // UCS-2 segment size
        val joined = parts.joinToString("")
        assertEquals(telebirr, joined)
        assertEquals("captured", route("127", joined).stage)
        assertEquals(eventId("127", 5, telebirr), eventId("127", 5, joined))
        // A missing or misordered part is a different message: never the same event id, never silently "fixed".
        assertTrue(eventId("127", 5, parts.drop(1).joinToString("")) != eventId("127", 5, telebirr))
        assertTrue(eventId("127", 5, parts.reversed().joinToString("")) != eventId("127", 5, telebirr))
    }

    @Test fun unicodeWhitespaceEtbAndTimeVariantsStayEligible() {
        for (b in listOf(
            telebirr.replace("\n", "\r\n"),
            telebirr.replace(" ", " "), // no-break spaces
            telebirr.replace("ETB 3,000.00", "3,000.00 ETB"),
            telebirr.replace("ETB 3,000.00", "3000 Birr"),
            telebirr.replace("ETB 3,000.00", "3,000.00 ብር"),
            telebirr.replace("15/12/2026 19:58:21", "2026-12-15 19:58"),
            telebirr.uppercase(),
        )) assertEquals("captured", route("127", b).stage, b)
    }

    @Test fun captureOffOrMissingSenderConfigForwardsNothingButIsCountedByReason() {
        assertEquals(IntakeRoute.Route("ignCaptureOff", IntakeRoute.Action.NONE), route("127", telebirr, consent = false))
        // Sender list not yet received after pairing: nothing is authorized, nothing leaves the phone.
        assertEquals(IntakeRoute.Route("ignSender", IntakeRoute.Action.NONE), route("127", telebirr, senders = emptySet()))
    }

    @Test fun unauthorizedNonPaymentAndOtpMessagesAreRejected() {
        assertEquals("ignSender", route("+251911000000", telebirr).stage)
        assertEquals("ignNotPayment", route("127", "Your telebirr verification code is 482913. Do not share it.").stage)
        assertEquals("ignNotPayment", route("127", "Your OTP is 1234 for receiving ETB 50.00").stage)
        assertEquals("ignNotPayment", route("127", "Enjoy 20% bonus this weekend with telebirr! Ethio telecom").stage)
        assertEquals("ignNotPayment", route("127", "Dear X You have transferred ETB 200.00 to Y(2519****5678) on 11/12/2025 09:00:00. Your transaction number is QAOUT0001.").stage)
        assertEquals("ignNotPayment", route("127", "Dear X You have paid ETB 150.00 for goods. Your transaction number is QAOUT0002.").stage)
    }

    @Test fun incompleteOrUnclearPaymentIsNeverSilentlyDropped() {
        // QA build: template sender, unsupported date format -> Unparsed -> with consent the full text goes to the backend for review.
        val variant = telebirr.replace("15/12/2026 19:58:21", "Dec 15 2026 19:58:21")
        assertEquals(IntakeRoute.Route("captured", IntakeRoute.Action.RAW), route("127", variant, templates = qa))
        // Without consent the template sender still produces the content-free "unparsed" notice, as before.
        assertEquals(IntakeRoute.Route("unparsed", IntakeRoute.Action.EVENT), route("127", variant, consent = false, templates = qa))
        // Direction unclear: a content-free notice (time and provider only), never the text, never a credit.
        assertEquals(IntakeRoute.Route("ambiguous", IntakeRoute.Action.NOTICE), route("127", "You have received ETB 900.00 and sent ETB 100.00"))
        assertEquals(IntakeRoute.Route("ambiguous", IntakeRoute.Action.NOTICE), route("127", "ገቢ ተደርጓል 3,000.00 ብር"))
        val notice = toEventJson(ParseResult.Unparsed(Provider.TELEBIRR), "sms-0123456789abcdef", 1_765_443_600_000, false)!!
        assertEquals("{\"eventId\":\"sms-0123456789abcdef\",\"type\":\"unparsed\",\"provider\":\"telebirr\",\"occurredAt\":\"2025-12-11T09:00:00Z\"}", notice)
    }

    @Test fun occurredAtIsNeverAheadOfArrivalAndClockSkewIsCorrectedOnlyBeyondAMinute() {
        assertEquals(1_000L, IntakeRoute.occurredAt(1_000, 2_000))
        assertEquals(2_000L, IntakeRoute.occurredAt(3 * 3600_000L + 2_000, 2_000)) // service centre stamped +3 h
        assertEquals(0L, ClockSkew.offset(1_000_000, 1_000_000 - 59_000))
        assertEquals(10 * 60_000L, ClockSkew.offset(1_000_000 + 10 * 60_000, 1_000_000))
        assertEquals(-7 * 60_000L, ClockSkew.offset(1_000_000, 1_000_000 + 7 * 60_000))
    }

    @Test fun duplicateBroadcastIsOneEventId() {
        assertEquals(eventId("127", 1_765_443_600_000, telebirr), eventId("127", 1_765_443_600_000, telebirr))
        assertFalse(eventId("127", 1_765_443_600_000, telebirr) == eventId("127", 1_765_443_600_001, telebirr))
    }
}
