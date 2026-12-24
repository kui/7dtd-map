import { escapedHtml, escapeHtml, joinHtml } from "../lib/html.ts";
import { describe, expect, it } from "vitest";

describe("escapeHtml", () => {
  it("escapes the characters that are special in text and attributes", () => {
    expect(escapeHtml(`<a title="x">&`)).toBe(
      "&lt;a title=&quot;x&quot;&gt;&amp;",
    );
  });

  it("escapes the ampersand of an entity once", () => {
    expect(escapeHtml("&lt;")).toBe("&amp;lt;");
  });

  it.each(["", "plain text"])("leaves %j alone", (s) => {
    expect(escapeHtml(s)).toBe(s);
  });
});

describe("escapedHtml", () => {
  it("escapes the values but not the template", () => {
    expect(escapedHtml`<b title="${'"'}">${"<i>"} ${1}</b>\n`.markup).toBe(
      '<b title="&quot;">&lt;i&gt; 1</b>\n',
    );
  });

  it("does not escape nested markup again", () => {
    const cells = ["a&b", "c"].map((s) => escapedHtml`<td>${s}</td>`);
    expect(escapedHtml`<tr>${joinHtml(cells)}</tr>`.markup).toBe(
      "<tr><td>a&amp;b</td><td>c</td></tr>",
    );
  });
});

describe("joinHtml", () => {
  it("puts the separator between the parts", () => {
    const parts = [escapedHtml`<br>`, escapedHtml`<hr>`];
    expect(joinHtml(parts, "\n").markup).toBe("<br>\n<hr>");
  });
});
