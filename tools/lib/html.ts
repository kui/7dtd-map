/** Markup that is safe to insert into a page as is. */
class Html {
  readonly markup: string;

  constructor(markup: string) {
    this.markup = markup;
  }
}

// WHY: only the type, so no other file can wrap an unescaped string.
export type { Html };

const ESCAPES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
};

/** Escapes text for element content and double-quoted attribute values. */
export function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ESCAPES[c] ?? c);
}

/**
 * Template tag that escapes every interpolated value except `Html`, so a
 * forgotten call cannot leave a text from the game files unescaped.
 */
export function escapedHtml(
  strings: TemplateStringsArray,
  ...values: (string | number | Html)[]
): Html {
  const markups = values.map((v) =>
    v instanceof Html ? v.markup : escapeHtml(String(v)),
  );
  return new Html(String.raw({ raw: strings }, ...markups));
}

export function joinHtml(parts: Html[], separator = ""): Html {
  return new Html(parts.map((p) => p.markup).join(escapeHtml(separator)));
}
