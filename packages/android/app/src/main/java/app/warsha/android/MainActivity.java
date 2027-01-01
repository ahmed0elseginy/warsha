package app.warsha.android;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Insets;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.PermissionRequest;
import android.webkit.SslErrorHandler;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.window.OnBackInvokedDispatcher;

import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebViewAssetLoader;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import org.unifiedpush.android.connector.UnifiedPush;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.security.GeneralSecurityException;
import java.security.cert.X509Certificate;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * One window: the web app from the computer, as a browser would show it, or the app's own
 * screens (connect, scan, type the address, cannot be reached) before there is one. Those
 * screens are pages in the app, served from an address that never reaches the network,
 * and only they can talk to the app's code.
 */
public final class MainActivity extends Activity {
    /** The app's own pages. ".invalid" never resolves, and the loader answers it locally. */
    static final String LOCAL_HOST = "app.warsha.invalid";
    static final String LOCAL = "https://" + LOCAL_HOST;
    private static final String PAGES = LOCAL + "/app/";
    private static final int CAMERA = 1;
    private static final int FILES = 2;
    private static final int NOTIFY = 3;
    /** The web app route a tapped notice opens. */
    static final String ROUTE = "route";

    /** #pair=CODE, then the relay's node key or the certificate fingerprint, as the web app makes them. */
    private static final Pattern PAIR = Pattern.compile("^pair=([A-Za-z0-9-]+)(?:&node=([A-Za-z0-9_-]{43})|&ca=([0-9A-Fa-f]{64}))?$");

