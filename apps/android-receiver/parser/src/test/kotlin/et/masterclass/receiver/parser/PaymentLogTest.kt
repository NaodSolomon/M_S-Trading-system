package et.masterclass.receiver.parser

import et.masterclass.receiver.parser.PaymentLog.Entry
import et.masterclass.receiver.parser.PaymentLog.Reported
import et.masterclass.receiver.parser.PaymentLog.Status
import et.masterclass.receiver.parser.PaymentLog.Upload
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** MC-039B: the payment history shows every captured message with the state there is evidence for, and nothing more (fictional data). */
class PaymentLogTest {
    private fun e(id: String, upload: Upload, at: Long = 1_000, unclear: Boolean = false, recovered: Boolean = false, reason: String? = null) = Entry(id, "telebirr", at, unclear, recovered, upload, reason)
    private fun s(id: String, status: String, at: Long = 1_000, amount: Long? = 315_000, ref: String? = "FICTREF001") = Reported(id, "telebirr", at, amount, ref, status)
    private fun status(phone: Entry?, server: Reported?, queued: Boolean = false, uploading: Boolean = false): Status =
        PaymentLog.rows(listOfNotNull(phone), listOfNotNull(server), if (queued) setOf("m") else emptySet(), if (uploading) setOf("m") else emptySet()).single().status

    @Test fun `an entry survives storage exactly, and a damaged one is skipped instead of crashing the list`() {
        for (x in listOf(e("sms-1", Upload.REJECTED, reason = "before_test_reset"), e("sms-2", Upload.QUEUED, unclear = true, recovered = true), e("sms-3", Upload.ACCEPTED).copy(provider = "")))
            assertEquals(x, Entry.decode(x.id, x.encode()))
        for (bad in listOf("", "telebirr", "telebirr|x|0|0|QUEUED|", "telebirr|1|0|0|SOMETHING|")) assertNull(Entry.decode("sms-1", bad))
    }

    @Test fun `without a server report the phone says only what it knows, and never verified`() {
        assertEquals(Status.WAITING, status(e("m", Upload.QUEUED), null, queued = true))
        assertEquals(Status.UPLOADING, status(e("m", Upload.QUEUED), null, queued = true, uploading = true))
        assertEquals(Status.UNKNOWN, status(e("m", Upload.QUEUED), null)) // neither queued nor acknowledged: said, not hidden
        assertEquals(Status.RECEIVED, status(e("m", Upload.ACCEPTED), null))
        assertEquals(Status.UNCLEAR, status(e("m", Upload.ACCEPTED, unclear = true), null))
        assertEquals(Status.DUPLICATE, status(e("m", Upload.DUPLICATE), null))
        assertEquals(Status.REFUSED, status(e("m", Upload.REJECTED), null))
        assertEquals(Status.NOT_SENT, status(e("m", Upload.NOT_SENT), null))
        for (u in Upload.entries) for (unclear in listOf(true, false)) for (q in listOf(true, false))
            assertFalse(status(e("m", u, unclear = unclear), null, queued = q).group == PaymentLog.Group.VERIFIED, "$u")
    }

    @Test fun `only the server's word confirms or verifies a payment, and an unknown word is not more than received`() {
        val phone = e("m", Upload.ACCEPTED)
        assertEquals(Status.AWAITING, status(phone, s("m", "awaiting")))
        assertEquals(Status.CONFIRMED, status(phone, s("m", "credited")))
        assertEquals(Status.VERIFIED, status(phone, s("m", "matched")))
        assertEquals(Status.DECLINED, status(phone, s("m", "declined")))
        assertEquals(Status.REVERSED, status(phone, s("m", "reversed")))
        assertEquals(Status.RECEIVED, status(phone, s("m", "something_new")))
        assertEquals(PaymentLog.Group.WITH_SERVER, Status.AWAITING.group) // an accepted candidate is not a verified payment
    }

    @Test fun `one line per message, newest first, amount and reference only from the server`() {
        val phone = listOf(e("a", Upload.QUEUED, at = 3_000), e("b", Upload.ACCEPTED, at = 1_000), e("c", Upload.REJECTED, at = 2_000, reason = "before_test_reset"))
        val rows = PaymentLog.rows(phone, listOf(s("b", "credited", at = 1_500), s("old", "matched", at = 500)), setOf("a"), emptySet())
        assertEquals(listOf("a", "c", "b", "old"), rows.map { it.id }) // "old": known to the server only (before this version, or a cleared phone)
        assertEquals(listOf(null, null, 315_000L, 315_000L), rows.map { it.amountMinor })
        assertEquals("received before the owner's testing reset", rows[1].reason)
        assertNull(rows[2].reason)
        // Captured before the sender list reached the phone: named by the server's report, blank (never guessed) without one.
        val unnamed = listOf(e("b", Upload.ACCEPTED).copy(provider = ""), e("x", Upload.QUEUED).copy(provider = ""))
        assertEquals(mapOf("b" to "telebirr", "x" to ""), PaymentLog.rows(unnamed, listOf(s("b", "awaiting")), setOf("x"), emptySet()).associate { it.id to it.provider })
    }

