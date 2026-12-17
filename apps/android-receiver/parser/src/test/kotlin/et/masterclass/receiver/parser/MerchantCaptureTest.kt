package et.masterclass.receiver.parser

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** Fictional wording and a fictional sender id only; nothing here is a real CBE or Telebirr message or sender. */
class MerchantCaptureTest {
    private val authorized = setOf("TESTSENDER")
    private val payment = "SYNTHETIC: You have received ETB 3,000.00 from A. Person. Ref SYN12345AB. Not a real message."

    /** MC-036A: desktop Java accepts inline flags that Android's ICU regex rejects at class load; keep them out of the app's patterns. */
    @Test fun noRegexFlagThatAndroidRejects() {
        val sources = java.io.File("src/main/kotlin").walk().filter { it.extension == "kt" }.toList()
        assertTrue(sources.isNotEmpty())
        for (f in sources) assertFalse(Regex("""\(\?[a-zA-Z]*U|UNICODE_CHARACTER_CLASS""").containsMatchIn(f.readText()), "${f.name}: (?U) / UNICODE_CHARACTER_CLASS crash on Android")
    }

    @Test fun authorizedSenderWithIncomingPaymentIsCaptured() =
        assertEquals(MerchantCapture.Decision.CAPTURE, MerchantCapture.screen(" testsender ", payment, authorized))

    @Test fun emptyOrDifferentSenderListNeverCaptures() {
        assertEquals(MerchantCapture.Decision.UNAUTHORIZED, MerchantCapture.screen("TESTSENDER", payment, emptySet()))
        assertEquals(MerchantCapture.Decision.UNAUTHORIZED, MerchantCapture.screen("+251911000000", payment, authorized))
    }

    @Test fun otpAndAuthenticationMessagesAreRejectedEvenFromAnAuthorizedSender() {
        for (b in listOf(
            "Your OTP is 123456. Do not share. ETB 3,000.00 transfer pending.",
            "Verification code 998877 to receive ETB 100.",
            "Password reset requested. You have received ETB 5.",
            "Use code is 4411 to sign in",
        )) assertEquals(MerchantCapture.Decision.REJECTED, MerchantCapture.screen("TESTSENDER", b, authorized), b)
    }

    @Test fun unrelatedMessagesAreRejected() {
        assertEquals(MerchantCapture.Decision.REJECTED, MerchantCapture.screen("TESTSENDER", "Happy new year from your bank!", authorized))
        assertEquals(MerchantCapture.Decision.REJECTED, MerchantCapture.screen("TESTSENDER", "Dial *999# for your offers", authorized))
    }

    @Test fun amountWithoutClearIncomingDirectionStaysOnThePhone() {
        // Both directions named, or none: ambiguous (only a content-free notice leaves the phone, see IntakeRoute).
        assertEquals(MerchantCapture.Decision.AMBIGUOUS, MerchantCapture.screen("TESTSENDER", "You have received ETB 10 and sent ETB 5", authorized))
        assertEquals(MerchantCapture.Decision.AMBIGUOUS, MerchantCapture.screen("TESTSENDER", "Your balance is ETB 1,200.00", authorized))
        // Only an outgoing word: the merchant's own debit or transfer, never reported.
        assertEquals(MerchantCapture.Decision.REJECTED, MerchantCapture.screen("TESTSENDER", "ETB 500.00 debited from your account", authorized))
    }

    @Test fun unknownTemplateWordingStillCapturesWhenItPositivelyLooksLikeAPayment() =
        assertEquals(MerchantCapture.Decision.CAPTURE, MerchantCapture.screen("TESTSENDER", "Dear customer your account was credited with 250.50 Birr. SYNREF99ZZ", authorized))

    @Test fun rawEventJsonIsStablePerMessageAndCarriesTheCompleteText() {
        val id = eventId("TESTSENDER", 1_700_000_000_000, payment)
        assertEquals(id, eventId("TESTSENDER", 1_700_000_000_000, payment)) // duplicate delivery = same id
        val json = MerchantCapture.toRawEventJson(id, "TESTSENDER", payment, 1_700_000_000_000, 2)
        assertTrue(json.contains("\"type\":\"sms_raw\"") && json.contains("\"parts\":2") && json.contains("SYN12345AB"))
        assertFalse(json.contains("\n"))
    }

    @Test fun multipartBodiesJoinedInOrderGiveOneEvent() {
        val whole = "You have received ETB 3,000.00 from A. Person. " + "x".repeat(150) + " Ref SYN12345AB."
        val joined = listOf(whole.take(153), whole.drop(153)).joinToString("")
        assertEquals(eventId("TESTSENDER", 5, whole), eventId("TESTSENDER", 5, joined))
    }
}
