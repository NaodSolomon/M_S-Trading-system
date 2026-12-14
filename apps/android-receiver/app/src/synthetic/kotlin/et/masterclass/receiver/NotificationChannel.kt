package et.masterclass.receiver

import android.app.Notification
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification

/**
 * QA BUILD ONLY (WO-161): reads payment messages that a phone shows as messaging-app notifications (for example
 * RCS chat instead of SMS), so the owner's test phone can be checked on a second channel. The production flavor
 * has no listener: no genuine notification format is validated yet. Only the listed messaging apps are looked at;
 * the title is used as the sender and the text goes through the same strict templates as SMS. Anything that is
 * not a recognised credit or reversal is dropped here and never stored, counted or sent.
 */
class NotificationChannel : NotificationListenerService() {
    override fun onNotificationPosted(sbn: StatusBarNotification) {
        if (sbn.packageName !in MESSAGING_APPS) return
        val n = sbn.notification
        if (n.flags and Notification.FLAG_GROUP_SUMMARY != 0) return
        val sender = n.extras.getCharSequence(Notification.EXTRA_TITLE)?.toString() ?: return
        val body = (n.extras.getCharSequence(Notification.EXTRA_BIG_TEXT) ?: n.extras.getCharSequence(Notification.EXTRA_TEXT))?.toString() ?: return
        // The same message seen twice (SMS and notification, or an updated notification) is merged by the server.
        Intake.handle(applicationContext, sender, sbn.postTime, body, "notification")
    }

    private companion object {
        val MESSAGING_APPS = setOf("com.google.android.apps.messaging", "com.samsung.android.messaging", "com.android.mms")
    }
}
