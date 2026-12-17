package et.masterclass.receiver.parser

import kotlin.test.Test
import kotlin.test.assertEquals

/** MC-ANDROID-RECEIVER-FINAL-RELIABILITY-024. Invented ids and times only. */
class QueuePolicyTest {
    private val t0 = java.time.Instant.parse("2026-12-11T09:00:00Z").toEpochMilli()
    private val day = 24L * 3600 * 1000
    private fun raw(id: String, at: Long) = MerchantCapture.toRawEventJson(id, "127", "You have received ETB 3,000.00", at, 1)
    private fun notice(id: String, at: Long) = """{"eventId":"$id","type":"unparsed","provider":"telebirr","occurredAt":"${java.time.Instant.ofEpochMilli(at)}"}"""

    @Test fun sendsAFreshRawCaptureUnderCurrentConsent() =
        assertEquals(QueuePolicy.Disposition.SEND, QueuePolicy.disposition("sms-aaaaaaaa", raw("sms-aaaaaaaa", t0), consentAt = t0 - day, now = t0 + 60_000))

    @Test fun expiresAtThirtyDaysFromArrivalWhateverTheType() {
        assertEquals(QueuePolicy.Disposition.SEND, QueuePolicy.disposition("sms-aaaaaaaa", raw("sms-aaaaaaaa", t0), t0 - day, t0 + 30 * day))
        assertEquals(QueuePolicy.Disposition.EXPIRED, QueuePolicy.disposition("sms-aaaaaaaa", raw("sms-aaaaaaaa", t0), t0 - day, t0 + 30 * day + 1))
        assertEquals(QueuePolicy.Disposition.EXPIRED, QueuePolicy.disposition("ntf-bbbbbbbb", notice("ntf-bbbbbbbb", t0), 0, t0 + 31 * day))
    }

    @Test fun withdrawnConsentDropsRawCapturesButNotContentFreeNotices() {
        assertEquals(QueuePolicy.Disposition.WITHDRAWN, QueuePolicy.disposition("sms-aaaaaaaa", raw("sms-aaaaaaaa", t0), consentAt = 0, now = t0 + 1000))
        assertEquals(QueuePolicy.Disposition.SEND, QueuePolicy.disposition("ntf-bbbbbbbb", notice("ntf-bbbbbbbb", t0), consentAt = 0, now = t0 + 1000))
    }

    @Test fun aCaptureFromAnEarlierConsentIsNotReplayedAfterConsentIsGivenAgain() {
        val regranted = t0 + day
        assertEquals(QueuePolicy.Disposition.WITHDRAWN, QueuePolicy.disposition("sms-aaaaaaaa", raw("sms-aaaaaaaa", t0), regranted, regranted + 1000))
        // a message that arrived just after the new consent, with a service-centre time a few minutes early, is still sent
        assertEquals(QueuePolicy.Disposition.SEND, QueuePolicy.disposition("sms-cccccccc", raw("sms-cccccccc", regranted - 5 * 60_000), regranted, regranted + 1000))
    }

    @Test fun anItemThatIsNotTheEventItsFileNamesIsMalformed() {
        assertEquals(QueuePolicy.Disposition.MALFORMED, QueuePolicy.disposition("sms-other000", raw("sms-aaaaaaaa", t0), t0 - day, t0))
        assertEquals(QueuePolicy.Disposition.MALFORMED, QueuePolicy.disposition("sms-aaaaaaaa", "{\"eventId\":\"sms-aaaaaaaa\"}", t0 - day, t0))
        assertEquals(QueuePolicy.Disposition.MALFORMED, QueuePolicy.disposition("x", "not json", t0 - day, t0))
    }

    @Test fun readsWholeRequestFailuresWithoutBlamingTheEvents() {
        assertEquals(QueuePolicy.Failure.CLOCK, QueuePolicy.failure(401, "stale"))
        assertEquals(QueuePolicy.Failure.REFUSED, QueuePolicy.failure(401, "bad_signature"))
        assertEquals(QueuePolicy.Failure.REFUSED, QueuePolicy.failure(401, null))
        assertEquals(QueuePolicy.Failure.PROTOCOL, QueuePolicy.failure(400, null))
        assertEquals(QueuePolicy.Failure.PROTOCOL, QueuePolicy.failure(413, null))
        assertEquals(QueuePolicy.Failure.TRANSIENT, QueuePolicy.failure(503, null))
        assertEquals(QueuePolicy.Failure.TRANSIENT, QueuePolicy.failure(429, null))
        assertEquals("other", QueuePolicy.refusalCode("something_new"))
        assertEquals("replay", QueuePolicy.refusalCode("replay"))
    }

    @Test fun aBatchNeverExceedsTheBodyCapEvenForAmharicOrEscapedText() {
        val amharic = MerchantCapture.toRawEventJson("sms-dddddddd", "127", "ብ".repeat(1000), t0, 20) // 3 bytes per character
        val escaped = MerchantCapture.toRawEventJson("sms-eeeeeeee", "127", "\n".repeat(1000), t0, 20) // \u000a: 6 bytes each
        for (e in listOf(amharic, escaped)) {
            val items = List(QueuePolicy.BATCH) { e }
            val k = QueuePolicy.fit(items)
            val body = "{\"events\":" + Json.array(items.take(k)) + "}"
            assert(k >= 1 && body.toByteArray().size <= QueuePolicy.MAX_BODY_BYTES) { "k=$k bytes=${body.toByteArray().size}" }
        }
        assertEquals(QueuePolicy.BATCH, QueuePolicy.fit(List(50) { raw("sms-ffffffff", t0) })) // ordinary messages: a full batch
    }
}
