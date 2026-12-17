package et.masterclass.receiver.parser

import java.io.File
import java.nio.file.Files
import kotlin.concurrent.thread
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** MC-ANDROID-LIVE-SMS-DIAGNOSTICS-036: journal, privacy, inbox reconciliation and the guided-test summary (fictional data). */
class DiagnosticsTest {
    private val telebirr = "Dear TEST MERCHANT\nYou have received ETB 3,150.00 from Test Customer(2519****1234)  on 17/12/2026 13:44:33. Your transaction number is DLH4OT6UXC."
    private fun dir(): File = Files.createTempDirectory("diag").toFile()
    private var t = System.currentTimeMillis() - 3_600_000
    private fun e(stage: String, result: String, reason: String? = null, trace: String? = "t1", ev: String? = "sms-1", dt: Long = 10) =
        DiagEvent(ts = (t + dt).also { t = it }, up = t, sess = "s1", stage = stage, result = result, reason = reason, trace = trace, ev = ev, src = "live")

    @Test fun `survives a restart, keeps every concurrent event, and parses back exactly`() {
        val d = dir()
        val ev = DiagEvent(ts = t, up = 5, sess = "s1", stage = DiagStage.WRITE, result = "ok", reason = "a\"b\\c", trace = "t", ev = "sms-x", dur = 3, attempt = 2, info = "n=1")
        DiagJournal(d).append(ev)
        assertEquals(listOf(ev), DiagJournal(d).read()) // a new instance (process restart) reads the same history
        val threads = (1..8).map { n -> thread { repeat(200) { DiagJournal(d).append(ev.copy(trace = "t$n-$it")) } } }
        threads.forEach { it.join() }
        val all = DiagJournal(d).read()
        assertEquals(1 + 1600, all.size) // simultaneous SMS never overwrite each other's lines
        assertEquals(1600, all.map { it.trace }.toSet().size - 1)
    }

    @Test fun `rolls over by age and size, counts what it dropped, and a failing disk never throws`() {
        val d = dir()
        val day = 86_400_000L
        val now = t + 20 * day
        val j = DiagJournal(d, maxBytes = 2_000, keepDays = 8) { now }
        for (k in 0..19) j.append(DiagEvent(ts = t + k * day, up = 0, sess = "s", stage = "x", result = "ok", info = "x".repeat(150)))
        j.prune()
        val s = j.stats()
        assertTrue(s.bytes <= 2_000 || s.files == 1)
        assertTrue(j.read().all { it.ts >= now - 8 * day })
        assertTrue(s.overflowFiles > 0)
        val broken = File(dir(), "file").apply { writeText("not a directory") }
        assertFalse(DiagJournal(File(broken, "diag")).append(DiagEvent(t, 0, "s", "x", "ok"))) // false, counted, no exception
    }

    @Test fun `no SMS text, account digits or exception message reaches the journal`() {
        val ex = IllegalStateException(telebirr)
        val line = DiagEvent(t, 0, "s", DiagStage.ENCRYPT, "fail", reason = Sanitize.code("bad\nreason ${"x".repeat(300)}"), exc = Sanitize.exception(ex)).toJson()
        assertFalse(line.contains("DLH4OT6UXC")); assertFalse(line.contains("2519")); assertFalse(line.contains("received ETB"))
        assertTrue(line.contains("IllegalStateException"))
        assertEquals("numeric:12", Sanitize.senderShape("251911223344"))
        assertEquals("alpha:3", Sanitize.senderShape("CBE"))
        assertEquals("plus:13", Sanitize.senderShape("+251911223344"))
    }

    @Test fun `inbox reconciliation tells every outcome apart, and history before the journal is unknown, not missed`() {
        val start = t
        val ev = listOf(
            e(DiagStage.BROADCAST, "ok", ev = "c"), e(DiagStage.ROUTE, "skip", "ignSender", ev = "c"),
            e(DiagStage.ROUTE, "ok", "captured", trace = "t2", ev = "d"), e(DiagStage.ENCRYPT, "fail", "keystore", trace = "t2", ev = "d"),
            e(DiagStage.WRITE, "ok", trace = "t3", ev = "e"),
            e(DiagStage.WRITE, "ok", trace = "t4", ev = "f"), e(DiagStage.UPLOAD, "ok", trace = "w", ev = "f"),
            e(DiagStage.WRITE, "ok", trace = "t5", ev = "g"), e(DiagStage.UPLOAD, "ok", trace = "w", ev = "g"), e(DiagStage.ACK, "ok", "accepted", trace = "w", ev = "g"),
            e(DiagStage.BROADCAST, "ok", trace = "t6", ev = "a"),
        )
        val rows = listOf("b", "c", "d", "e", "f", "g", "a").map { Reconcile.Row(it, start + 5_000) } + Reconcile.Row("old", start - 1)
        val out = Reconcile.classify(rows, ev, queued = setOf("e"), acked = emptySet(), observedFrom = start).associate { it.row.eventId to it.outcome.code }
        assertEquals(mapOf("b" to "B", "c" to "C", "d" to "D", "e" to "E", "f" to "F", "g" to "G", "a" to "A", "old" to "H"), out)
        // Acknowledged per the app's own record even without a trace (for example, before the diagnostic build).
        assertEquals("G", Reconcile.classify(listOf(Reconcile.Row("old", start - 1)), emptyList(), emptySet(), setOf("old"), start).single().outcome.code)
    }

