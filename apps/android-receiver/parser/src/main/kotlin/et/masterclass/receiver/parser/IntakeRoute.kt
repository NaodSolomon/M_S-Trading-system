package et.masterclass.receiver.parser

/**
 * MC-TELEBIRR-RECEIVER-001: what the phone does with one incoming SMS, and the stage counter it lands in. Pure, so the
 * rules are unit-tested. Counters are numbers only; the "ign*" stages say WHY a message was not forwarded, so a missing
 * payment can be told apart as "never reached the app", "capture was off", "not from an authorized sender" or "not a payment".
 */
object IntakeRoute {
    enum class Action {
        /** Parsed fields (credit / reversal) or the content-free "unparsed" notice of a template sender. */
        EVENT,
        /** Complete text of a screened incoming payment from an authorized sender (consent given). */
        RAW,
        /** Content-free "unparsed" notice: an authorized sender's amount message whose direction is unclear (MerchantCapture
         *  AMBIGUOUS). Only the time and provider leave the phone; a person checks the merchant statement. */
        NOTICE,
        NONE,
    }

    data class Route(val stage: String, val action: Action)

    fun of(result: ParseResult, screen: MerchantCapture.Decision, consent: Boolean): Route = when {
        result is ParseResult.Credit || result is ParseResult.Reversal -> Route("parsed", Action.EVENT)
        consent && screen == MerchantCapture.Decision.CAPTURE -> Route("captured", Action.RAW)
        // Never silently dropped any more: the backend gets a content-free notice and a person checks the merchant statement.
        consent && screen == MerchantCapture.Decision.AMBIGUOUS -> Route("ambiguous", Action.NOTICE)
        result is ParseResult.Unparsed -> Route("unparsed", Action.EVENT)
        // An authorized sender's payment-looking SMS while capture is off (no consent): the one counter that explains a
        // "missing" payment that the phone did receive.
        screen == MerchantCapture.Decision.CAPTURE || screen == MerchantCapture.Decision.AMBIGUOUS -> Route("ignCaptureOff", Action.NONE)
        screen == MerchantCapture.Decision.REJECTED -> Route("ignNotPayment", Action.NONE)
        else -> Route("ignSender", Action.NONE)
    }

    /** The time sent as occurredAt: an SMS cannot have happened after it reached the phone. Some service centres stamp
     *  messages ahead of real time; the server refuses an event more than 5 minutes in its future, and that refusal is final. */
    fun occurredAt(serviceCentreMillis: Long, arrivedMillis: Long): Long = minOf(serviceCentreMillis, arrivedMillis)
}
