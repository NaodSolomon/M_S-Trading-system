package et.masterclass.receiver.parser

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * MC-034A: the two production wordings of 17 Dec 2026 (sanitized: fictional names, numbers, token and links) through the
 * phone's own stages: sender check, never-capture screen, direction, consent route and inbox recovery. The production
 * template list is empty, so every message reaches MerchantCapture exactly as here.
 */
class ProductionWording034ATest {
    private val senders = setOf("127", "CBE") // MERCHANT_SMS_SENDERS=CBE:cbe,127:telebirr, as the heartbeat delivers it
    private val telebirr = "Dear TEST MERCHANT\nYou have received ETB 3,150.00 from Test Customer(2519****1234)  on 17/12/2026 13:44:33. Your transaction number is DLH4OT6UXC. Your current E-Money Account balance is ETB 3,276.85.\nThank you for using telebirr\nEthio telecom"
    private val cbe = "Dear TEST MERCHANT You have received ETB 3,150.00 from account 1****1234 (Test Customer) to your account 1****2065. Your current balance is ETB 3,206.94. Thanks for Banking with CBE. https://mbreciept.cbe.com.et/v2-FICTIONALTESTTOKEN for feedback: https://forms.gle/FICTIONALTEST"

    @Test fun bothProductionWordingsAreCapturedFromTheirSenders() {
        assertEquals(MerchantCapture.Decision.CAPTURE, MerchantCapture.screen("127", telebirr, senders))
        assertEquals(MerchantCapture.Decision.CAPTURE, MerchantCapture.screen(" cbe ", cbe, senders))
    }

    @Test fun withConsentTheFullTextLeavesTheseRoutesWithoutConsentNothingDoes() {
        for ((s, b) in listOf("127" to telebirr, "CBE" to cbe)) {
            val parsed = SmsParser.parse(s, b, emptyList())
            assertEquals(IntakeRoute.Action.RAW, IntakeRoute.of(parsed, MerchantCapture.screen(s, b, senders), consent = true).action)
            assertEquals(IntakeRoute.Route("ignCaptureOff", IntakeRoute.Action.NONE), IntakeRoute.of(parsed, MerchantCapture.screen(s, b, senders), consent = false))
        }
    }

    @Test fun anUnlistedSenderOrTheOutgoingVariantIsNeverForwarded() {
        assertEquals(MerchantCapture.Decision.UNAUTHORIZED, MerchantCapture.screen("TELEBIRR", telebirr, senders))
        assertEquals(MerchantCapture.Decision.UNAUTHORIZED, MerchantCapture.screen("127", telebirr, emptySet())) // senders not yet delivered
        val sent = telebirr.replace("You have received ETB 3,150.00 from", "You have sent ETB 3,150.00 to")
        assertEquals(MerchantCapture.Decision.REJECTED, MerchantCapture.screen("127", sent, senders))
    }

    @Test fun inboxRecoveryHandsBothToTheSameIntakeWithTheLiveEventId() {
        val now = 1_797_000_000_000L
        val rows = listOf(InboxRecovery.Row("127", telebirr, now - 60_000, now - 59_000), InboxRecovery.Row("CBE", cbe, now - 30_000, now - 29_000))
        val todo = InboxRecovery.eligible(rows, senders, consentAt = now - 86_400_000, now = now, known = emptySet())
        assertEquals(2, todo.size)
        assertEquals(eventId("127", now - 60_000, telebirr), todo[0].eventId)
        assertTrue(todo.all { MerchantCapture.screen(it.address, it.body, senders) == MerchantCapture.Decision.CAPTURE })
    }
}
