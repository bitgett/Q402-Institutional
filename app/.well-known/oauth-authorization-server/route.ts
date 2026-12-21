import { authorizationServerMetadata, oauthJson, preflight } from "@/app/lib/oauth/http";

export const dynamic = "force-static";

export function GET() {
  return oauthJson(authorizationServerMetadata());
}

export function OPTIONS() {
  return preflight();
}
