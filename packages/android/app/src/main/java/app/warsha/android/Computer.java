package app.warsha.android;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import android.util.Base64;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.security.cert.CertificateException;
import java.security.cert.CertificateFactory;
import java.security.cert.X509Certificate;

/**
 * The computer this phone opens: where its web app is, and, for one on the same Wi-Fi, the
 * certificate authority the app checked against the pairing code. Kept in this app's own
 * storage, which is left out of backups.
 */
final class Computer {
    private static final String PREFS = "warsha";
    private static final String KEY = "computer";

    /** https://host:port for a computer on the Wi-Fi, or the relay's address. */
    final String origin;
    /** The DER of the computer's own authority; null when the address has an ordinary certificate. */
    final byte[] authority;
    /** What the computer is called, from its certificate; may be empty. */
    final String name;
    /** When the app last opened it, in milliseconds; 0 for never. */
    final long lastReached;

    Computer(String origin, byte[] authority, String name, long lastReached) {
        this.origin = origin;
        this.authority = authority;
        this.name = name;
        this.lastReached = lastReached;
    }

    String host() {
        return Uri.parse(origin).getHost();
    }

    Computer reached(long when) {
        return new Computer(origin, authority, name, when);
    }

    X509Certificate authorityCertificate() throws CertificateException {
        if (authority == null) return null;
        return (X509Certificate) CertificateFactory.getInstance("X.509").generateCertificate(new ByteArrayInputStream(authority));
    }

    static Computer load(Context context) {
        String raw = prefs(context).getString(KEY, null);
        if (raw == null) return null;
        try {
            JSONObject json = new JSONObject(raw);
            String ca = json.optString("authority", "");
            return new Computer(json.getString("origin"), ca.isEmpty() ? null : Base64.decode(ca, Base64.NO_WRAP), json.optString("name", ""), json.optLong("lastReached", 0));
        } catch (JSONException | IllegalArgumentException e) {
            // Unreadable is the same as never connected: the Connect screen follows.
            return null;
        }
    }

    void save(Context context) {
        try {
            JSONObject json = new JSONObject();
            json.put("origin", origin);
            json.put("authority", authority == null ? "" : Base64.encodeToString(authority, Base64.NO_WRAP));
            json.put("name", name);
            json.put("lastReached", lastReached);
            prefs(context).edit().putString(KEY, json.toString()).apply();
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
    }

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }
}
