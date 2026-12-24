import { useT } from '../i18n/useT';
import { Input } from './ui/input';
import { Button } from './ui/button';
import { Dialog } from './ui/dialog';
import { DocumentSkeleton } from './ui/skeleton';
import React, {
  memo,
  useState,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useMemo,
} from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { useKeepAliveViewActive } from '../hooks/useKeepAliveViewActive';
import ReactMarkdown, { type Components, type ExtraProps } from 'react-markdown';
import type { PluggableList } from 'unified';
import remarkGfm from 'remark-gfm';
import remarkBreaks from 'remark-breaks';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize from 'rehype-sanitize';
import remarkAlert from 'remark-github-blockquote-alert';
import remarkGemoji from 'remark-gemoji';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Copy,
  Check,
  Download,
  ExternalLink,
  Image as ImageIcon,
  RotateCcw,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { highlightCode, highlightCodeSync, normalizeHighlightLanguage } from '../lib/highlightCore';
import MermaidBlock from './MermaidBlock';
import { githubMarkdownSchema } from '../utils/sanitizeSchema';
import { imageExtensionForMimeType } from '../utils/imageDownload';
import 'highlight.js/styles/github.min.css';
import '../styles/github-markdown.scoped.css';
import { useAppStore } from '../store/useAppStore';
import { useShallow } from 'zustand/react/shallow';
import { safeWriteText, getClipboardErrorMessage } from '../utils/clipboardUtils';

interface MarkdownRendererProps {
  content: string;
  className?: string;
  shouldRender?: boolean;
  enableHtml?: boolean;
  baseUrl?: string;
  headingIds?: Map<string, string>;
  fontSize?: 'small' | 'medium' | 'large';
  /** Convert single newlines to <br> (GitHub READMEs do not; AI summaries rely on it). */
  breaks?: boolean;
  /**
   * 可选的行内 code 自定义渲染（如仓库问答的引用 Badge）：返回 ReactNode 时替换
   * 默认的 <code>（含 0、''、false 等合法节点）；返回 null/undefined 时保持原样式。
   */
  renderInlineCode?: (text: string) => React.ReactNode | null;
}

// GitHub-style remark pipeline: GFM tables/tasklists/strikethrough, [!NOTE]-style
// alerts, :emoji: shortcodes. remarkBreaks is opt-in via the `breaks` prop.
const BASE_REMARK_PLUGINS = [remarkGfm, remarkAlert, remarkGemoji];
const REHYPE_PLUGINS_NO_HTML: never[] = [];

// Matches $$display$$, \(inline\), \[display\] and $inline$ math so KaTeX is
// only loaded for documents that actually use it. Exported so tests can assert
// the lazy-load gate directly (and keep the regex lookbehind-free for Safari).
export const MATH_PATTERN =
  /\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|\$(?!\s)(?:\\.|[^$\\\n])*?[^\s$\\\n]\$/;

interface MathPlugins {
  remark: (typeof import('remark-math'))['default'];
  rehype: (typeof import('rehype-katex'))['default'];
}

// react-markdown 会把 AST 节点作为 `node` prop 传给自定义组件，
// 展开到原生 DOM 元素前需要剥掉这个非 DOM 属性
function stripAstNode<T extends { node?: unknown }>(props: T): Omit<T, 'node'> {
  const rest = { ...props };
  delete (rest as { node?: unknown }).node;
  return rest;
}

/** GitHub-native fenced code block: hljs highlighting plus a hover copy button. */
const CodeBlock: React.FC<{
  children: React.ReactNode;
  language: string;
}> = ({ children, language }) => {
  const t = useT('app');
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);
  const { language: uiLanguage } = useAppStore(
    useShallow((state) => ({
      language: state.language,
    })),
  );

  const normalizedLanguage = useMemo(() => normalizeHighlightLanguage(language), [language]);

  const codeText = useMemo(() => {
    const raw = typeof children === 'string' ? children : String(children);
    // 围栏内容首尾的空行是模型/编辑器留下的噪音，会渲染成代码块内部大段空白
    // （GitHub 单行代码块高约 52px，带首尾空行会翻倍）。只裁首尾，保留内部空行。
    return raw.replace(/^\n+/, '').replace(/\n+$/, '');
  }, [children]);

  const [highlightedHtml, setHighlightedHtml] = useState<string | null>(
    () => highlightCodeSync(codeText, normalizedLanguage)?.html ?? null,
  );

  useEffect(() => {
    const syncResult = highlightCodeSync(codeText, normalizedLanguage);
    if (syncResult) {
      setHighlightedHtml(syncResult.html);
      return;
    }
    setHighlightedHtml(null);
    let cancelled = false;
    void highlightCode(codeText, normalizedLanguage).then((result) => {
      if (!cancelled) {
        setHighlightedHtml(result.html);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [codeText, normalizedLanguage]);

  const handleCopy = useCallback(async () => {
    setCopyError(null);

    const result = await safeWriteText(codeText);

    if (result.success) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } else {
      console.error('Failed to copy:', result.error);
      setCopyError(result.error || getClipboardErrorMessage('write', uiLanguage));
    }
  }, [codeText, uiLanguage]);

  // GitHub-native block: a bare <pre><code> styled by .markdown-body, with a
  // copy button that appears on hover/focus.
  return (
    <div className="group relative my-0">
      {copyError && (
        <div
          data-translate="false"
          role="alert"
          className="absolute top-10 right-2 z-20 max-w-xs rounded-md border border-border bg-background px-3 py-2 text-xs text-foreground shadow-lg dark:bg-card"
        >
          {copyError}
        </div>
      )}
      <Button
        type="button"
        variant="ghost"
        size="icon"
        onClick={handleCopy}
        aria-label={t('markdownRenderer.copy-code')}
        title={copyError || t('markdownRenderer.copy-code')}
        className={`absolute top-2 right-2 z-10 h-7 w-7 rounded-md p-0 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 ${
          copyError
            ? 'text-destructive opacity-100'
            : copied
              ? 'text-success opacity-100'
              : 'border border-border bg-background/80 text-muted-foreground backdrop-blur hover:text-foreground dark:bg-card/80 dark:text-muted-foreground'
        }`}
      >
        {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
      </Button>
      <pre>
        <code
          className={normalizedLanguage ? `language-${normalizedLanguage} hljs` : 'hljs'}
          dangerouslySetInnerHTML={highlightedHtml ? { __html: highlightedHtml } : undefined}
        >
          {highlightedHtml ? undefined : codeText}
        </code>
      </pre>
    </div>
  );
};

/**
 * Decode an in-page anchor fragment without throwing.
 *
 * Fragments come from untrusted README HTML, so `#100%-coverage` is possible;
 * `decodeURIComponent` raises `URIError` on such input and would abort the click
 * handler, silently breaking TOC navigation.
 */
const decodeAnchorFragment = (rawFragment: string): string => {
  try {
    return decodeURIComponent(rawFragment);
  } catch {
    return rawFragment;
  }
};

/**
 * Reduce a page URL to its repository root (`https://github.com/<owner>/<repo>`).
 *
 * Callers hand over whatever URL they have: a repo page (ReadmeModal), an issue
 * page (WeeklyIssueModal), or a non-GitHub page (tweet / Telegram message).
 * Relative image paths in rendered markdown only resolve against the repo root:
 * with `https://github.com/o/r/issues/123` as base, `base + '/raw/HEAD/'` produced
 * `…/issues/123/raw/HEAD/docs/x.png` (404), and with a missing or non-GitHub base
 * the relative path fell through to the document URL — on the desktop client
 * `file:///…/dist/docs/images/…`, logged as `net::ERR_FILE_NOT_FOUND`.
 *
 * Returns `undefined` when no GitHub repo root can be derived (non-GitHub host,
 * user page without a repo, unparseable input). Relative URLs are then left as
 * authored — they have no meaningful target in that context anyway.
 */
const normalizeRepoBaseUrl = (baseUrl?: string): string | undefined => {
  if (!baseUrl) return undefined;
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
  const isGithub = url.hostname === 'github.com' || url.hostname === 'www.github.com';
  const isRaw = url.hostname === 'raw.githubusercontent.com';
  if (!isGithub && !isRaw) return undefined;
  const segments = url.pathname.split('/').filter(Boolean);
  if (segments.length < 2) return undefined;
  const [owner, repo] = segments;
  return `https://github.com/${owner}/${repo}`;
};

const stripControlAndWhitespace = (value: string): string => {
  let result = '';
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || /\s/.test(value[i])) continue;
    result += value[i];
  }
  return result;
};

const isSafeExternalLinkUrl = (rawUrl: string): boolean => {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.hostname);
};

