export function htmlTags(value) {
  return [...String(value).matchAll(/<\/?([a-z][\w-]*)\b[^>]*>/gi)]
    .map((match) => match[0].startsWith("</")
      ? `/${match[1].toLowerCase()}`
      : match[1].toLowerCase());
}