    private final ExecutorService work = Executors.newSingleThreadExecutor();
    private final Handler main = new Handler(Looper.getMainLooper());
    private FrameLayout root;
    private WebView web;
    private WebViewAssetLoader pages;
    private Computer computer;
    /** True once the computer's page has failed to load, until the next attempt. */
    private boolean failed;
    private PermissionRequest waitingForCamera;
    private Runnable waitingForNotify;
    private ValueCallback<Uri[]> waitingForFiles;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        root = new FrameLayout(this);
        root.setBackgroundColor(getColor(R.color.paper));
        // The app draws edge to edge; the page stays clear of the bars and the keyboard.
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.ime() | WindowInsets.Type.displayCutout());
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return WindowInsets.CONSUMED;
        });
        // A debug build can be inspected from a computer; a release build cannot.
        WebView.setWebContentsDebuggingEnabled((getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0);
        web = new WebView(this);
        root.addView(web, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        setContentView(root);
        lightBars();

        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setSupportMultipleWindows(false);
        settings.setMediaPlaybackRequiresUserGesture(true);

        // The loader passes the path after "/app/"; the pages are in the assets' app folder.
        WebViewAssetLoader.AssetsPathHandler assets = new WebViewAssetLoader.AssetsPathHandler(this);
        pages = new WebViewAssetLoader.Builder().setDomain(LOCAL_HOST).addPathHandler("/app/", path -> assets.handle("app/" + path)).build();
        web.setWebViewClient(new Client());
        web.setWebChromeClient(new Chrome());
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            // Without it the app's own pages cannot reach the app; an up-to-date WebView has it.
            web.loadUrl(PAGES + "old.html");
            return;
        }

        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::back);
        }

        computer = Computer.load(this);
        listen();
        String route = routeOf(getIntent());
        if (state != null && route == null) web.restoreState(state);
        else if (computer == null) showPage("connect.html");
        else open(computer.origin + "/" + (route == null ? "" : "#" + route));
    }

    /** A tapped notice while the app is open: go where it was about. */
    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        String route = routeOf(intent);
        if (route != null && computer != null) open(computer.origin + "/#" + route);
    }

    private static String routeOf(Intent intent) {
        String route = intent == null ? null : intent.getStringExtra(ROUTE);
        return route != null && Notices.ROUTE.matcher(route).matches() ? route : null;
    }

    @Override
    protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        web.saveState(state);
    }

    @Override
    protected void onDestroy() {
        work.shutdownNow();
        web.destroy();
        super.onDestroy();
    }

    @SuppressWarnings("deprecation")
    @Override
    public void onBackPressed() {
        back();
    }

    private void back() {
        if (web.canGoBack()) web.goBack();
        else finish();
    }

    /** The phone went dark or light while the app is open: the page follows by itself, the bars around it do not. */
    @Override
    public void onConfigurationChanged(Configuration next) {
        super.onConfigurationChanged(next);
        root.setBackgroundColor(getColor(R.color.paper));
        lightBars();
    }

    private void lightBars() {
        boolean night = (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        WindowInsetsController bars = getWindow().getInsetsController();
        if (bars == null) return;
        int light = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
        bars.setSystemBarsAppearance(night ? 0 : light, light);
    }

    /**
     * The app's own pages may ask for anything below. The computer's web app may ask only
     * what COMPUTER_ASKS lists, and only on its own address: a preview runs on another
     * port, so it is another origin and gets no line to the app at all.
     */
    private void listen() {
        java.util.Set<String> origins = new java.util.HashSet<>();
        origins.add(LOCAL);
        if (computer != null) origins.add(computer.origin);
        WebViewCompat.removeWebMessageListener(web, "WarshaPhone");
        WebViewCompat.addWebMessageListener(web, "WarshaPhone", origins, this::onMessage);
    }

    private static final java.util.Set<String> COMPUTER_ASKS = java.util.Set.of("hello", "notices", "noticesOn", "noticesOff", "getDistributor");

    private void showPage(String page) {
        web.loadUrl(PAGES + page);
    }

    private void open(String url) {
        failed = false;
        web.loadUrl(url);
    }

    // ---- The app's own pages ask for things here ---------------------------------------

    private void onMessage(WebView view, WebMessageCompat message, Uri origin, boolean mainFrame, JavaScriptReplyProxy reply) {
        // Only the main frame of the app's pages or of the computer's web app is listened to.
        String from = origin.toString();
        boolean own = LOCAL.equals(from);
        boolean fromComputer = computer != null && computer.origin.equals(from);
        if (!mainFrame || !(own || fromComputer) || message.getData() == null) return;
        String id = "";
        try {
            JSONObject request = new JSONObject(message.getData());
            id = request.optString("id");
            JSONArray args = request.optJSONArray("args");
            if (args == null) args = new JSONArray();
            String method = request.getString("method");
            if (!own && !COMPUTER_ASKS.contains(method)) {
                answer(reply, id, error("not_allowed"));
                return;
            }
            handle(id, method, args, reply);
        } catch (JSONException e) {
            answer(reply, id, error("bad_request"));
        }
    }

    private void handle(String id, String method, JSONArray args, JavaScriptReplyProxy reply) throws JSONException {
        switch (method) {
            case "hello":
                answer(reply, id, new JSONObject().put("app", "android").put("version", appVersion()));
                break;
            case "notices":
                answer(reply, id, notices());
                break;
            case "noticesOn":
                // The computer's VAPID key, so the distributor can tell its notices from anyone else's.
                turnNoticesOn(args.optString(0, ""), result -> answer(reply, id, result));
                break;
            case "noticesOff":
                UnifiedPush.unregister(this, Notices.INSTANCE);
                Notices.forget(this);
                answer(reply, id, new JSONObject());
                break;
            case "getDistributor":
                getDistributor();
                answer(reply, id, new JSONObject());
                break;
            case "state": {
                JSONObject out = new JSONObject();
                if (computer != null) {
                    JSONObject c = new JSONObject();
                    c.put("name", computer.name);
                    c.put("address", computer.origin);
                    c.put("lastReached", computer.lastReached);
                    c.put("checked", computer.authority != null);
                    out.put("computer", c);
                }
                answer(reply, id, out);
                break;
            }
            case "link":
                // A scanned code: the computer's link with its one-time pairing code.
                work.execute(() -> answer(reply, id, followLink(args.optString(0))));
                break;
            case "inspect":
                // A typed address: read the computer's authority so the owner can compare fingerprints.
                work.execute(() -> answer(reply, id, inspect(args.optString(0))));
                break;
            case "pair":
                // A typed address and code, with the fingerprint the owner said matches.
                work.execute(() -> answer(reply, id, pairTyped(args.optString(0), args.optString(1), args.optString(2))));
                break;
            case "pairRelay":
                // The owner said the relay's address matches; the web app then checks the computer's key end to end.
                answer(reply, id, pairRelay(args.optString(0)));
                break;
            case "retry":
                if (computer != null) open(computer.origin + "/");
                answer(reply, id, new JSONObject());
                break;
            case "another":
                showPage("connect.html");
                answer(reply, id, new JSONObject());
                break;
            default:
                answer(reply, id, error("unknown"));
        }
    }

    private String appVersion() {
        try {
            return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
        } catch (PackageManager.NameNotFoundException e) {
            return "";
        }
    }

    private void answer(JavaScriptReplyProxy reply, String id, JSONObject result) {
        main.post(() -> {
            try {
                reply.postMessage(new JSONObject().put("id", id).put("result", result).toString());
            } catch (JSONException | IllegalStateException e) {
                // The page went away before the answer; nothing waits for it.
            }
        });
    }

    /** What the Notifications section shows: who delivers notices, and whether they are on. */
    private JSONObject notices() throws JSONException {
        String saved = UnifiedPush.getAckDistributor(this);
        java.util.List<String> all = UnifiedPush.getDistributors(this);
        String shown = saved != null ? saved : all.size() == 1 ? all.get(0) : null;
        JSONObject subscription = Notices.subscription(this);
        boolean allowed = Build.VERSION.SDK_INT < 33 || checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
        JSONObject out = new JSONObject()
            .put("distributors", all.size())
            .put("distributor", shown == null ? JSONObject.NULL : label(shown))
            .put("allowed", allowed)
            .put("on", subscription != null && saved != null && allowed);
        if (subscription != null) out.put("subscription", subscription);
        return out;
    }

    private String label(String pkg) {
        try {
            PackageManager pm = getPackageManager();
            return pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0)).toString();
        } catch (PackageManager.NameNotFoundException e) {
            return pkg;
        }
    }

    private void turnNoticesOn(String vapid, java.util.function.Consumer<JSONObject> done) {
        Runnable afterPermission = () -> {
            if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                done.accept(error("not_allowed_by_phone"));
                return;
            }
            // The distributor in use, or the only one, or the owner picks among several.
            UnifiedPush.tryUseCurrentOrDefaultDistributor(this, chosen -> {
                if (chosen) register(vapid, done);
                else UnifiedPush.tryPickDistributor(this, picked -> {
                    if (picked) register(vapid, done);
                    else done.accept(error("no_distributor"));
                    return kotlin.Unit.INSTANCE;
                });
                return kotlin.Unit.INSTANCE;
            });
        };
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            waitingForNotify = afterPermission;
            requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, NOTIFY);
        } else {
            afterPermission.run();
        }
    }

    private void register(String vapid, java.util.function.Consumer<JSONObject> done) {
        // Nothing back in time: the distributor may need to be opened once first.
        Runnable timeout = () -> {
            Notices.whenRegistered(null);
            done.accept(error("no_answer"));
        };
        main.postDelayed(timeout, 30_000);
        Notices.whenRegistered(result -> {
            main.removeCallbacks(timeout);
            done.accept(result);
        });
        try {
            UnifiedPush.register(this, Notices.INSTANCE, getString(R.string.notices_note), vapid.isEmpty() ? null : vapid);
        } catch (Exception e) {
            // A key the connector will not take (it throws one the compiler does not see): register without it.
            UnifiedPush.register(this, Notices.INSTANCE, getString(R.string.notices_note), null);
        }
    }

    /** ntfy from the phone's store, or its page when there is no store. */
    private void getDistributor() {
        Intent store = new Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=io.heckel.ntfy"));
        try {
            startActivity(store);
        } catch (ActivityNotFoundException e) {
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse("https://f-droid.org/packages/io.heckel.ntfy/")));
            } catch (ActivityNotFoundException ignored) {
                // No browser either; nothing more the app can do.
            }
        }
    }

    static JSONObject error(String code) {
        try {
            return new JSONObject().put("error", code);
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
    }

    /** A link such as https://192.168.1.13:4518/#pair=ABCD-1234&ca=…, or a relay's with &node=…. */
    private JSONObject followLink(String text) {
        Uri link = Uri.parse(text.trim());
        Matcher pair = link.getFragment() == null ? null : PAIR.matcher(link.getFragment());
        if (!usable(link) || pair == null || !pair.matches()) return error("not_warsha");
        String origin = originOf(link);
        String code = pair.group(1);
        if (pair.group(2) != null) {
            // Through a relay. Nothing is kept yet: the owner first compares the relay's address
            // with the one under Devices, so a code from anyone else cannot set where the app goes.
            try {
                return new JSONObject().put("relay", origin).put("link", link.toString());
            } catch (JSONException e) {
                return error("bad_request");
            }
        }
        if (pair.group(3) == null) {
            // An older code with no fingerprint: the owner compares it by eye instead.
            try {
                return inspect(origin).put("code", code);
            } catch (JSONException e) {
                return error("bad_request");
            }
        }
        try {
            X509Certificate authority = Pinning.authorityAt(hostOf(link), port(link));
            if (!Pinning.fingerprint(authority).equalsIgnoreCase(pair.group(3))) return error("mismatch");
            connect(new Computer(origin, authority.getEncoded(), nameOf(authority), 0), origin + "/#pair=" + code);
            return new JSONObject();
        } catch (java.io.IOException e) {
            return error("unreachable");
        } catch (GeneralSecurityException e) {
            return error("not_warsha");
        }
    }

    private JSONObject pairRelay(String text) {
        Uri link = Uri.parse(text.trim());
        Matcher pair = link.getFragment() == null ? null : PAIR.matcher(link.getFragment());
        if (!usable(link) || pair == null || !pair.matches() || pair.group(2) == null) return error("not_warsha");
        connect(new Computer(originOf(link), null, "", 0), originOf(link) + "/#pair=" + pair.group(1) + "&node=" + pair.group(2));
        return new JSONObject();
    }

    private JSONObject inspect(String address) {
        Uri link = Uri.parse(withScheme(address));
        if (!usable(link)) return error("not_warsha");
        try {
            X509Certificate authority = Pinning.authorityAt(hostOf(link), port(link));
            return new JSONObject()
                .put("address", originOf(link))
                .put("name", nameOf(authority))
                .put("fingerprint", Pinning.fingerprint(authority))
                .put("spaced", Pinning.spaced(Pinning.fingerprint(authority)));
        } catch (java.io.IOException e) {
            return error("unreachable");
        } catch (GeneralSecurityException | JSONException e) {
            return error("not_warsha");
        }
    }

    private JSONObject pairTyped(String address, String code, String fingerprint) {
        String trimmed = code.trim().toUpperCase(Locale.ROOT);
        if (!trimmed.matches("[A-Z0-9-]{4,20}")) return error("bad_code");
        Uri link = Uri.parse(withScheme(address));
        if (!usable(link)) return error("not_warsha");
        try {
            X509Certificate authority = Pinning.authorityAt(hostOf(link), port(link));
            // The certificate must still be the one the owner compared.
            if (!Pinning.fingerprint(authority).equalsIgnoreCase(fingerprint)) return error("mismatch");
            String origin = originOf(link);
            connect(new Computer(origin, authority.getEncoded(), nameOf(authority), 0), origin + "/#pair=" + trimmed);
            return new JSONObject();
        } catch (java.io.IOException e) {
            return error("unreachable");
        } catch (GeneralSecurityException e) {
            return error("not_warsha");
        }
    }

    private void connect(Computer next, String url) {
        main.post(() -> {
            computer = next;
            computer.save(this);
            listen();
            web.clearHistory();
            open(url);
        });
    }

    private static String withScheme(String address) {
        String trimmed = address.trim();
        return trimmed.contains("://") ? trimmed : "https://" + trimmed;
    }

    private static int port(Uri link) {
        return link.getPort() == -1 ? 443 : link.getPort();
    }

    /**
     * The host in plain ASCII, lower case, without a trailing dot; null for anything else.
     * Letters from other scripts are refused, so a look-alike name cannot pass for the
     * relay the owner compares, and the address shown is exactly the one opened.
     */
    private static String hostOf(Uri link) {
        String host = link.getHost();
        if (host == null) return null;
        host = host.toLowerCase(Locale.ROOT);
        if (host.endsWith(".")) host = host.substring(0, host.length() - 1);
        return host.matches("[a-z0-9]([a-z0-9-]*[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*") ? host : null;
    }

    /** True for an https address whose host is plain ASCII. */
    private static boolean usable(Uri link) {
        return "https".equals(link.getScheme()) && hostOf(link) != null && link.getUserInfo() == null;
    }

    private static String originOf(Uri link) {
        return "https://" + hostOf(link) + (link.getPort() == -1 ? "" : ":" + link.getPort());
    }

    /** "fedora" from "CN=Warsha on fedora, O=Warsha". */
    private static String nameOf(X509Certificate authority) {
        Matcher cn = Pattern.compile("CN=Warsha on ([^,]+)").matcher(authority.getSubjectX500Principal().getName());
        return cn.find() ? cn.group(1).trim() : "";
    }

    private boolean onComputer(Uri url) {
        return computer != null && url.getHost() != null && url.getHost().equalsIgnoreCase(computer.host());
    }

    // ---- Loading ----------------------------------------------------------------------

    private final class Client extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            return LOCAL_HOST.equals(request.getUrl().getHost()) ? pages.shouldInterceptRequest(request.getUrl()) : null;
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri url = request.getUrl();
            // A frame inside the page (a preview) loads where it is; only the page itself is steered.
            if (!request.isForMainFrame() || LOCAL_HOST.equals(url.getHost()) || onComputer(url)) return false;
            // Anything else (a pull request, a docs page) opens in the phone's browser.
            if ("https".equals(url.getScheme()) || "http".equals(url.getScheme()) || "mailto".equals(url.getScheme())) {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, url).addCategory(Intent.CATEGORY_BROWSABLE));
                } catch (ActivityNotFoundException e) {
                    // No app for it; staying put is the only option.
                }
            }
            return true;
        }

        @Override
        public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
            // Only the computer's own authority is accepted, and only on the computer's address.
            Uri url = Uri.parse(error.getUrl());
            try {
                X509Certificate authority = computer == null ? null : computer.authorityCertificate();
                X509Certificate presented = error.getCertificate().getX509Certificate();
                if (onComputer(url) && error.getPrimaryError() == SslError.SSL_UNTRUSTED && Pinning.signs(authority, presented, url.getHost())) {
                    handler.proceed();
                    return;
                }
            } catch (java.security.cert.CertificateException e) {
                // A stored authority that does not parse trusts nothing.
            }
            handler.cancel();
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request.isForMainFrame() && onComputer(request.getUrl())) {
                failed = true;
                showPage("away.html");
            }
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            Uri page = Uri.parse(url);
            if (!failed && onComputer(page)) {
                computer = computer.reached(System.currentTimeMillis());
                computer.save(MainActivity.this);
            }
        }
    }

    // ---- Camera and files ----------------------------------------------------------------

    private final class Chrome extends WebChromeClient {
        @Override
        public void onPermissionRequest(PermissionRequest request) {
            boolean camera = false;
            for (String resource : request.getResources()) camera |= PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource);
            // The camera is for the scan page alone. No computer or site gets it.
            if (!camera || !LOCAL.equals(request.getOrigin().toString().replaceAll("/$", ""))) {
                request.deny();
                return;
            }
            if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                request.grant(new String[] { PermissionRequest.RESOURCE_VIDEO_CAPTURE });
            } else {
                waitingForCamera = request;
                requestPermissions(new String[] { Manifest.permission.CAMERA }, CAMERA);
            }
        }

        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (waitingForFiles != null) waitingForFiles.onReceiveValue(null);
            waitingForFiles = callback;
            try {
                startActivityForResult(params.createIntent(), FILES);
                return true;
            } catch (ActivityNotFoundException e) {
                waitingForFiles = null;
                return false;
            }
        }
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (code == NOTIFY && waitingForNotify != null) {
            Runnable next = waitingForNotify;
            waitingForNotify = null;
            next.run();
            return;
        }
        if (code != CAMERA || waitingForCamera == null) return;
        if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) waitingForCamera.grant(new String[] { PermissionRequest.RESOURCE_VIDEO_CAPTURE });
        else waitingForCamera.deny();
        waitingForCamera = null;
    }

    @Override
    protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        if (code != FILES || waitingForFiles == null) return;
        waitingForFiles.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data));
        waitingForFiles = null;
    }
}