const ParentLinkContext = React.createContext<string | null>(null);

const PAN_STEP = 80;

const isPictureWithImage = (element: React.ReactElement): boolean => {
  const props = element.props as {
    node?: {
      tagName?: string;
      children?: Array<{ type?: string; tagName?: string; value?: string }>;
    };
    children?: React.ReactNode;
  };
  if (props.node?.tagName === 'picture' && Array.isArray(props.node.children)) {
    let hasImg = false;
    for (const child of props.node.children) {
      if (child.type === 'text' && (!child.value || child.value.trim() === '')) continue;
      if (child.tagName === 'source') continue;
      if (child.tagName === 'img') {
        hasImg = true;
        continue;
      }
      return false;
    }
    return hasImg;
  }
  const nodes = React.Children.toArray(props.children);
  let hasImg = false;
  for (const node of nodes) {
    if (typeof node === 'string' && node.trim() === '') continue;
    if (!React.isValidElement(node)) return false;
    const tag = (node.props as { node?: { tagName?: string } }).node?.tagName;
    if (tag === 'source' || node.type === 'source') continue;
    if (tag === 'img' || node.type === 'img' || node.type === MarkdownImage) {
      hasImg = true;
      continue;
    }
    return false;
  }
  return hasImg;
};

const isImageOnlyLinkChildren = (children: React.ReactNode): boolean => {
  const nodes = React.Children.toArray(children).filter(
    (node) => !(typeof node === 'string' && node.trim() === ''),
  );
  if (nodes.length !== 1) return false;
  const only = nodes[0];
  if (!React.isValidElement(only)) return false;
  const tag = (only.props as { node?: { tagName?: string } }).node?.tagName;
  if (tag === 'img' || only.type === 'img' || only.type === MarkdownImage) return true;
  if (tag === 'picture' || only.type === 'picture') return isPictureWithImage(only);
  return false;
};

