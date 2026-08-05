"use client";

import { useEffect } from "react";
import {
  captureSource,
  SIGNUP_SOURCE_COOKIE,
  SIGNUP_SOURCE_STORAGE_KEY,
} from "@/app/lib/signup-source";

/**
 * Mounts source capture on every page load.
 * Reads ?src= / ?utm_source= (first-touch), writes to localStorage and
 * sets a non-HttpOnly cookie so server-side registration routes can read
 * the source without client cooperation.
 *
 * Renders nothing — pure side effect.
 */
export default function SignupSourceCapture() {
  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      captureSource(params, localStorage);
      const stored = localStorage.getItem(SIGNUP_SOURCE_STORAGE_KEY);
      if (stored) {
        document.cookie = `${SIGNUP_SOURCE_COOKIE}=${encodeURIComponent(stored)}; Path=/; Max-Age=31536000; SameSite=Lax`;
      }
    } catch {
      // Browser APIs unavailable (SSR guard, privacy mode, etc.)
    }
  }, []);
  return null;
}
