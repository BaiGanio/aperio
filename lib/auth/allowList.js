export function onAllowList(claims, { allowedEmails, allowedDomains }) {
  if (claims === null || typeof claims !== "object") return false;
  const { email, email_verified: verified, hd } = claims;
  const emailAllowed = verified === true && typeof email === "string" && allowedEmails.includes(email.toLowerCase());
  const domainAllowed = typeof hd === "string" && allowedDomains.includes(hd.toLowerCase());
  return emailAllowed || domainAllowed;
}
