import { oauthJson, preflight, protectedResourceMetadata } from "@/app/lib/oauth/http";

export const dynamic = "force-static";

export function GET() {
  return oauthJson(protectedResourceMetadata());
}

export function OPTIONS() {
  return preflight();
}
