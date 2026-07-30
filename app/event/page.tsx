import { redirect } from "next/navigation";

/**
 * The Free Trial event has ended. This route used to host the trial signup +
 * event marketing; it now redirects home so any stale shared /event links land
 * gracefully instead of 404ing. The trial backend is untouched — see
 * app/lib/feature-flags.ts (EVENT_MODE) and branch archive/free-trial for the
 * full pre-removal page.
 */
export default function EventPage() {
  redirect("/");
}
