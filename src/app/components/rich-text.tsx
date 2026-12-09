import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Check, Copy } from "@selfchat/ui/icons";
import { cn } from "@selfchat/ui";
import { isPlain, parseBlocks, type Block, type Inline } from "../lib/markdown";

/**
 * A message's text with its formatting: code blocks with colours, inline
 * code, bold, italic, quotes, lists and spoilers. The same in direct
 * chats, groups and community channels. `renderText` draws the plain
 * pieces (links, @mentions, emoji).
 */
export function RichText({ text, renderText }: { text: string; renderText: (text: string, key: string) => ReactNode }) {
  const blocks = useMemo(() => parseBlocks(text), [text]);
  if (isPlain(blocks)) return <>{renderText(text, "t")}</>;
  return <>{blocks.map((b, i) => <BlockView key={i} block={b} path={`${i}`} renderText={renderText} />)}</>;
}

type Draw = (text: string, key: string) => ReactNode;

function BlockView({ block, path, renderText }: { block: Block; path: string; renderText: Draw }) {
  switch (block.type) {
    case "text":
      return <span className="block">{inlines(block.inline, path, renderText)}</span>;
    case "heading":
      return (
        <span
          role="heading"
          aria-level={block.level}
          className={cn(
            "mt-1 mb-0.5 block font-semibold text-fg",
            block.level === 1 ? "text-[1.45em] leading-tight" : block.level === 2 ? "text-[1.25em] leading-snug" : "text-[1.1em]",
          )}
        >
          {inlines(block.inline, path, renderText)}
        </span>
      );
    case "quote":
      return (
        <span className="my-0.5 block border-l-[3px] border-line-strong pl-3 text-fg/85">
          {block.children.map((b, i) => (
            <BlockView key={i} block={b} path={`${path}.${i}`} renderText={renderText} />
          ))}
        </span>
      );
    case "list": {
      const List = block.ordered ? "ol" : "ul";
      return (
        <List start={block.ordered ? block.start : undefined} className={cn("my-0.5 pl-6 whitespace-normal", block.ordered ? "list-decimal" : "list-disc")}>
          {block.items.map((item, i) => (
            <li key={i} className="pl-0.5 whitespace-pre-wrap">
              {inlines(item, `${path}.${i}`, renderText)}
            </li>
          ))}
        </List>
      );
    }
    case "code":
      return <CodeBlock lang={block.lang} code={block.text} />;
  }
}

function inlines(nodes: Inline[], path: string, renderText: Draw): ReactNode[] {
  return nodes.map((n, i) => {
    const key = `${path}-${i}`;
    switch (n.type) {
      case "text":
        return <span key={key}>{renderText(n.text, key)}</span>;
      case "code":
        return (
          <code key={key} className="rounded-md border border-line bg-field px-1.5 py-px font-mono text-[0.86em] text-fg">
            {n.text}
          </code>
        );
      case "bold":
        return (
          <strong key={key} className="font-semibold text-fg">
            {inlines(n.children, key, renderText)}
          </strong>
        );
      case "italic":
        return <em key={key}>{inlines(n.children, key, renderText)}</em>;
      case "underline":
        return (
          <u key={key} className="underline-offset-2">
            {inlines(n.children, key, renderText)}
          </u>
        );
      case "strike":
        return <s key={key}>{inlines(n.children, key, renderText)}</s>;
      case "spoiler":
        return <Spoiler key={key}>{inlines(n.children, key, renderText)}</Spoiler>;
    }
  });
}

/** Hidden until clicked, then stays shown. */
function Spoiler({ children }: { children: ReactNode }) {
  const [shown, setShown] = useState(false);
  return (
    <span
      role={shown ? undefined : "button"}
      tabIndex={shown ? undefined : 0}
      aria-label={shown ? undefined : "Spoiler, click to show"}
      onClick={() => setShown(true)}
      onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && setShown(true)}
      className={cn(
        "rounded-md px-0.5",
        shown ? "bg-hover" : "cursor-pointer bg-line-strong text-transparent select-none [&_*]:invisible",
      )}
    >
      {children}
    </span>
  );
}

/** Colours for code, loaded the first time a code block shows. */
type Highlighter = typeof import("highlight.js/lib/common").default;
let highlighter: Promise<Highlighter> | null = null;
function loadHighlighter() {
  highlighter ??= import("highlight.js/lib/common").then((m) => m.default);
  return highlighter;
}

/** Longer code isn't coloured, so a pasted log can't slow the chat down. */
const COLOUR_LIMIT = 20_000;

function useHighlighted(code: string, lang: string): string | null {
  const [html, setHtml] = useState<string | null>(null);
  useEffect(() => {
    if (code.length > COLOUR_LIMIT) return;
    let live = true;
    loadHighlighter().then((hljs) => {
      if (!live) return;
      try {
        // highlight.js escapes the code itself; its output is only spans.
        const out = lang && hljs.getLanguage(lang) ? hljs.highlight(code, { language: lang, ignoreIllegals: true }) : hljs.highlightAuto(code);
        setHtml(out.relevance > 0 || lang ? out.value : null);
      } catch {
        setHtml(null);
      }
    });
    return () => {
      live = false;
    };
  }, [code, lang]);
  return html;
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const html = useHighlighted(code, lang);
  const [copied, setCopied] = useState(false);
  const copy = () => {
    navigator.clipboard.writeText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };
  return (
    <span className="group/code relative my-1 block max-w-full rounded-lg border border-line bg-field">
      {lang && <span className="block border-b border-line px-3 py-1 font-mono text-[11.5px] text-faint">{lang}</span>}
      <button
        type="button"
        onClick={copy}
        aria-label={copied ? "Copied" : "Copy code"}
        data-tooltip={copied ? "Copied" : "Copy"}
        className="absolute top-1.5 right-1.5 rounded-md border border-line bg-surface p-1 text-faint opacity-0 group-hover/code:opacity-100 hover:text-fg focus-visible:opacity-100"
      >
        {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
      </button>
      {html !== null ? (
        <code
          className="hljs block overflow-x-auto px-3 py-2 font-mono text-[13px] leading-[1.55] whitespace-pre text-fg"
          dangerouslySetInnerHTML={{ __html: html }}
        />
      ) : (
        <code className="block overflow-x-auto px-3 py-2 font-mono text-[13px] leading-[1.55] whitespace-pre text-fg">{code}</code>
      )}
    </span>
  );
}
