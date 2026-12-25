// Which e-mail address of a sign-in is PROVEN by the provider, per provider.
//
// Pure, no imports: tested by lib/oauthEmail.test.ts.
//
// Why this exists (docs/USER_ISOLATION_AUDIT.md, O9): the sign-in code took
// Microsoft's `email` or `preferred_username` unchecked, any GitHub address
// (also one nobody confirmed), and GitLab's address without its verified flag.
// Whoever can set an unproven address at a provider can make it say anything.
// An address that is not proven is never returned from here, so it can never
// be passed on as if it were proven: the sign-in is refused instead.

export type EmailProvider = "google" | "microsoft" | "apple" | "github" | "gitlab";

export type ProvenEmail =
  | { proven: true; email: string }
  | { proven: false; email: ""; reason: string };

function address(v: unknown): string {
  if (typeof v !== "string") return "";
  const s = v.trim().toLowerCase();
  // One @, something on both sides, no spaces.
  return /^[^\s@]+@[^\s@]+$/.test(s) ? s : "";
}

function yes(v: unknown): boolean {
  return v === true || v === "true";
}

function refused(reason: string): ProvenEmail {
  return { proven: false, email: "", reason };
}

/** What the sign-in page shows when the provider did not prove the address. */
export function unprovenSentence(provider: EmailProvider): string {
  const name: Record<EmailProvider, string> = {
    google: "Google", microsoft: "Microsoft", apple: "Apple", github: "GitHub", gitlab: "GitLab",
  };
  if (provider === "github") {
    return "GitHub has no confirmed main e-mail address for this account. Confirm it at GitHub, or sign in with Google, Apple or e-mail.";
  }
  if (provider === "gitlab") {
    return "GitLab has not confirmed this e-mail address. Confirm it at GitLab, or sign in with Google, Apple or e-mail.";
  }
  return `${name[provider]} did not confirm this e-mail address. Sign in with Google, Apple or e-mail.`;
}

/**
 * The one decision. `claims` is what the provider said about the user (the
 * checked id_token or the user-info answer). `githubEmails` is the answer of
 * GitHub's e-mail list (GET /user/emails), the only place GitHub says which
 * address is confirmed.
 */
export function provenEmail(
  provider: EmailProvider,
  claims: Record<string, unknown> | null | undefined,
  githubEmails?: unknown,
): ProvenEmail {
  const c = claims && typeof claims === "object" ? claims : {};

  if (provider === "google") {
    const email = address(c.email);
    if (email && (c.email_verified === true || c.verified_email === true)) return { proven: true, email };
    return refused(unprovenSentence(provider));
  }

  if (provider === "apple") {
    const email = address(c.email);
    // Apple's private relay address exists only because Apple made it.
    if (email && (yes(c.email_verified) || c.is_private_email === true || c.is_private_email === "true")) {
      return { proven: true, email };
    }
    return refused(unprovenSentence(provider));
  }

  if (provider === "microsoft") {
    // `preferred_username` is a sign-in name, not an address anyone proved.
    // `email` alone can be set freely by a tenant admin. Only `xms_edov`
    // (the domain owner proved the address) or an explicit `email_verified`
    // counts. Without one of them the address is unproven.
    const email = address(c.email);
    if (email && (yes(c.xms_edov) || yes(c.email_verified))) return { proven: true, email };
    return refused(unprovenSentence(provider));
  }

  if (provider === "github") {
    // The profile's own `email` field carries no proof. Only the list does,
    // and only the entry that is both the main one and confirmed.
    if (Array.isArray(githubEmails)) {
      for (const entry of githubEmails) {
        if (!entry || typeof entry !== "object") continue;
        const e = entry as Record<string, unknown>;
        if (e.primary === true && e.verified === true) {
          const email = address(e.email);
          if (email) return { proven: true, email };
        }
      }
    }
    return refused(unprovenSentence(provider));
  }

  if (provider === "gitlab") {
    const email = address(c.email);
    if (email && c.email_verified === true) return { proven: true, email };
    return refused(unprovenSentence(provider));
  }

  return refused("This sign-in is not supported.");
}
