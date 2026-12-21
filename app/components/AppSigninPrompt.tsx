"use client";

/**
 * Opens the sign-in dialog when an app connection (/oauth/*) sent the visitor
 * here with ?signin=app. After Google, email or wallet sign-in the server's
 * return cookie takes them back to the consent or approval page.
 */
import { useEffect, useState } from "react";
import ConnectModal from "./ConnectModal";

export default function AppSigninPrompt() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get("signin") !== "app") return;
    // Drop the flag so a refresh or shared link doesn't reopen the dialog.
    url.searchParams.delete("signin");
    window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    queueMicrotask(() => setOpen(true));
  }, []);

  return open ? <ConnectModal forApp onClose={() => setOpen(false)} /> : null;
}
