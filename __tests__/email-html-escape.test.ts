import { describe, it, expect } from "vitest";
import { renderMagicLinkHtml, renderUsageAlertHtml } from "@/app/lib/email";

describe("email HTML escaping", () => {
  it("does not let an address inject markup into the magic-link email", () => {
    const { html, text } = renderMagicLinkHtml({
      email: `"><a href="https://evil.example">Claim</a>@x.io`,
      magicLinkUrl: "https://q402.quackai.ai/api/auth/email/callback?token=abc&x=1",
      ttlMinutes: 15,
    });
    expect(html).not.toContain(`<a href="https://evil.example">`);
    expect(html).toContain("&lt;a href=&quot;https://evil.example&quot;&gt;");
    // URLs stay valid: & is entity-encoded inside the attribute.
    expect(html).toContain(`href="https://q402.quackai.ai/api/auth/email/callback?token=abc&amp;x=1"`);
    // The plain-text part is not HTML and stays as typed.
    expect(text).toContain(`"><a href="https://evil.example">Claim</a>@x.io`);
  });

  it("escapes the wallet line in usage alerts", () => {
    const { html } = renderUsageAlertHtml({
      address: "<script>x</script>",
      remainingTxs: 10,
      totalTxs: 100,
      threshold: 20,
      dashboardUrl: "https://q402.quackai.ai/dashboard",
      paymentUrl: "https://q402.quackai.ai/payment",
    } as Parameters<typeof renderUsageAlertHtml>[0]);
    expect(html).not.toContain("<script>");
  });
});