    @Test fun `guided test summary - delivered, refused sender, consent off, encryption failure, worker never started, no ack, backend refusal`() {
        val since = t
        val delivered = listOf(e(DiagStage.BROADCAST, "ok"), e(DiagStage.SENDER, "ok"), e(DiagStage.ROUTE, "ok", "captured"), e(DiagStage.WRITE, "ok"),
            e(DiagStage.WORK_START, "info", trace = "w1", ev = null), e(DiagStage.UPLOAD, "ok", trace = "w1"), e(DiagStage.ACK, "ok", "accepted", trace = "w1"))
        DiagSummary.of(delivered, since, t).outcomes.single().let { assertNull(it.firstFailure); assertEquals("accepted", it.reason) }

        val cases = mapOf(
            listOf(e(DiagStage.BROADCAST, "ok", trace = "u", ev = null), e(DiagStage.SENDER, "skip", "sender_not_authorized", trace = "u", ev = null)) to (DiagStage.SENDER to "sender_not_authorized"),
            listOf(e(DiagStage.BROADCAST, "ok", trace = "v", ev = null), e(DiagStage.SENDER, "skip", "sender_list_empty", trace = "v", ev = null)) to (DiagStage.SENDER to "sender_list_empty"),
            listOf(e(DiagStage.BROADCAST, "ok", trace = "c"), e(DiagStage.CONSENT, "skip", "consent_off", trace = "c")) to (DiagStage.CONSENT to "consent_off"),
            listOf(e(DiagStage.BROADCAST, "ok", trace = "k"), e(DiagStage.ENCRYPT, "fail", "keystore_unavailable", trace = "k")) to (DiagStage.ENCRYPT to "keystore_unavailable"),
            listOf(e(DiagStage.BROADCAST, "ok", trace = "q"), e(DiagStage.WRITE, "ok", trace = "q")) to (DiagStage.WORK_START to "worker_not_started"),
            listOf(e(DiagStage.BROADCAST, "ok", trace = "n"), e(DiagStage.WRITE, "ok", trace = "n"), e(DiagStage.WORK_START, "info", trace = "w2", ev = null), e(DiagStage.UPLOAD, "ok", trace = "w2", ev = "sms-1")) to (DiagStage.ACK to "no_ack"),
            listOf(e(DiagStage.BROADCAST, "ok", trace = "r"), e(DiagStage.WRITE, "ok", trace = "r"), e(DiagStage.WORK_START, "info", trace = "w3", ev = null), e(DiagStage.UPLOAD, "ok", trace = "w3"), e(DiagStage.ACK, "fail", "rejected:before_test_reset", trace = "w3")) to (DiagStage.ACK to "rejected:before_test_reset"),
            listOf(e(DiagStage.BROADCAST, "ok", trace = "x"), e(DiagStage.WRITE, "ok", trace = "x"), e(DiagStage.WORK_START, "info", trace = "w4", ev = null), e(DiagStage.WORK_END, "fail", "network:no_internet", trace = "w4", ev = null)) to (DiagStage.UPLOAD to "network:no_internet"),
        )
        for ((events, want) in cases) {
            val o = DiagSummary.of(events, since, t + 600_000).outcomes.single()
            assertEquals(want, o.firstFailure to o.reason, events.first().trace)
            assertTrue(o.suggestion.isNotBlank())
        }
        assertEquals(0, DiagSummary.of(emptyList(), since, t).broadcasts) // nothing reached the app: says so, does not guess why

        // The 0.5.0-0.5.2 failure seen on the emulator: assembled, then the app crashed before routing; reported as a crash, not "incomplete".
        val crashed = listOf(e(DiagStage.BROADCAST, "ok", trace = "z", ev = null), e(DiagStage.ASSEMBLE, "ok", trace = "z", ev = null),
            e("crash", "fail", "uncaught", trace = null, ev = null).copy(src = "app", exc = "ExceptionInInitializerError@Receiver.kt:92 <- PatternSyntaxException"))
        DiagSummary.of(crashed, since, t).outcomes.single().let { assertEquals("crash", it.firstFailure); assertTrue(it.reason!!.contains("PatternSyntaxException")) }
        val finished = crashed.take(2) + e(DiagStage.DONE, "ok", trace = "z", ev = null) + crashed.last().copy(ts = t + 50)
        assertTrue(DiagSummary.of(finished, since, t + 60).outcomes.single().firstFailure != "crash") // a later crash is not blamed on a finished message
    }

    @Test fun `screening features explain the exact production wordings without carrying text`() {
        val cbe = "Dear TEST MERCHANT You have received ETB 3,150.00 from account 1****1234 (Test Customer) to your account 1****2065. Your current balance is ETB 3,206.94. Thanks for Banking with CBE. https://mbreciept.cbe.com.et/v2-FICTIONALTESTTOKEN for feedback: https://forms.gle/FICTIONALTEST"
        assertEquals("amount=1,incoming=1,outgoing=0,securityWord=0,reference=1,cbeReceiptLink=0,feedbackLink=0", MerchantCapture.features(telebirr))
        assertEquals("amount=1,incoming=1,outgoing=0,securityWord=0,reference=0,cbeReceiptLink=1,feedbackLink=1", MerchantCapture.features(cbe))
        assertEquals(MerchantCapture.Decision.CAPTURE, MerchantCapture.screen("CBE", cbe, setOf("CBE"))) // unchanged screening
    }

    @Test fun `journal cost per event stays far below a broadcast receiver's budget`() {
        val j = DiagJournal(dir())
        val ev = DiagEvent(t, 0, "s", DiagStage.WRITE, "ok", reason = "captured", trace = "t", ev = "sms-0123456789abcdef0123456789abcdef", dur = 2)
        repeat(50) { j.append(ev) } // warm-up
        val n = 1000
        val ns = System.nanoTime().also { repeat(n) { j.append(ev) } }.let { System.nanoTime() - it }
        val perEventMs = ns / 1e6 / n
        println("MC-036 journal append: %.3f ms per event (JVM, local disk)".format(perEventMs))
        assertTrue(perEventMs < 5.0, "per event $perEventMs ms")
    }
}
