package et.masterclass.receiver.parser

// Lives in this pure-JVM module so it is unit-tested without the Android SDK.
/**
 * Sync retry schedule after a failed upload: 10 s, 20 s, 40 s, then every 60 s, for about an hour.
 * Afterwards null: no more fast retries; the 15-minute periodic sync keeps trying.
 * WorkManager's own backoff cannot be capped (30 s exponential reached 4-8 min gaps after a few minutes of outage).
 */
object RetryPolicy {
    const val MAX_FAST_RETRIES = 60
    private const val FIRST_S = 10L
    private const val CAP_S = 60L

    fun delaySeconds(failures: Int): Long? = when {
        failures < 1 || failures > MAX_FAST_RETRIES -> null
        else -> minOf(FIRST_S shl minOf(failures - 1, 3), CAP_S)
    }
}

/** Server clock minus phone clock from an HTTP Date header (1 s resolution); skews up to a minute are left alone. */
object ClockSkew {
    const val TOLERANCE_MS = 60_000L
    fun offset(serverMillis: Long, phoneMillis: Long): Long = (serverMillis - phoneMillis).let { if (kotlin.math.abs(it) > TOLERANCE_MS) it else 0L }
}