/** Anchor that externalizes non-anchor links and keeps in-page TOC jumps smooth. */
const MarkdownLink: React.FC<{
  href?: string;
  children?: React.ReactNode;
  baseUrl?: string;
  headingIds?: Map<string, string>;
}> = ({ href, children, baseUrl, headingIds }) => {
  if (!href) return <>{children}</>;

  const resolveHref = (link: string): string | null => {
    const trimmed = link.trim();
    if (!trimmed) return null;
    if (trimmed.startsWith('#')) {
      return trimmed;
    }

    const compact = stripControlAndWhitespace(trimmed);
    if (!compact) return null;
    if (/^(?:mailto|tel):/i.test(compact)) {
      return /^(?:mailto|tel):/i.test(trimmed) ? trimmed : null;
    }

    // `//host/path` inherits the document scheme. The desktop client serves the
    // UI from `file://`, where that becomes a bogus `file://host/path`, so pin
    // protocol-relative links to HTTPS instead.
    if (trimmed.startsWith('//')) {
      const candidate = `https:${trimmed}`;
      return isSafeExternalLinkUrl(candidate) ? candidate : null;
    }

    // Any explicit scheme (including control/whitespace-obfuscated schemes) must
    // be http:// or https://; reject file:, irc:, ircs:, xmpp:, javascript:, smb:, data:, etc.
    if (/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(compact)) {
      if (!/^https?:\/\//i.test(trimmed)) return null;
      return isSafeExternalLinkUrl(trimmed) ? trimmed : null;
    }

    // Normalize to the repo root so a caller passing an issue/release page URL
    // (see normalizeRepoBaseUrl) still yields correct in-repo links.
    const repoBase = normalizeRepoBaseUrl(baseUrl);
    if (repoBase) {
      try {
        // Root-relative links (`/docs/CONTRIBUTING.md`) mean a repo file, same
        // contract as resolveImageSrc — resolving them verbatim would drop the
        // repo path and produce `https://github.com/docs/CONTRIBUTING.md`.
        const repoRelative = trimmed.startsWith('/') ? trimmed.slice(1) : trimmed;
        const resolved = new URL(repoRelative, repoBase + '/blob/HEAD/').href;
        return isSafeExternalLinkUrl(resolved) ? resolved : null;
      } catch {
        return null;
      }
    }

    // Non-GitHub http(s) baseUrl: resolve relative links against it instead of
    // letting them fall through to the desktop client's `file://` origin.
    if (baseUrl && isSafeExternalLinkUrl(baseUrl)) {
      try {
        const resolved = new URL(trimmed, baseUrl).href;
        return isSafeExternalLinkUrl(resolved) ? resolved : null;
      } catch {
        return null;
      }
    }

    return null;
  };

  const resolvedHref = resolveHref(href);
  if (!resolvedHref) return <>{children}</>;

  const isHashLink = resolvedHref.startsWith('#');
  const isMailto = /^mailto:/i.test(resolvedHref);
  const isTel = /^tel:/i.test(resolvedHref);
  const isSpecialLink = isMailto || isTel;

  if (!isHashLink && !isSpecialLink && isImageOnlyLinkChildren(children)) {
    return <ParentLinkContext value={resolvedHref}>{children}</ParentLinkContext>;
  }

  const handleAnchorClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
    e.stopPropagation();
    if (isHashLink && headingIds) {
      e.preventDefault();
      const anchorText = decodeAnchorFragment(resolvedHref.substring(1));
      const targetId = headingIds.get(anchorText);
      if (targetId) {
        const targetElement = document.getElementById(targetId);
        if (targetElement) {
          targetElement.scrollIntoView({ behavior: 'smooth', block: 'start' });
          return;
        }
      }
      const elementById = document.getElementById(anchorText);
      if (elementById) {
        elementById.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }
  };

  return (
    <a
      href={resolvedHref}
      target={isHashLink || isSpecialLink ? undefined : '_blank'}
      rel={isHashLink || isSpecialLink ? undefined : 'noopener noreferrer'}
      onClick={handleAnchorClick}
    >
      {children}
    </a>
  );
};

const resolveImageSrc = (imageSrc: string, baseUrl?: string): string => {
  // See resolveHref: a protocol-relative src would resolve to `file://host/…`
  // in the desktop client.
  if (imageSrc.startsWith('//')) return `https:${imageSrc}`;
  if (imageSrc.startsWith('http://') || imageSrc.startsWith('https://')) {
    return imageSrc;
  }
  const repoBase = normalizeRepoBaseUrl(baseUrl);
  if (repoBase) {
    try {
      // Root-relative README assets (`/docs/x.png`) mean a repo file, not the
      // github.com host root — strip the leading slash so they resolve inside
      // the repo instead of producing `https://github.com/docs/x.png`.
      const repoRelative = imageSrc.startsWith('/') ? imageSrc.slice(1) : imageSrc;
      return new URL(repoRelative, repoBase + '/raw/HEAD/').href;
    } catch {
      return imageSrc;
    }
  }
  return imageSrc;
};

const UNSAFE_SRC_SET_SCHEME = /^(?!https?:)[a-z][a-z0-9+.-]*:/i;

const SRC_SET_SPACE = /[\t\n\f\r ]/;

/**
 * Split a `srcset` value into `url [descriptor]` candidates following the HTML
 * "parse a srcset attribute" algorithm
 * (https://html.spec.whatwg.org/multipage/images.html#parse-a-srcset-attribute).
 *
 * Naive `value.split(',')` is wrong because commas are legal inside URLs:
 * `https://cdn.example.com/w_800,q_auto/hero.jpg 1x` would be cut into two
 * candidates and the `q_auto/hero.jpg` tail rewritten as a repository-relative
 * path, destroying the original image.
 *
 * Descriptors are kept verbatim rather than validated — they are only joined
 * back onto the rewritten URL, and the browser rejects an invalid descriptor
 * exactly as it would have without this rewrite.
 */
const parseSrcSet = (srcSet: string): Array<{ url: string; descriptor: string }> => {
  const candidates: Array<{ url: string; descriptor: string }> = [];
  let position = 0;

  while (position < srcSet.length) {
    // Splitting loop: skip the whitespace/commas separating candidates.
    while (
      position < srcSet.length &&
      (SRC_SET_SPACE.test(srcSet[position]) || srcSet[position] === ',')
    ) {
      position += 1;
    }
    if (position >= srcSet.length) break;

    // The URL runs until the next whitespace, so commas inside it stay part of it.
    let url = '';
    while (position < srcSet.length && !SRC_SET_SPACE.test(srcSet[position])) {
      url += srcSet[position];
      position += 1;
    }

    let descriptor = '';
    if (url.endsWith(',')) {
      // Descriptor-less candidate: it ended on its trailing comma(s).
      url = url.replace(/,+$/, '');
    } else {
      // Descriptor tokens run until the next comma outside parentheses.
      const start = position;
      let parens = 0;
      while (position < srcSet.length) {
        const char = srcSet[position];
        if (char === '(') parens += 1;
        else if (char === ')') parens = Math.max(parens - 1, 0);
        else if (char === ',' && parens === 0) break;
        position += 1;
      }
      descriptor = srcSet.slice(start, position).trim();
    }

    if (url) candidates.push({ url, descriptor });
  }

  return candidates;
};

/**
 * Rewrite every candidate URL of a `srcset` attribute with {@link resolveImageSrc}.
 *
 * README HTML commonly ships theme-aware images as
 * `<picture><source media="(prefers-color-scheme: dark)" srcset="…-dark.svg">`.
 * Only the `<img>` fallback went through {@link resolveImageSrc}; the `<source>`
 * candidates kept their relative paths, so the browser resolved them against the
 * app origin. On the desktop client that origin is `file://`, producing broken
 * images logged as `GET file:///…/dist/<asset> net::ERR_FILE_NOT_FOUND`.
 *
 * `srcset` is not covered by react-markdown's URL transform (only `href`/`src`
 * are) and hast-util-sanitize only protocol-filters `src`, so the http(s)-only
 * policy is enforced here as well: candidates with a `data:`/`file:`/`blob:`/
 * `javascript:` scheme are dropped instead of being passed to the DOM. That
 * filtering (and the `//host/…` → `https://host/…` pinning) runs unconditionally;
 * only *relative* candidate resolution depends on `baseUrl`, and without one
 * they are kept exactly as authored — the same contract `resolveImageSrc` has
 * for `img[src]`.
 */
const resolveSrcSet = (srcSet: string | undefined, baseUrl?: string): string | undefined => {
  if (!srcSet) return srcSet;

  return parseSrcSet(srcSet)
    .map(({ url, descriptor }) => {
      if (UNSAFE_SRC_SET_SCHEME.test(url)) return null;
      const resolved = resolveImageSrc(url, baseUrl);
      return descriptor ? `${resolved} ${descriptor}` : resolved;
    })
    .filter((candidate): candidate is string => candidate !== null)
    .join(', ');
};

/**
 * `<source>` children of the enclosing `<picture>`, handed over by the
 * `picture` component override below.
 *
 * Browsers only read `<source>` candidates when the `<img>` is their *direct*
 * child, so `MarkdownImage` has to rebuild the `<picture>` around its own
 * `<img>` — keeping every image-tool wrapper (skeleton, ring, captions) outside
 * of it, otherwise the picture never matches and the fallback `src` always wins.
 */
const PictureSourcesContext = React.createContext<React.ReactNode>(null);

const truncateUrl = (url: string, maxLength: number = 50): string => {
  if (url.length <= maxLength) return url;
  try {
    const urlObj = new URL(url);
    const path = urlObj.pathname;
    if (path.length > 20) {
      return `${urlObj.host}${path.substring(0, 20)}...`;
    }
    return `${urlObj.host}${path}`;
  } catch {
    return url.substring(0, maxLength) + '…';
  }
};

/** Image with skeleton loading, error fallback, relative-URL resolution and a lightbox. */
const MarkdownImage: React.FC<{ src?: string; alt?: string; baseUrl?: string }> = ({
  src,
  alt,
  baseUrl,
}) => {
  const t = useT('app');
  const contextParentHref = useContext(ParentLinkContext);
  const [hasError, setHasError] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isZoomed, setIsZoomed] = useState(false);
  const [domIsInsideLink, setDomIsInsideLink] = useState(false);
  const [domParentLinkHref, setDomParentLinkHref] = useState<string | null>(null);
  const isInsideLink = Boolean(contextParentHref) || domIsInsideLink;
  const parentLinkHref = contextParentHref ?? domParentLinkHref;
  const [isDownloading, setIsDownloading] = useState(false);
  const [naturalWidth, setNaturalWidth] = useState<number>(0);
  const [naturalHeight, setNaturalHeight] = useState<number>(0);
  const [zoomScale, setZoomScale] = useState(1);
  const zoomScaleRef = useRef(1);
  const [zoomPos, setZoomPos] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const [imageSizeKnown, setImageSizeKnown] = useState(false);
  const [lightboxContentEl, setLightboxContentEl] = useState<HTMLDivElement | null>(null);
  const dragStartRef = useRef({ x: 0, y: 0, posX: 0, posY: 0 });
  const didDragRef = useRef(false);
  const imgRef = useRef<HTMLImageElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const isViewActive = useKeepAliveViewActive();
  const isViewActiveRef = useRef(isViewActive);
  useLayoutEffect(() => {
    isViewActiveRef.current = isViewActive;
  }, [isViewActive]);

  useEffect(() => {
    if (!isViewActive) {
      setIsDragging(false);
      didDragRef.current = false;
    }
  }, [isViewActive]);

  const imageUrl = useMemo(() => resolveImageSrc(src || '', baseUrl), [src, baseUrl]);
  const pictureSources = useContext(PictureSourcesContext);
  // A `<picture>` can select a `<source>` that differs from the `<img>` fallback
  // (dark-mode / AVIF candidates), so the resource the user actually sees is
  // `HTMLImageElement.currentSrc`, not `imageUrl`. The zoom preview and both
  // download paths must follow that selection. Reset on every `imageUrl` change
  // so a stale selection is never used between the swap and the next `load`.
  const [selectedImageUrl, setSelectedImageUrl] = useState(imageUrl);

  useEffect(() => {
    setSelectedImageUrl(imageUrl);
  }, [imageUrl]);

  useEffect(() => {
    if (!src || contextParentHref) return;
    if (imgRef.current) {
      const parent = imgRef.current.closest('a');
      setDomIsInsideLink(!!parent);
      if (parent) {
        setDomParentLinkHref(parent.getAttribute('href'));
      }
    }
  }, [src, contextParentHref]);

  const panBy = useCallback((dx: number, dy: number) => {
    setZoomPos((prev) => ({ x: prev.x + dx, y: prev.y + dy }));
  }, []);

  const applyZoomScale = useCallback((next: number) => {
    const clamped = Math.min(5, Math.max(0.5, next));
    zoomScaleRef.current = clamped;
    setZoomScale(clamped);
    if (clamped <= 1) {
      setZoomPos({ x: 0, y: 0 });
    }
  }, []);

  const closeZoom = useCallback(() => {
    setIsZoomed(false);
    zoomScaleRef.current = 1;
    setZoomScale(1);
    setZoomPos({ x: 0, y: 0 });
    setIsDragging(false);
    didDragRef.current = false;
  }, []);

  useEffect(() => {
    if (!lightboxContentEl) return;

    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();
      const delta = e.deltaY > 0 ? -0.15 : 0.15;
      applyZoomScale(zoomScaleRef.current + delta);
    };

    lightboxContentEl.addEventListener('wheel', handleWheel, { passive: false });
    return () => lightboxContentEl.removeEventListener('wheel', handleWheel);
  }, [lightboxContentEl, applyZoomScale]);

  const handleImageClick = useCallback(
    (e: React.MouseEvent) => {
      if (isInsideLink && parentLinkHref) {
        if (e.ctrlKey || e.metaKey) {
          if (isSafeExternalLinkUrl(parentLinkHref)) {
            window.open(parentLinkHref, '_blank', 'noopener,noreferrer');
          }
          return;
        }
      }
      e.preventDefault();
      e.stopPropagation();
      setIsZoomed(true);
    },
    [isInsideLink, parentLinkHref],
  );

  const handleDownload = useCallback(
    async (e: React.MouseEvent) => {
      e.stopPropagation();
      e.preventDefault();
      if (isDownloading) return;

      setIsDownloading(true);
      let objectUrl: string | null = null;
      try {
        // Download what is actually on screen: a `<picture>` may have selected a
        // `<source>` while `imageUrl` is only the fallback.
        const response = await fetch(selectedImageUrl);
        const blob = await response.blob();
        objectUrl = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = objectUrl;
        const extension = imageExtensionForMimeType(blob.type);
        const fileName = alt
          ? `${alt.replace(/[/\\?%*:|"<>]/g, '_')}.${extension}`
          : `image-${Date.now()}.${extension}`;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
      } catch {
        try {
          const a = document.createElement('a');
          a.href = selectedImageUrl;
          a.download = alt ? alt.replace(/[/\\?%*:|"<>]/g, '_') : 'image';
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
        } catch {
          // fallback failed
        }
      } finally {
        if (objectUrl) URL.revokeObjectURL(objectUrl);
        setIsDownloading(false);
      }
    },
    [selectedImageUrl, alt, isDownloading],
  );

  const handleTouchStart = useCallback(
    (e: React.TouchEvent) => {
      if (zoomScale > 1 && e.touches.length === 1) {
        didDragRef.current = false;
        setIsDragging(true);
        const touch = e.touches[0];
        dragStartRef.current = {
          x: touch.clientX,
          y: touch.clientY,
          posX: zoomPos.x,
          posY: zoomPos.y,
        };
      }
    },
    [zoomScale, zoomPos],
  );

  const handleTouchMove = useCallback(
    (e: React.TouchEvent) => {
      if (isDragging && zoomScale > 1 && e.touches.length === 1) {
        const touch = e.touches[0];
        const dx = touch.clientX - dragStartRef.current.x;
        const dy = touch.clientY - dragStartRef.current.y;
        if (Math.abs(dx) > 2 || Math.abs(dy) > 2) {
          didDragRef.current = true;
        }
        setZoomPos({
          x: dragStartRef.current.posX + dx,
          y: dragStartRef.current.posY + dy,
        });
      }
    },
    [isDragging, zoomScale],
  );

  const handleTouchEnd = useCallback(() => {
    setTimeout(() => setIsDragging(false), 50);
  }, []);

  const handleImageLoad = useCallback(
    (e: React.SyntheticEvent<HTMLImageElement>) => {
      // Fires again whenever the browser re-picks another `<source>` (e.g. the
      // OS theme flips), so the saved selection tracks the visible resource.
      setSelectedImageUrl(e.currentTarget.currentSrc || imageUrl);
      setIsLoading(false);
      const w = (e.target as HTMLImageElement).naturalWidth;
      const h = (e.target as HTMLImageElement).naturalHeight;
      setNaturalWidth(w);
      setNaturalHeight(h);
      setImageSizeKnown(true);
    },
    [imageUrl],
  );

  const handleImageError = useCallback(() => {
    setHasError(true);
    setIsLoading(false);
  }, []);

  const handleRetry = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setHasError(false);
    setIsLoading(true);
    setImageSizeKnown(false);
  }, []);

  const isSmallImage = imageSizeKnown && naturalWidth > 0 && naturalWidth < 300;

  // Inside a `<picture>` the `<img>` must stay its direct child, so the
  // `<picture>` is rebuilt around the image here while every tool wrapper
  // (skeleton, ring, captions, error state) stays outside of it.
  const renderMedia = (
    className: string,
    style: React.CSSProperties,
    buttonClassName: string,
    overlayNode?: React.ReactNode,
  ) => {
    const image = (
      <img
        ref={imgRef}
        src={imageUrl}
        alt={alt || ''}
        className={className}
        style={style}
        onLoad={handleImageLoad}
        onError={handleImageError}
      />
    );
    const media =
      pictureSources === null ? (
        image
      ) : (
        <picture>
          {pictureSources}
          {image}
        </picture>
      );
    return (
      <button
        ref={triggerRef}
        type="button"
        onClick={handleImageClick}
        aria-label={!alt ? t('markdownRenderer.image-preview') : undefined}
        className={buttonClassName}
      >
        {media}
        {overlayNode}
      </button>
    );
  };

  if (!src) return null;

  if (hasError) {
    return (
      <span className="my-2 px-3 py-2 bg-muted dark:bg-muted/40 rounded border border-border dark:border-border flex items-center gap-2 text-xs">
        <svg
          className="w-4 h-4 text-muted-foreground dark:text-muted-foreground shrink-0"
          fill="none"
          stroke="currentColor"
          viewBox="0 0 24 24"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z"
          />
        </svg>
        <span className="text-muted-foreground dark:text-muted-foreground">
          {t('markdownRenderer.image-failed')}
        </span>
        {alt && (
          <span className="text-muted-foreground dark:text-muted-foreground/70 truncate max-w-[120px]">
            {alt}
          </span>
        )}
        <Button
          variant="ghost"
          onClick={handleRetry}
          className="ml-auto px-2 py-0.5 text-xs text-primary hover:text-primary/80 transition-colors shrink-0"
        >
          {t('markdownRenderer.retry')}
        </Button>
      </span>
    );
  }

  return (
    <>
      {isSmallImage ? (
        <span className="inline-flex items-center my-1">
          {isLoading && (
            <span className="w-20 h-7 bg-muted dark:bg-muted/40 rounded animate-pulse inline-block" />
          )}
          <span className="relative inline-block">
            {renderMedia(
              `
                h-auto rounded
                ${
                  isInsideLink
                    ? 'hover:opacity-80'
                    : 'hover:opacity-80 transition-opacity duration-200 cursor-pointer'
                }
                ${isLoading ? 'opacity-0 absolute' : 'opacity-100'}
                min-h-[16px]
              `,
              {
                maxWidth: `${naturalWidth}px`,
                width: `${naturalWidth}px`,
                objectFit: 'contain',
              },
              'relative inline-flex items-center p-0 border-0 bg-transparent rounded cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
            )}
          </span>
        </span>
      ) : (
        <span className="my-4 flex flex-col items-center group/img">
          {isLoading && (
            <span className="w-full max-w-md h-16 bg-muted dark:bg-card rounded-lg flex items-center justify-center animate-pulse gap-2">
              <svg
                className="w-5 h-5 text-muted-foreground"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={1.5}
                  d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z"
                />
              </svg>
              <span className="text-xs text-muted-foreground dark:text-muted-foreground/70">
                {t('markdownRenderer.loading')}
              </span>
            </span>
          )}

          <span
            className={`relative inline-block rounded-xl shadow-sm hover:shadow-lg transition-shadow duration-300 ${isLoading ? 'hidden' : ''}`}
          >
            {renderMedia(
              `
                h-auto rounded-xl
                ${
                  isInsideLink
                    ? 'hover:brightness-95 transition-[filter] duration-200'
                    : 'hover:brightness-95 transition-[filter] duration-200 cursor-pointer'
                }
              `,
              {
                maxHeight: '65vh',
                maxWidth: '100%',
                width: 'auto',
                objectFit: 'contain',
              },
              'relative block p-0 border-0 bg-transparent rounded-xl cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
              <span className="absolute inset-0 rounded-xl ring-1 ring-inset ring-foreground/5 dark:ring-foreground/10 pointer-events-none" />,
            )}
          </span>

          {!isLoading && !hasError && (
            <span
              data-translate="false"
              className="text-center mt-2 text-xs text-muted-foreground dark:text-muted-foreground opacity-0 group-hover/img:opacity-100 group-focus-within/img:opacity-100 transition-opacity duration-200 flex items-center gap-3"
            >
              <span>
                {isInsideLink
                  ? t('markdownRenderer.click-to-zoom-ctrl-click-to-open-link')
                  : t('markdownRenderer.click-to-zoom')}
              </span>
              {naturalWidth > 0 && <span className="text-muted-foreground">|</span>}
              {naturalWidth > 0 && (
                <span>
                  {naturalWidth} × {naturalHeight}
                </span>
              )}
            </span>
          )}

          {!isLoading &&
            !hasError &&
            isInsideLink &&
            parentLinkHref &&
            isSafeExternalLinkUrl(parentLinkHref) && (
              <a
                data-translate="false"
                href={parentLinkHref}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => e.stopPropagation()}
                className="text-center mt-1 text-xs text-primary dark:text-primary opacity-0 group-hover/img:opacity-100 group-focus-within/img:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:rounded-sm transition-opacity inline-flex items-center justify-center gap-1"
              >
                <svg
                  className="w-3 h-3 shrink-0"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1"
                  />
                </svg>
                <span className="truncate max-w-[200px]" title={parentLinkHref}>
                  {truncateUrl(parentLinkHref)}
                </span>
              </a>
            )}
        </span>
      )}

      <Dialog
        open={isZoomed}
        onOpenChange={(open) => {
          if (!open) {
            closeZoom();
          }
        }}
      >
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay
            data-slot="lightbox-overlay"
            className="fixed inset-0 z-lightbox bg-overlay/90 backdrop-blur-md pointer-events-auto"
          />
          <DialogPrimitive.Content
            ref={setLightboxContentEl}
            data-slot="lightbox-content"
            className="fixed inset-0 z-lightbox flex flex-col items-center justify-center cursor-default select-none outline-none pointer-events-auto"
            onPointerDown={(e) => {
              e.stopPropagation();
            }}
            onClick={(e) => {
              e.stopPropagation();
              if (didDragRef.current) {
                didDragRef.current = false;
                return;
              }
              if (!isDragging) {
                closeZoom();
              }
            }}
            onKeyDown={(e) => {
              if (zoomScale <= 1) return;
              if (e.key === 'ArrowLeft') {
                e.preventDefault();
                panBy(PAN_STEP, 0);
              } else if (e.key === 'ArrowRight') {
                e.preventDefault();
                panBy(-PAN_STEP, 0);
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                panBy(0, PAN_STEP);
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                panBy(0, -PAN_STEP);
              }
            }}
            onCloseAutoFocus={(e) => {
              if (!isViewActiveRef.current) {
                e.preventDefault();
                return;
              }
              if (triggerRef.current) {
                e.preventDefault();
                triggerRef.current.focus();
              }
            }}
          >
            <header
              onClick={(e) => e.stopPropagation()}
              className="absolute top-0 left-0 right-0 z-10 flex items-center justify-between gap-2 px-4 py-3 bg-linear-to-b from-overlay/90 via-overlay/70 to-transparent backdrop-blur-md"
            >
              <div className="flex items-center gap-2 min-w-0 flex-1">
                <ImageIcon
                  className="w-4 h-4 text-overlay-foreground/70 shrink-0"
                  aria-hidden="true"
                />
                <div className="flex items-baseline gap-2 min-w-0 flex-1">
                  {alt ? (
                    <DialogPrimitive.Title className="text-sm font-medium text-overlay-foreground truncate min-w-0">
                      {alt}
                    </DialogPrimitive.Title>
                  ) : (
                    <DialogPrimitive.Title className="sr-only">
                      {t('markdownRenderer.image-preview')}
                    </DialogPrimitive.Title>
                  )}
                  {naturalWidth > 0 && (
                    <span className="text-xs font-mono tabular-nums text-overlay-foreground/60 shrink-0 whitespace-nowrap">
                      {naturalWidth} × {naturalHeight}
                    </span>
                  )}
                </div>
              </div>
              <DialogPrimitive.Close asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-10 w-10 p-0 shrink-0 rounded-lg bg-overlay-foreground/10 border border-overlay-foreground/15 text-overlay-foreground/90 hover:bg-overlay-foreground/20 hover:text-overlay-foreground transition-colors"
                  title={t('markdownRenderer.close-esc')}
                  aria-label={t('markdownRenderer.close-esc')}
                >
                  <X className="w-4 h-4" aria-hidden="true" />
                </Button>
              </DialogPrimitive.Close>
            </header>

            <DialogPrimitive.Description className="sr-only">
              {`${t('markdownRenderer.scroll-to-zoom-drag-to-pan')} · ${t('markdownRenderer.esc-or-click-background-to-close')}`}
            </DialogPrimitive.Description>

            <div
              data-slot="lightbox-stage"
              className="flex items-center justify-center w-full h-full px-4 py-20 overflow-hidden pointer-events-auto"
              onMouseDown={(e) => {
                if (zoomScale > 1) {
                  didDragRef.current = false;
                  setIsDragging(true);
                  dragStartRef.current = {
                    x: e.clientX,
                    y: e.clientY,
                    posX: zoomPos.x,
                    posY: zoomPos.y,
                  };
                }
              }}
              onMouseMove={(e) => {
                if (isDragging && zoomScale > 1) {
                  const dx = e.clientX - dragStartRef.current.x;
                  const dy = e.clientY - dragStartRef.current.y;
                  if (Math.abs(dx) > 2 || Math.abs(dy) > 2) {
                    didDragRef.current = true;
                  }
                  setZoomPos({
                    x: dragStartRef.current.posX + dx,
                    y: dragStartRef.current.posY + dy,
                  });
                }
              }}
              onMouseUp={() => {
                setTimeout(() => setIsDragging(false), 50);
              }}
              onMouseLeave={() => {
                setIsDragging(false);
              }}
              onTouchStart={handleTouchStart}
              onTouchMove={handleTouchMove}
              onTouchEnd={handleTouchEnd}
            >
              <img
                src={selectedImageUrl}
                alt={alt || ''}
                className="max-w-[90vw] max-h-[calc(100vh-10rem)] object-contain rounded-lg shadow-2xl transition-transform duration-100"
                style={{
                  transform: `scale(${zoomScale}) translate(${zoomPos.x / zoomScale}px, ${zoomPos.y / zoomScale}px)`,
                  cursor: zoomScale > 1 ? (isDragging ? 'grabbing' : 'grab') : 'default',
                }}
                onClick={(e) => e.stopPropagation()}
                draggable={false}
              />
            </div>

            <div className="absolute bottom-0 left-0 right-0 z-10 flex flex-col items-center gap-2 px-4 pb-5 pointer-events-none">
              <div
                role="toolbar"
                aria-label={t('markdownRenderer.image-preview')}
                onClick={(e) => e.stopPropagation()}
                className="pointer-events-auto flex items-center gap-1 sm:gap-1.5 px-2 py-1.5 rounded-full bg-overlay/80 backdrop-blur-md border border-overlay-foreground/15 shadow-elev-3 max-w-full"
              >
                {isInsideLink && parentLinkHref && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (isSafeExternalLinkUrl(parentLinkHref)) {
                        window.open(parentLinkHref, '_blank', 'noopener,noreferrer');
                      }
                    }}
                    className="h-10 w-10 p-0 shrink-0 rounded-full text-overlay-foreground/80 hover:bg-overlay-foreground/15 hover:text-overlay-foreground transition-colors"
                    title={t('markdownRenderer.open-link')}
                    aria-label={t('markdownRenderer.open-link')}
                  >
                    <ExternalLink className="w-4 h-4" aria-hidden="true" />
                  </Button>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleDownload(e);
                  }}
                  disabled={isDownloading}
                  className="h-10 w-10 p-0 shrink-0 rounded-full text-overlay-foreground/80 hover:bg-overlay-foreground/15 hover:text-overlay-foreground transition-colors"
                  title={t('markdownRenderer.download-image')}
                  aria-label={t('markdownRenderer.download-image')}
                >
                  <Download
                    className={`w-4 h-4 ${isDownloading ? 'animate-bounce' : ''}`}
                    aria-hidden="true"
                  />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={(e) => {
                    e.stopPropagation();
                    applyZoomScale(zoomScaleRef.current + 0.5);
                  }}
                  className="h-10 w-10 p-0 shrink-0 rounded-full text-overlay-foreground/80 hover:bg-overlay-foreground/15 hover:text-overlay-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring transition-colors"
                  title={t('markdownRenderer.zoom-in')}
                  aria-label={t('markdownRenderer.zoom-in')}
                >
                  <ZoomIn className="w-4 h-4" aria-hidden="true" />
                </Button>
                <span className="px-2.5 py-1 rounded-full bg-overlay-foreground/10 border border-overlay-foreground/15 font-mono text-xs tabular-nums text-overlay-foreground select-none min-w-[3.25rem] text-center">
                  {Math.round(zoomScale * 100)}%
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={(e) => {
                    e.stopPropagation();
                    applyZoomScale(zoomScaleRef.current - 0.5);
                  }}
                  className="h-10 w-10 p-0 shrink-0 rounded-full text-overlay-foreground/80 hover:bg-overlay-foreground/15 hover:text-overlay-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring transition-colors"
                  title={t('markdownRenderer.zoom-out')}
                  aria-label={t('markdownRenderer.zoom-out')}
                >
                  <ZoomOut className="w-4 h-4" aria-hidden="true" />
                </Button>
                {zoomScale > 1 && (
                  <>
                    <div
                      aria-hidden="true"
                      className="w-px h-5 bg-overlay-foreground/20 mx-0.5 shrink-0"
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      onClick={(e) => {
                        e.stopPropagation();
                        panBy(PAN_STEP, 0);
                      }}
                      className="h-10 w-10 p-0 shrink-0 rounded-full text-overlay-foreground/80 hover:bg-overlay-foreground/15 hover:text-overlay-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring transition-colors"
                      title={t('markdownRenderer.pan-left')}
                      aria-label={t('markdownRenderer.pan-left')}
                    >
                      <ArrowLeft className="w-4 h-4" aria-hidden="true" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      onClick={(e) => {
                        e.stopPropagation();
                        panBy(0, PAN_STEP);
                      }}
                      className="h-10 w-10 p-0 shrink-0 rounded-full text-overlay-foreground/80 hover:bg-overlay-foreground/15 hover:text-overlay-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring transition-colors"
                      title={t('markdownRenderer.pan-up')}
                      aria-label={t('markdownRenderer.pan-up')}
                    >
                      <ArrowUp className="w-4 h-4" aria-hidden="true" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      onClick={(e) => {
                        e.stopPropagation();
                        panBy(0, -PAN_STEP);
                      }}
                      className="h-10 w-10 p-0 shrink-0 rounded-full text-overlay-foreground/80 hover:bg-overlay-foreground/15 hover:text-overlay-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring transition-colors"
                      title={t('markdownRenderer.pan-down')}
                      aria-label={t('markdownRenderer.pan-down')}
                    >
                      <ArrowDown className="w-4 h-4" aria-hidden="true" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      onClick={(e) => {
                        e.stopPropagation();
                        panBy(-PAN_STEP, 0);
                      }}
                      className="h-10 w-10 p-0 shrink-0 rounded-full text-overlay-foreground/80 hover:bg-overlay-foreground/15 hover:text-overlay-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring transition-colors"
                      title={t('markdownRenderer.pan-right')}
                      aria-label={t('markdownRenderer.pan-right')}
                    >
                      <ArrowRight className="w-4 h-4" aria-hidden="true" />
                    </Button>
                    <div
                      aria-hidden="true"
                      className="w-px h-5 bg-overlay-foreground/20 mx-0.5 shrink-0"
                    />
                  </>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={(e) => {
                    e.stopPropagation();
                    applyZoomScale(1);
                  }}
                  className="h-10 w-10 p-0 shrink-0 rounded-full text-overlay-foreground/80 hover:bg-overlay-foreground/15 hover:text-overlay-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring transition-colors"
                  title={t('markdownRenderer.reset')}
                  aria-label={t('markdownRenderer.reset')}
                >
                  <RotateCcw className="w-4 h-4" aria-hidden="true" />
                </Button>
              </div>
              <div className="hidden sm:flex items-center gap-3 text-overlay-foreground/50 text-xs pointer-events-none">
                <span>{t('markdownRenderer.scroll-to-zoom-drag-to-pan')}</span>
                <span className="text-overlay-foreground/30">|</span>
                <span>{t('markdownRenderer.esc-or-click-background-to-close')}</span>
              </div>
            </div>
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </Dialog>
    </>
  );
};

