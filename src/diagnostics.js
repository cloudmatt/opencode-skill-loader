/** Keep console diagnostics useful without echoing URL credentials or terminal controls. */
export function sanitizeDiagnostic(value) {
  const source = String(value).replace(
    /[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi,
    (match) => {
      try {
        const url = new URL(match);
        url.username = "";
        url.password = "";
        url.search = "";
        url.hash = "";
        return url.toString();
      } catch {
        return "[invalid source URL]";
      }
    },
  );

  return source.replace(
    /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu,
    (character) => {
      const code = character.codePointAt(0);
      return code <= 0xffff
        ? `\\u${code.toString(16).padStart(4, "0")}`
        : `\\u{${code.toString(16)}}`;
    },
  );
}
