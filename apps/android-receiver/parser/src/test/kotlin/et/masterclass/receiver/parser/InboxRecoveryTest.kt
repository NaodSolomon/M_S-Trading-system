package et.masterclass.receiver.parser

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** MC-ANDROID-SMS-RECOVERY-034. Invented senders, names, amounts and references only. */
class InboxRecoveryTest {
    private val now = java.time.Instant.parse("2026-12-17T11:00:00Z").toEpochMilli()
    private val min = 60_000L
    private val day = 24 * 60 * min
    private val senders = setOf("127", "CBE")
    private val incomingTelebirr = "Dear Test Merchant\nYou have received ETB 3,150.00 from Test Payer(2519****0001) on 17/12/2026 13:44:33. Your transaction number is TST0RECOV1. Thank you for using telebirr"
    private val outgoingTelebirr = "You have transferred ETB 500.00 to Test Shop on 17/12/2026 10:00:00. Your transaction number is TST0OUT001."
    private val otp = "Your telebirr verification code is 123456. Do not share it."
    private val incomingCbe = "Dear Test, your Account 1*****0001 has been Credited with ETB 2,000.00 from Test Payer, on 17/12/2026 at 09:00:00."
    private fun row(address: String, body: String, at: Long) = InboxRecovery.Row(address, body, sentMs = at - 2_000, receivedMs = at)

    @Test fun recoveredIdEqualsTheLiveBroadcastId() {
        val r = row("127", incomingTelebirr, now - 5 * min)
        assertEquals(eventId("127", r.sentMs, incomingTelebirr), r.eventId) // SmsReceiver hashes originatingAddress|timestampMillis|joined body
    }

    @Test fun onlyAuthorizedSendersInsideTheWindowAndAfterConsent() {
        val consent = now - 3 * day
        val rows = listOf(
            row("127", incomingTelebirr, now - 1 * day),          // eligible
            row(" cbe ", incomingCbe, now - 2 * day),              // eligible: sender normalised like the live path
            row("+251911000000", incomingTelebirr, now - 1 * day), // personal sender: never
            row("127", incomingTelebirr, now - 4 * day),           // before the current consent: excluded (withdrawn period)
            row("127", incomingTelebirr, now + 10 * min),          // future arrival: excluded
        )
        val out = InboxRecovery.eligible(rows, senders, consent, now, emptySet())
        assertEquals(listOf(" cbe ", "127"), out.map { it.address })
    }

    @Test fun windowIsBoundedEvenWithOldConsent() {
        val rows = listOf(row("127", incomingTelebirr, now - 8 * day), row("127", incomingTelebirr + " ", now - 6 * day))
        assertEquals(1, InboxRecovery.eligible(rows, senders, now - 60 * day, now, emptySet()).size)
        assertEquals(now - InboxRecovery.WINDOW_MS, InboxRecovery.since(now, now - 60 * day))
    }

    @Test fun nothingWithoutConsentOrSenders() {
        val rows = listOf(row("127", incomingTelebirr, now - min))
        assertTrue(InboxRecovery.eligible(rows, senders, 0, now, emptySet()).isEmpty())
        assertTrue(InboxRecovery.eligible(rows, emptySet(), now - day, now, emptySet()).isEmpty())
    }

    @Test fun alreadyQueuedOrAcknowledgedAndRepeatedRowsAreSkipped() {
        val a = row("127", incomingTelebirr, now - min)
        val rows = listOf(a, a.copy(), row("127", incomingTelebirr + ".", now - 2 * min))
        assertEquals(1, InboxRecovery.eligible(rows, senders, now - day, now, setOf(a.eventId)).size)
    }

    @Test fun eligibleRowsStillGoThroughTheLiveScreen() {
        // Recovery only selects rows; MerchantCapture decides. Outgoing, OTP and unclear text never become a raw upload.
        val consent = now - day
        val rows = listOf(row("127", incomingTelebirr, now - 4 * min), row("127", outgoingTelebirr, now - 3 * min), row("127", otp, now - 2 * min), row("CBE", incomingCbe, now - min))
        val routes = InboxRecovery.eligible(rows, senders, consent, now, emptySet()).map {
            IntakeRoute.of(ParseResult.Ignored, MerchantCapture.screen(it.address, it.body, senders), consent = true).stage
        }
        assertEquals(listOf("captured", "ignNotPayment", "ignNotPayment", "captured"), routes)
    }
}
