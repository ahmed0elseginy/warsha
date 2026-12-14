package app.warsha.android;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Handler;
import android.os.Looper;

import org.json.JSONException;
import org.json.JSONObject;
import org.unifiedpush.android.connector.FailedReason;
import org.unifiedpush.android.connector.PushService;
import org.unifiedpush.android.connector.data.PushEndpoint;
import org.unifiedpush.android.connector.data.PushMessage;

import java.nio.charset.StandardCharsets;
import java.util.function.Consumer;
import java.util.regex.Pattern;

/**
 * Notices while the app is closed, through UnifiedPush: the computer sends each one,
 * encrypted for this phone, to the distributor's server (ntfy or another), whose app on the
 * phone hands it here. Only this phone can read it. Nothing goes through Google.
 */
public final class Notices extends PushService {
    static final String INSTANCE = "default";
    private static final String PREFS = "warsha_notices";
    private static final String CHANNEL = "notices";
    /** Only routes inside the web app, as the service worker allows, so a notice cannot open another site. */
    static final Pattern ROUTE = Pattern.compile("^/[\\w/-]*$");

    /** Someone waiting for the next address from the distributor, on the main thread. */
    private static Consumer<JSONObject> waiting;

    static void whenRegistered(Consumer<JSONObject> callback) {
        waiting = callback;
    }

    private static void tell(JSONObject result) {
        new Handler(Looper.getMainLooper()).post(() -> {
            Consumer<JSONObject> callback = waiting;
            waiting = null;
            if (callback != null) callback.accept(result);
        });
    }

    /** The address and keys the computer sends to, or null when notices are off. */
    static JSONObject subscription(Context context) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS, MODE_PRIVATE);
        String endpoint = prefs.getString("endpoint", null);
        if (endpoint == null) return null;
        try {
            return new JSONObject().put("endpoint", endpoint).put("p256dh", prefs.getString("p256dh", "")).put("auth", prefs.getString("auth", ""));
        } catch (JSONException e) {
            return null;
        }
    }

    static void forget(Context context) {
        context.getSharedPreferences(PREFS, MODE_PRIVATE).edit().clear().apply();
    }

    @Override
    public void onNewEndpoint(PushEndpoint endpoint, String instance) {
        if (endpoint.getPubKeySet() == null) {
            // Without keys the notices could not be sealed for this phone, so none are accepted.
            tell(MainActivity.error("no_keys"));
            return;
        }
        getSharedPreferences(PREFS, MODE_PRIVATE).edit()
            .putString("endpoint", endpoint.getUrl())
            .putString("p256dh", endpoint.getPubKeySet().getPubKey())
            .putString("auth", endpoint.getPubKeySet().getAuth())
            .apply();
        tell(subscription(this));
    }

    @Override
    public void onRegistrationFailed(FailedReason reason, String instance) {
        tell(MainActivity.error("registration_" + reason.name().toLowerCase(java.util.Locale.ROOT)));
    }

    @Override
    public void onUnregistered(String instance) {
        forget(this);
    }

    @Override
    public void onMessage(PushMessage message, String instance) {
        // A notice that was not sealed for this phone is not from the computer.
        if (!message.getDecrypted()) return;
        JSONObject data;
        try {
            data = new JSONObject(new String(message.getContent(), StandardCharsets.UTF_8));
        } catch (JSONException e) {
            return;
        }
        String route = data.optString("route", "/");
        if (!ROUTE.matcher(route).matches()) route = "/";
        String title = data.optString("title", "");
        show(this, title.isEmpty() ? getString(R.string.app_name) : title, data.optString("body", ""), data.optString("tag", ""), route);
    }

    private static void show(Context context, String title, String body, String tag, String route) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager.getNotificationChannel(CHANNEL) == null) {
            NotificationChannel channel = new NotificationChannel(CHANNEL, context.getString(R.string.notices), NotificationManager.IMPORTANCE_HIGH);
            channel.setDescription(context.getString(R.string.notices_note));
            manager.createNotificationChannel(channel);
        }
        Intent open = new Intent(context, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP).putExtra(MainActivity.ROUTE, route);
        PendingIntent tap = PendingIntent.getActivity(context, (tag + route).hashCode(), open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification notice = new Notification.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_notice)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(new Notification.BigTextStyle().bigText(body))
            .setContentIntent(tap)
            .setAutoCancel(true)
            .setCategory(Notification.CATEGORY_MESSAGE)
            .build();
        // A notice with the same tag replaces the older one, as on the web.
        manager.notify(tag.isEmpty() ? null : tag, 1, notice);
    }
}
