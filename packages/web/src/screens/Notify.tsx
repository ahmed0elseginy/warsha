import type { Notifications } from "@warsha/contracts";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useRun, useScope, useSession, useWarsha } from "../hooks.js";
import { askPhone, inPhoneApp } from "../phone.js";
import { setupUrl, useUntrusted } from "../trust.js";
import { Toggle } from "../ui.js";

const KINDS: (keyof Notifications)[] = [
  "question",
  "approval",
  "review",
  "failed",
  "budget",
  "shipped",
];

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const raw = atob(
    base64url
      .replace(/-/g, "+")
      .replace(/_/g, "/")
      .padEnd(Math.ceil(base64url.length / 4) * 4, "="),
  );
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

type DeviceState =
  | "checking"
  | "untrusted"
  | "unsupported"
  | "install"
  | "view"
  | "blocked"
  | "dismissed"
  | "off"
  | "on"
  | "busy";

/** Whether this device can and does receive push notifications, and the switch for it. */
function useDevicePush() {
  const { client, identity } = useSession();
  const run = useRun();
  const scope =
    useWarsha(
      (s) => s.node?.clients.find((c) => c.id === identity.clientId)?.scope,
    ) ?? "view";
  const [state, setState] = useState<DeviceState>("checking");
  const [error, setError] = useState<string | null>(null);
  const untrusted = useUntrusted();

  const refresh = useCallback(async () => {
    // Without trust the worker never starts, and waiting for it would never end.
    if (untrusted) return setState("untrusted");
    if (!("serviceWorker" in navigator) || !isSecureContext)
      return setState("unsupported");
    // An iPhone offers push only to the app added to the Home Screen.
    if (!("PushManager" in window))
      return setState(
        /iPhone|iPad/.test(navigator.userAgent) ? "install" : "unsupported",
      );
    if (scope === "view") return setState("view");
    if (Notification.permission === "denied") return setState("blocked");
    const registration = await navigator.serviceWorker.ready;
    const subscription = await registration.pushManager.getSubscription();
    const config = await client.query("push.config", {});
    setState(subscription && config.subscribed ? "on" : "off");
  }, [client, scope, untrusted]);

  useEffect(() => {
    void refresh().catch(() => setState("unsupported"));
  }, [refresh]);

  const turnOn = async () => {
    setState("busy");
    setError(null);
    try {
      const permission = await Notification.requestPermission();
      // Closing the browser's question is not a no: the switch stays, and says so.
      if (permission === "default") return setState("dismissed");
      if (permission !== "granted") return setState("blocked");
      const { publicKey } = await client.query("push.config", {});
      const registration = await navigator.serviceWorker.ready;
      const old = await registration.pushManager.getSubscription();
      await old?.unsubscribe();
      const subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: keyBytes(publicKey),
      });
      const json = subscription.toJSON();
      const done = await run({
        type: "push.subscribe",
        payload: {
          endpoint: subscription.endpoint,
          p256dh: json.keys?.p256dh ?? "",
          auth: json.keys?.auth ?? "",
        },
      });
      if (!done) await subscription.unsubscribe();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
    await refresh().catch(() => setState("unsupported"));
  };

  const turnOff = async () => {
    setState("busy");
    try {
      const registration = await navigator.serviceWorker.ready;
      await (await registration.pushManager.getSubscription())?.unsubscribe();
      await run({ type: "push.unsubscribe", payload: {} });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
    await refresh().catch(() => setState("unsupported"));
  };

  return { state, error, turnOn, turnOff };
}

interface PhoneNotices {
  distributors: number;
  distributor: string | null;
  allowed: boolean;
  on: boolean;
  subscription?: { endpoint: string; p256dh: string; auth: string };
}

type PhoneState = "checking" | "view" | "none" | "off" | "on" | "busy";

/** In the Android app: notices through UnifiedPush, which the app looks after. */
function usePhonePush() {
  const { client, identity } = useSession();
  const run = useRun();
  const scope =
    useWarsha(
      (s) => s.node?.clients.find((c) => c.id === identity.clientId)?.scope,
    ) ?? "view";
  const [state, setState] = useState<PhoneState>("checking");
  const [info, setInfo] = useState<PhoneNotices | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const now = await askPhone<PhoneNotices>("notices");
    setInfo(now);
    if (scope === "view") return setState("view");
    if (now.distributors === 0) return setState("none");
    const config = await client.query("push.config", {});
    // The phone has an address but the computer lost it (it may have changed): send it again.
    if (now.on && now.subscription && !config.subscribed)
      await run({ type: "push.subscribe", payload: now.subscription });
    setState(now.on ? "on" : "off");
  }, [client, run, scope]);

  useEffect(() => {
    void refresh().catch(() => setState("off"));
  }, [refresh]);

  const turnOn = async () => {
    setState("busy");
    setError(null);
    try {
      const { publicKey } = await client.query("push.config", {});
      const result = await askPhone<{
        endpoint?: string;
        p256dh?: string;
        auth?: string;
        error?: string;
      }>("noticesOn", publicKey);
      if (result.error || !result.endpoint) {
        setError(
          result.error === "not_allowed_by_phone"
            ? "app_blocked"
            : "app_failed",
        );
      } else {
        const done = await run({
          type: "push.subscribe",
          payload: {
            endpoint: result.endpoint,
            p256dh: result.p256dh ?? "",
            auth: result.auth ?? "",
          },
        });
        if (!done) await askPhone("noticesOff");
      }
    } catch {
      setError("app_failed");
    }
    await refresh().catch(() => setState("off"));
  };

  const turnOff = async () => {
    setState("busy");
    try {
      await askPhone("noticesOff");
      await run({ type: "push.unsubscribe", payload: {} });
    } catch {
      setError("app_failed");
    }
    await refresh().catch(() => setState("off"));
  };

  return {
    state,
    info,
    error,
    turnOn,
    turnOff,
    getApp: () => void askPhone("getDistributor"),
  };
}

