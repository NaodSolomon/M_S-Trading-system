package et.masterclass.receiver.parser

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class RetryPolicyTest {
    @Test
    fun cappedAndBounded() {
        assertEquals(listOf(10L, 20L, 40L, 60L, 60L), (1..5).map { RetryPolicy.delaySeconds(it) })
        assertEquals(60L, RetryPolicy.delaySeconds(RetryPolicy.MAX_FAST_RETRIES))
        assertNull(RetryPolicy.delaySeconds(RetryPolicy.MAX_FAST_RETRIES + 1))
        assertNull(RetryPolicy.delaySeconds(0))
    }
}
