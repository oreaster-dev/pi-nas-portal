/** Tiny, safe markdown renderer: HTML is escaped first, then a small
 *  subset of markdown is applied. No raw HTML ever passes through. */
export function renderMarkdown(src: string): string {
  const esc = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

  const inline = (s: string) =>
    esc(s)
      .replace(/`([^`]+)`/g, '<code class="px-1 rounded bg-slate-200 dark:bg-slate-700 text-[0.85em]">$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/\*([^*]+)\*/g, "<em>$1</em>")
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g,
        '<a class="text-accent-500 underline" target="_blank" rel="noopener noreferrer" href="$2">$1</a>');

  const lines = src.split("\n");
  const out: string[] = [];
  let inCode = false;
  let inList = false;
  for (const line of lines) {
    if (line.trim().startsWith("```")) {
      if (inCode) out.push("</code></pre>");
      else out.push('<pre class="card p-3 my-2 overflow-x-auto text-xs font-mono"><code>');
      inCode = !inCode;
      continue;
    }
    if (inCode) {
      out.push(esc(line) + "\n");
      continue;
    }
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    if (h) {
      const lvl = h[1].length;
      out.push(`<div class="font-semibold mt-3 mb-1 ${lvl === 1 ? "text-xl" : lvl === 2 ? "text-lg" : "text-base"}">${inline(h[2])}</div>`);
      continue;
    }
    const li = line.match(/^\s*[-*]\s+(.*)$/);
    if (li) {
      if (!inList) { out.push('<ul class="list-disc pl-5 my-1 space-y-0.5">'); inList = true; }
      out.push(`<li>${inline(li[1])}</li>`);
      continue;
    }
    if (inList) { out.push("</ul>"); inList = false; }
    if (line.trim() === "") out.push('<div class="h-2"></div>');
    else out.push(`<p class="my-0.5">${inline(line)}</p>`);
  }
  if (inCode) out.push("</code></pre>");
  if (inList) out.push("</ul>");
  return out.join("\n");
}