function PhoneNotifications() {
  const { t } = useTranslation();
  const phone = usePhonePush();
  const by = phone.info?.distributor;
  return (
    <div className="g" style={{ gap: 12 }}>
      <div>
        <div className="ptitle">{t("notify.app_title")}</div>
        <div className="note">{t("notify.app_note")}</div>
      </div>
      <div className="pn">
        {phone.state === "none" ? (
          <div className="li static" style={{ flexWrap: "wrap" }}>
            <span className="grow">
              {t("notify.app_none")}
              <span className="sub wrap">{t("notify.app_none_note")}</span>
            </span>
            <button className="btn" onClick={phone.getApp}>
              {t("notify.app_get")}
            </button>
          </div>
        ) : (
          <div className="li static" style={{ flexWrap: "wrap" }}>
            <span className="grow">
              {t("notify.app_by")}
              <span className="sub wrap">
                {phone.state === "view"
                  ? t("notify.state_view")
                  : by
                    ? t("notify.app_installed", { name: by })
                    : t("notify.app_pick", {
                        count: phone.info?.distributors ?? 0,
                      })}
              </span>
            </span>
            {phone.state === "on" ? (
              <>
                <span className="chip">
                  <span className="scr done" />
                  {t("notify.app_ready")}
                </span>
                <button className="btn" onClick={() => void phone.turnOff()}>
                  {t("notify.turn_off")}
                </button>
              </>
            ) : phone.state === "off" ? (
              <button
                className="btn primary"
                onClick={() => void phone.turnOn()}
              >
                {t("notify.turn_on")}
              </button>
            ) : null}
          </div>
        )}
        {phone.error ? (
          <div className="banner bad">{t(`notify.${phone.error}`)}</div>
        ) : null}
      </div>
    </div>
  );
}

/** In a browser: web push through the browser maker's service. */
function BrowserNotifications() {
  const { t } = useTranslation();
  const device = useDevicePush();
  return (
    <div className="pn">
      <header>{t("notify.this_device")}</header>
      <div className="li static" style={{ flexWrap: "wrap" }}>
        <span className="grow">
          {t("notify.on_device")}
          <span className="sub wrap">{t(`notify.state_${device.state}`)}</span>
        </span>
        {device.state === "off" || device.state === "dismissed" ? (
          <button className="btn primary" onClick={() => void device.turnOn()}>
            {t("notify.turn_on")}
          </button>
        ) : device.state === "untrusted" ? (
          <a className="btn primary" href={setupUrl()}>
            {t("trust.fix")}
          </a>
        ) : device.state === "on" ? (
          <button className="btn" onClick={() => void device.turnOff()}>
            {t("notify.turn_off")}
          </button>
        ) : null}
      </div>
      {device.error ? <div className="banner bad">{device.error}</div> : null}
    </div>
  );
}

export function NotificationSettings() {
  const { t } = useTranslation();
  const { canOperate } = useScope();
  const run = useRun();
  const wanted = useWarsha((s) => s.node?.notifications);
  const inApp = inPhoneApp();

  return (
    <div className="g">
      {inApp ? <PhoneNotifications /> : <BrowserNotifications />}
      <div className="pn">
        <header>{t("notify.what")}</header>
        <div className="note" style={{ padding: "8px 12px 0" }}>
          {t("notify.what_note")} {canOperate ? null : t("notify.operate_only")}
        </div>
        {KINDS.map((kind) => (
          <div key={kind} className="li static">
            <span className="grow">{t(`notify.kind_${kind}`)}</span>
            <Toggle
              on={wanted?.[kind] ?? false}
              label={t(`notify.kind_${kind}`)}
              disabled={!canOperate || !wanted}
              onChange={(next) =>
                void run({
                  type: "notifications.set",
                  payload: { [kind]: next },
                })
              }
            />
          </div>
        ))}
      </div>
      <div className="note">
        {t(inApp ? "notify.app_privacy" : "notify.privacy")}
      </div>
    </div>
  );
}