    @Test fun `the summary counts every listed message exactly once`() {
        val phone = listOf(e("a", Upload.QUEUED), e("b", Upload.ACCEPTED), e("c", Upload.REJECTED), e("d", Upload.NOT_SENT), e("e", Upload.ACCEPTED), e("f", Upload.QUEUED))
        val rows = PaymentLog.rows(phone, listOf(s("b", "credited"), s("g", "matched")), setOf("a"), emptySet())
        assertEquals("2 confirmed by the server · 1 with the server, not confirmed yet · 1 waiting to upload · 1 refused · 2 not sent", PaymentLog.summary(rows))
        assertEquals(7, PaymentLog.Group.entries.sumOf { g -> rows.count { it.status.group == g } })
        assertEquals("none", PaymentLog.summary(emptyList()))
    }

    @Test fun `history before this version comes from the journal, once per message and without inventing a result`() {
        var t = 10_000L
        fun j(ev: String, stage: String, result: String = "ok", reason: String? = null, src: String = "live", info: String? = null) = DiagEvent(ts = t++, up = 0, sess = "s", stage = stage, result = result, reason = reason, ev = ev, src = src, info = info)
        fun captured(ev: String, sender: String, route: String = "captured", src: String = "live") = listOf(
            j(ev, DiagStage.SENDER, src = src, info = "sender=$sender,rawDiffers=false"), j(ev, DiagStage.ROUTE, reason = route, src = src, info = "action=RAW"), j(ev, DiagStage.WRITE, reason = "queued"))
        val events = captured("acc", "127") + j("acc", DiagStage.ACK, "fail", "missing_ack") + j("acc", DiagStage.ACK, reason = "accepted") +
            captured("ref", "127") + j("ref", DiagStage.ACK, "fail", "rejected:before_test_reset") +
            captured("dup", "CBE", src = "recovery") + j("dup", DiagStage.ACK, reason = "duplicate") +
            captured("unc", "CBE", route = "ambiguous") + j("unc", DiagStage.ACK, reason = "accepted") +
            captured("wait", "127") + captured("gone", "127") + j("gone", DiagStage.QUEUE_DROP, "fail", "expired") +
            listOf(j("disk", DiagStage.ROUTE, reason = "captured"), j("disk", DiagStage.ENCRYPT, "fail", "keystore_unavailable"), j("no", DiagStage.ROUTE, "skip", "ignNotPayment"))
        val log = PaymentLog.fromJournal(events) { mapOf("127" to "telebirr", "CBE" to "cbe")[it].orEmpty() }.associateBy { it.id }
        assertEquals(setOf("acc", "ref", "dup", "unc", "wait", "gone", "disk"), log.keys) // a message that is not a payment is not history
        assertEquals(listOf(Upload.ACCEPTED, Upload.REJECTED, Upload.DUPLICATE, Upload.ACCEPTED, Upload.QUEUED, Upload.NOT_SENT, Upload.NOT_SENT), listOf("acc", "ref", "dup", "unc", "wait", "gone", "disk").map { log[it]!!.upload })
        assertEquals("before_test_reset", log["ref"]!!.reason)
        assertEquals("cbe" to true, log["dup"]!!.provider to log["dup"]!!.recovered)
        assertTrue(log["unc"]!!.unclear)
    }

    @Test fun `the export counts say how many and why, never which message`() =
        assertEquals("queued 0 · accepted 1 · duplicate 0 · rejected 2 (before_test_reset 2) · not_sent 1 (expired 1)",
            PaymentLog.uploadCounts(listOf(e("a", Upload.ACCEPTED), e("b", Upload.REJECTED, reason = "before_test_reset"), e("c", Upload.REJECTED, reason = "before_test_reset"), e("d", Upload.NOT_SENT, reason = "expired"))))

    @Test fun `the totals add up on screen, also on a phone whose counters began with older versions`() {
        val n = { m: Map<String, Int> -> { k: String -> m[k] ?: 0 } }
        assertEquals("95 = 34 payment messages captured + 9 unclear + 52 not forwarded", SmsCounters.seen(n(mapOf("received" to 95, "captured" to 34, "ambiguous" to 9, "ignored" to 52))))
        assertEquals("52 = 20 from other senders + 10 not an incoming payment + 0 payments while capture was off + 22 ignored before version 0.5.0 (reason not recorded)",
            SmsCounters.notForwarded(n(mapOf("ignored" to 52, "ignSender" to 20, "ignNotPayment" to 10))))
        assertEquals("3 = 1 payment messages captured + 0 unclear + 1 not forwarded + 1 not classified (the app was stopped while checking)", SmsCounters.seen(n(mapOf("received" to 3, "captured" to 1, "ignored" to 1))))
    }
}