const extractTextFromChildren = (children: React.ReactNode): string => {
  const inner = (children: React.ReactNode): string => {
    if (typeof children === 'string') return children;
    if (typeof children === 'number') return String(children);
    if (Array.isArray(children)) return children.map(inner).join('');
    if (React.isValidElement(children)) {
      return inner((children.props as { children?: React.ReactNode }).children);
    }
    return '';
  };
  return inner(children).replace(/\s+/g, ' ').trim();
};

const MarkdownRenderer: React.FC<MarkdownRendererProps> = memo(
  ({
    content,
    className = '',
    shouldRender = true,
    enableHtml = false,
    baseUrl,
    headingIds,
    fontSize = 'medium',
    breaks = false,
    renderInlineCode,
  }) => {
    const headingCounterRef = useRef(headingIds?.size ?? 0);
    const headingTextCountMapRef = useRef(new Map<string, number>());

    useEffect(() => {
      headingCounterRef.current = headingIds?.size ?? 0;
      headingTextCountMapRef.current = new Map<string, number>();
    }, [content, headingIds]);

    // Math (KaTeX) support is loaded lazily: render pass 1 without math plugins,
    // then re-render with them once the dynamic imports resolve. react-markdown
    // rebuilds its processor every render, so swapping plugin arrays via state is
    // safe. Arrays are memoized to keep references stable across re-renders.
    const [mathPlugins, setMathPlugins] = useState<MathPlugins | null>(null);

    useEffect(() => {
      if (!MATH_PATTERN.test(content)) return;
      let cancelled = false;
      Promise.all([import('remark-math'), import('rehype-katex'), import('./lazyKatexCss')])
        .then(([remarkMath, rehypeKatex]) => {
          if (!cancelled) {
            setMathPlugins({ remark: remarkMath.default, rehype: rehypeKatex.default });
          }
        })
        .catch((error) => console.warn('Failed to load math support:', error));
      return () => {
        cancelled = true;
      };
    }, [content]);

    const remarkPlugins = useMemo(
      () => [
        ...BASE_REMARK_PLUGINS,
        ...(breaks ? [remarkBreaks] : []),
        ...(mathPlugins ? [mathPlugins.remark] : []),
      ],
      [breaks, mathPlugins],
    );

    const rehypePlugins = useMemo<PluggableList>(() => {
      if (!enableHtml) {
        return mathPlugins ? [mathPlugins.rehype] : REHYPE_PLUGINS_NO_HTML;
      }
      return [
        rehypeRaw,
        [rehypeSanitize, githubMarkdownSchema],
        ...(mathPlugins ? [mathPlugins.rehype] : []),
      ];
    }, [enableHtml, mathPlugins]);

    const fontSizePx = fontSize === 'small' ? '14px' : fontSize === 'large' ? '18px' : '16px';

    const getHeadingId = useCallback(
      (children: React.ReactNode): string | undefined => {
        if (headingIds && headingIds.size > 0) {
          const text = extractTextFromChildren(children);
          const count = headingTextCountMapRef.current.get(text) || 0;
          const mapKey = count === 0 ? text : `${text}__${count}`;
          headingTextCountMapRef.current.set(text, count + 1);
          const id = headingIds.get(mapKey);
          if (id) return id;
        }
        return `heading-extra-${headingCounterRef.current++}`;
      },
      [headingIds],
    );

    // Element cosmetics come from .markdown-body (github-markdown-css); the
    // overrides below only carry behaviour (heading-id handshake, code blocks,
    // images, links, read-only checkboxes).
    const markdownComponents: Components = useMemo(() => {
      // `<picture>` sources bypass the `img` override, so resolve their `srcset`
      // here — otherwise theme-aware README images 404 against the app origin.
      const PictureSource: React.FC<React.ComponentPropsWithoutRef<'source'> & ExtraProps> = ({
        srcSet,
        ...props
      }) => <source {...stripAstNode(props)} srcSet={resolveSrcSet(srcSet, baseUrl)} />;
      const isPictureSource = (node: React.ReactNode): boolean =>
        React.isValidElement(node) && node.type === PictureSource;

      return {
        a: (props) => <MarkdownLink {...props} baseUrl={baseUrl} headingIds={headingIds} />,
        img: (props) => <MarkdownImage {...props} baseUrl={baseUrl} />,
        source: PictureSource,
        picture: ({ children, ...props }) => {
          const nodes = React.Children.toArray(children);
          const sources = nodes.filter(isPictureSource);
          const rest = nodes.filter((node) => !isPictureSource(node));
          // No `<img>` to host the sources: keep the author's markup untouched.
          if (rest.length === 0) {
            return <picture {...stripAstNode(props)}>{children}</picture>;
          }
          // `MarkdownImage` rebuilds the `<picture>` around its `<img>` (see
          // PictureSourcesContext) so every image-tool wrapper stays outside of
          // it — browsers ignore `<source>` unless `<img>` is a direct child.
          return <PictureSourcesContext value={sources}>{rest}</PictureSourcesContext>;
        },
        h1: ({ children }) => <h1 id={getHeadingId(children)}>{children}</h1>,
        h2: ({ children }) => <h2 id={getHeadingId(children)}>{children}</h2>,
        h3: ({ children }) => <h3 id={getHeadingId(children)}>{children}</h3>,
        h4: ({ children }) => <h4 id={getHeadingId(children)}>{children}</h4>,
        h5: ({ children }) => <h5 id={getHeadingId(children)}>{children}</h5>,
        h6: ({ children }) => <h6 id={getHeadingId(children)}>{children}</h6>,
        p: (outerProps) => {
          const { className, children, ...domProps } = stripAstNode(outerProps);
          const childArray = React.Children.toArray(children);
          const hasImagesOnly = childArray.every((child) => {
            if (React.isValidElement(child)) {
              if (child.type === MarkdownImage) return true;
              if (child.type === 'img') return true;
            }
            if (typeof child === 'string' && child.trim() === '') return true;
            return false;
          });

          return (
            <p
              {...domProps}
              className={
                hasImagesOnly ? 'flex flex-wrap items-center justify-center gap-3' : className
              }
            >
              {children}
            </p>
          );
        },
        code: ({ className, children, ...props }) => {
          // 检查 props 中是否有 'data-code-block' 标记（由 pre 组件添加）
          const isCodeBlock = 'data-code-block' in props || !!className;
          const isInline = !isCodeBlock;
          const match = /language-(\w+)/.exec(className || '');
          const language = match ? match[1] : '';

          if (isInline) {
            const codeText =
              typeof children === 'string' ? children : extractTextFromChildren(children);
            const rendered = renderInlineCode?.(codeText);
            // 仅 null/undefined 回退默认 <code>，保留回调返回的合法 ReactNode（含 0、''、false）。
            if (rendered !== null && rendered !== undefined) return rendered;
            return <code {...stripAstNode(props)}>{children}</code>;
          }

          const codeText = typeof children === 'string' ? children : String(children);
          if (/^mermaid$/i.test(language)) {
            return <MermaidBlock code={codeText.replace(/\n$/, '')} />;
          }
          return <CodeBlock language={language}>{children}</CodeBlock>;
        },
        pre: ({ children }) => {
          // 给 code 子元素添加标记，表明它是代码块而不是行内代码。
          // react-markdown v10 传给 pre 的是覆写后的 code 组件元素（type 是组件
          // 函数而非 'code' 字符串），因此用 hast node 的 tagName 识别 code 子元素。
          const nodes = React.Children.toArray(children);
          const onlyChild = nodes.length === 1 ? nodes[0] : null;
          const isCodeChild =
            React.isValidElement(onlyChild) &&
            (onlyChild.type === 'code' ||
              (onlyChild.props as { node?: { tagName?: string } }).node?.tagName === 'code');
          if (onlyChild && isCodeChild) {
            type CodeBlockMarkerProps = React.ComponentPropsWithoutRef<'code'> & {
              'data-code-block'?: boolean;
            };
            return (
              <>
                {React.cloneElement(onlyChild as React.ReactElement<CodeBlockMarkerProps>, {
                  'data-code-block': true,
                })}
              </>
            );
          }
          // 对于非 code 子元素（如 ASCII 字符画），保留 pre 标签
          return <pre>{children}</pre>;
        },
        table: (outerProps) => {
          // 宽表格（模型常输出多列对比表）在窄容器内横向滚动，而不是撑破布局或被截断。
          const domProps = stripAstNode(outerProps);
          return (
            <div className="markdown-table-scroll">
              <table {...domProps} />
            </div>
          );
        },
        input: (props) => {
          if (props.type === 'checkbox') {
            return <input {...stripAstNode(props)} readOnly />;
          }
          return <Input {...props} />;
        },
      };
    }, [baseUrl, headingIds, getHeadingId, renderInlineCode]);

    const t = useT('app');

    if (!shouldRender) {
      return <DocumentSkeleton label={t('appShell.loading')} compact />;
    }

    return (
      <div className={`markdown-body max-w-none ${className}`} style={{ fontSize: fontSizePx }}>
        <ReactMarkdown
          remarkPlugins={remarkPlugins}
          rehypePlugins={rehypePlugins}
          components={markdownComponents}
        >
          {content}
        </ReactMarkdown>
      </div>
    );
  },
);

MarkdownRenderer.displayName = 'MarkdownRenderer';

export default MarkdownRenderer;
