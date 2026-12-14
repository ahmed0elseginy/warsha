package app.warsha.android;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.cert.CertificateParsingException;
import java.security.cert.X509Certificate;
import java.util.Collection;
import java.util.List;
import java.util.Locale;

import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

/**
 * A computer on the Wi-Fi serves a certificate made by its own authority, which no phone
 * trusts. Instead of asking the owner to install that authority for the whole phone, the
 * app compares it with the fingerprint in the pairing code (or one the owner checked by
 * eye), keeps it, and accepts only certificates it signed, for this app alone.
 */
final class Pinning {
    private Pinning() {}

    /** The authority a computer presents, read without trusting it yet. */
    static X509Certificate authorityAt(String host, int port) throws IOException, GeneralSecurityException {
        X509Certificate[][] seen = new X509Certificate[1][];
        // Accepts anything only to read what is offered; nothing is sent over this connection.
        TrustManager reader = new X509TrustManager() {
            @Override public void checkClientTrusted(X509Certificate[] chain, String auth) { throw new UnsupportedOperationException(); }
            @Override public void checkServerTrusted(X509Certificate[] chain, String auth) { seen[0] = chain; }
            @Override public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
        };
        SSLContext context = SSLContext.getInstance("TLS");
        context.init(null, new TrustManager[] { reader }, null);
        try (java.net.Socket plain = new java.net.Socket()) {
            plain.connect(new InetSocketAddress(host, port), 5000);
            plain.setSoTimeout(5000);
            try (SSLSocket socket = (SSLSocket) context.getSocketFactory().createSocket(plain, host, port, false)) {
                socket.startHandshake();
            }
        }
        X509Certificate[] chain = seen[0];
        if (chain == null || chain.length < 2) throw new GeneralSecurityException("not a Warsha computer");
        X509Certificate authority = chain[chain.length - 1];
        // The authority signs itself and the server certificate, and is allowed to sign.
        authority.verify(authority.getPublicKey());
        if (authority.getBasicConstraints() < 0) throw new GeneralSecurityException("not an authority");
        if (!signs(authority, chain[0], host)) throw new GeneralSecurityException("server certificate not from the authority");
        return authority;
    }

    /** Upper-case hex without separators, as the pairing code carries it. */
    static String fingerprint(X509Certificate certificate) throws GeneralSecurityException {
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(certificate.getEncoded());
        StringBuilder out = new StringBuilder(64);
        for (byte b : digest) out.append(String.format(Locale.ROOT, "%02X", b));
        return out.toString();
    }

    /** The same, in pairs, as Devices shows it on the computer. */
    static String spaced(String fingerprint) {
        StringBuilder out = new StringBuilder();
        for (int i = 0; i < fingerprint.length(); i += 2) {
            if (i > 0) out.append(':');
            out.append(fingerprint, i, Math.min(i + 2, fingerprint.length()));
        }
        return out.toString();
    }

    /** True when the authority signed this certificate, it is in date, and it names the host. */
    static boolean signs(X509Certificate authority, X509Certificate certificate, String host) {
        if (authority == null || certificate == null || host == null) return false;
        try {
            certificate.verify(authority.getPublicKey());
            certificate.checkValidity();
            return names(certificate, host);
        } catch (GeneralSecurityException e) {
            return false;
        }
    }

    private static boolean names(X509Certificate certificate, String host) throws CertificateParsingException {
        Collection<List<?>> names = certificate.getSubjectAlternativeNames();
        if (names == null) return false;
        for (List<?> name : names) {
            Object type = name.get(0);
            Object value = name.get(1);
            // 2 is a DNS name, 7 an IP address.
            if ((Integer.valueOf(2).equals(type) || Integer.valueOf(7).equals(type)) && host.equalsIgnoreCase(String.valueOf(value))) return true;
        }
        return false;
    }
}
