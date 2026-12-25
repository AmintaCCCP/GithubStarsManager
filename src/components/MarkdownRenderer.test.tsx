import { useState } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import MarkdownRenderer, { MATH_PATTERN } from '../components/MarkdownRenderer';
import { Dialog, DialogContent, DialogTitle } from '../components/ui/dialog';
import { Sheet, SheetContent, SheetTitle } from '../components/ui/sheet';
import { KeepAliveViewActiveContext } from '../hooks/useKeepAliveViewActive';

vi.mock('../store/useAppStore', () => ({
  useAppStore: vi.fn((selector) => {
    const state = {
      language: 'zh',
      theme: 'dark',
      githubToken: null,
      setReadmeModalOpen: vi.fn(),
    };
    return selector ? selector(state) : state;
  }),
}));

vi.mock('mermaid', () => ({
  default: {
    initialize: vi.fn(),
    parse: vi.fn().mockResolvedValue(true),
    render: vi.fn().mockResolvedValue({ svg: '<svg>diagram</svg>' }),
  },
}));

// 统计数学插件加载器被动态 import 的次数（passthrough mock，不改变真实行为）：
// 普通文档用例断言计数保持为 0，覆盖「effect 绕过 MATH_PATTERN 门控直接发起加载」的回归。
const mathLoaderCalls = vi.hoisted(() => ({ remark: 0, rehype: 0 }));
vi.mock('remark-math', async (importOriginal) => {
  mathLoaderCalls.remark += 1;
  return importOriginal();
});
vi.mock('rehype-katex', async (importOriginal) => {
  mathLoaderCalls.rehype += 1;
  return importOriginal();
});

describe('MarkdownRenderer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('Basic Rendering', () => {
    it('should render plain text', () => {
      render(<MarkdownRenderer content="Hello World" />);
      expect(screen.getByText('Hello World')).toBeInTheDocument();
    });

    it('should render headings with correct hierarchy', () => {
      const { container } = render(<MarkdownRenderer content="# Heading 1" />);
      expect(container.querySelector('h1')).toHaveTextContent('Heading 1');
    });

    it('should render h4-h6 headings', () => {
      const { container } = render(<MarkdownRenderer content="#### Heading 4" />);
      expect(container.querySelector('h4')).toHaveTextContent('Heading 4');
    });

    it('should render bold text', () => {
      const { container } = render(<MarkdownRenderer content="**bold text**" />);
      expect(container.querySelector('strong')).toHaveTextContent('bold text');
    });

    it('should render italic text', () => {
      const { container } = render(<MarkdownRenderer content="*italic text*" />);
      expect(container.querySelector('em')).toHaveTextContent('italic text');
    });

    it('should render inline code', () => {
      const { container } = render(<MarkdownRenderer content="`inline code`" />);
      const code = container.querySelector('code');
      expect(code).toHaveTextContent('inline code');
      expect(code).not.toHaveClass('language-');
    });

    it('should render code blocks with language', () => {
      const { container } = render(
        <MarkdownRenderer content={'```javascript\nconsole.log("hello");\n```'} />,
      );
      expect(container.querySelector('.language-javascript')).toBeInTheDocument();
    });

    it('should trim leading and trailing blank lines from code blocks', () => {
      // 模型输出的围栏块常带首尾空行；不裁剪时代码块内部会出现大段空白。
      const { container } = render(<MarkdownRenderer content={'```\n\nconst a = 1;\n\n\n```'} />);
      const code = container.querySelector('pre code');
      expect(code).not.toBeNull();
      expect(code!.textContent).toBe('const a = 1;');
    });

    it('should keep interior blank lines inside code blocks', () => {
      const { container } = render(
        <MarkdownRenderer content={'```\nconst a = 1;\n\nconst b = 2;\n```'} />,
      );
      const code = container.querySelector('pre code');
      expect(code!.textContent).toBe('const a = 1;\n\nconst b = 2;');
    });

    it('should render unordered lists', () => {
      const { container } = render(<MarkdownRenderer content="- Item 1" />);
      expect(container.querySelector('ul')).toBeInTheDocument();
      expect(container.querySelector('li')).toBeInTheDocument();
    });

    it('should render ordered lists', () => {
      const { container } = render(<MarkdownRenderer content="1. Item 1" />);
      expect(container.querySelector('ol')).toBeInTheDocument();
      expect(container.querySelector('li')).toBeInTheDocument();
    });

    it('should render blockquotes', () => {
      const { container } = render(<MarkdownRenderer content="> quoted text" />);
      expect(container.querySelector('blockquote')).toHaveTextContent('quoted text');
    });

    it('should render horizontal rule', () => {
      const { container } = render(<MarkdownRenderer content="---" />);
      expect(container.querySelector('hr')).toBeInTheDocument();
    });

    it('should render tables', () => {
      const content = `| Header 1 | Header 2 |
|----------|----------|
| Cell 1   | Cell 2   |`;
      const { container } = render(<MarkdownRenderer content={content} />);
      expect(container.querySelector('table')).toBeInTheDocument();
      expect(container.querySelector('thead')).toBeInTheDocument();
      expect(container.querySelector('tbody')).toBeInTheDocument();
    });
  });

  describe('Links', () => {
    it('should render external links with target _blank', () => {
      const { container } = render(
        <MarkdownRenderer content="[External Link](https://example.com)" />,
      );
      const link = container.querySelector('a');
      expect(link).toHaveAttribute('href', 'https://example.com');
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    });

    it('should render mailto links without target _blank', () => {
      const { container } = render(<MarkdownRenderer content="[Email](mailto:test@example.com)" />);
      const link = container.querySelector('a');
      expect(link).toHaveAttribute('href', 'mailto:test@example.com');
      expect(link).not.toHaveAttribute('target', '_blank');
    });

    it('should handle anchor links with headingIds', () => {
      const headingIds = new Map<string, string>();
      headingIds.set('section-1', 'heading-0');

      const { container } = render(
        <MarkdownRenderer content="[Jump to Section](#section-1)" headingIds={headingIds} />,
      );
      const link = container.querySelector('a');
      expect(link).toHaveAttribute('href', '#section-1');
      expect(link).not.toHaveAttribute('target', '_blank');
    });

    it('should resolve relative links with baseUrl', () => {
      const { container } = render(
        <MarkdownRenderer
          content="[Relative Link](./docs/guide.md)"
          baseUrl="https://github.com/user/repo"
        />,
      );
      const link = container.querySelector('a');
      expect(link?.getAttribute('href')).toContain('github.com');
    });

    it('should resolve root-relative links inside the repo, not the github.com host root', () => {
      const { container } = render(
        <MarkdownRenderer
          content="[Contributing](/docs/CONTRIBUTING.md)"
          baseUrl="https://github.com/user/repo"
        />,
      );
      const link = container.querySelector('a');
      expect(link?.getAttribute('href')).toBe(
        'https://github.com/user/repo/blob/HEAD/docs/CONTRIBUTING.md',
      );
    });

    it('should pin protocol-relative links to https instead of inheriting file://', () => {
      const { container } = render(
        <MarkdownRenderer
          content="[CDN Link](//cdn.example.com/docs/guide.md)"
          baseUrl="https://github.com/user/repo"
        />,
      );
      const link = container.querySelector('a');
      expect(link?.getAttribute('href')).toBe('https://cdn.example.com/docs/guide.md');
    });

    it('should not throw when the anchor fragment has malformed percent-escapes', () => {
      const headingIds = new Map<string, string>([['100%-coverage', 'heading-0']]);

      const { container } = render(
        <MarkdownRenderer content="[Coverage](#100%-coverage)" headingIds={headingIds} />,
      );
      const link = container.querySelector('a');
      // The markdown pipeline %-encodes the literal `%`; what reaches the
      // handler is `#100%25-coverage` → decoded back to `100%-coverage`.
      expect(link).toHaveAttribute('href', '#100%25-coverage');
      // `decodeURIComponent('100%-coverage')` raises URIError; the handler must
      // survive it instead of aborting TOC navigation.
      expect(() => fireEvent.click(link as Element)).not.toThrow();
    });

    it('should allow http://localhost, 127.0.0.1, and LAN http:// links', () => {
      const urls = [
        'http://localhost:3000/dashboard',
        'http://127.0.0.1:8080/status',
        'http://192.168.1.10:5244/dav',
      ];
      for (const url of urls) {
        const { container } = render(<MarkdownRenderer content={`[Local Service](${url})`} />);
        const link = container.querySelector('a');
        expect(link).toHaveAttribute('href', url);
        expect(link).toHaveAttribute('target', '_blank');
        expect(link).toHaveAttribute('rel', 'noopener noreferrer');
      }
    });

    it('should allow tel: links without target _blank', () => {
      const { container } = render(
        <MarkdownRenderer content='<a href="tel:+1234567890">Call</a>' enableHtml />,
      );
      // rehype-sanitize strips tel: in raw HTML mode; markdown links still allow tel:
      expect(container.textContent).toContain('Call');
    });

    it('should block file:, irc:, ircs:, xmpp:, smb:, and javascript: links in both markdown and HTML modes', () => {
      const blockedLinks = [
        'file:///etc/passwd',
        'irc://irc.libera.chat/room',
        'ircs://irc.libera.chat/room',
        'xmpp:user@example.com',
        'smb://192.168.1.1/share',
        'javascript:alert(1)',
      ];

      for (const blocked of blockedLinks) {
        const mdRender = render(<MarkdownRenderer content={`[Bad](${blocked})`} />);
        expect(mdRender.container.querySelector('a')).toBeNull();
        expect(mdRender.container.textContent).toContain('Bad');
        mdRender.unmount();

        const htmlRender = render(
          <MarkdownRenderer content={`<a href="${blocked}">BadHtml</a>`} enableHtml />,
        );
        const anchor = htmlRender.container.querySelector('a');
        expect(anchor?.getAttribute('href') ?? null).toBeNull();
        htmlRender.unmount();
      }
    });

    it('should neutralize relative links when baseUrl is missing or uses file://', () => {
      const noBase = render(<MarkdownRenderer content="[Secret](./local-file.txt)" />);
      expect(noBase.container.querySelector('a')).toBeNull();
      expect(noBase.container.textContent).toContain('Secret');
      noBase.unmount();

      const fileBase = render(
        <MarkdownRenderer
          content="[Secret](./local-file.txt)"
          baseUrl="file:///app/dist/index.html"
        />,
      );
      expect(fileBase.container.querySelector('a')).toBeNull();
      expect(fileBase.container.textContent).toContain('Secret');
      fileBase.unmount();
    });

    it('should resolve relative links against a non-GitHub http(s) baseUrl', () => {
      const httpsBase = render(
        <MarkdownRenderer
          content="[Guide](./docs/guide.md)"
          baseUrl="https://docs.example.com/v1/intro.html"
        />,
      );
      expect(httpsBase.container.querySelector('a')).toHaveAttribute(
        'href',
        'https://docs.example.com/v1/docs/guide.md',
      );
      httpsBase.unmount();

      const localBase = render(
        <MarkdownRenderer content="[API](./api/v1)" baseUrl="http://localhost:8080/app/" />,
      );
      expect(localBase.container.querySelector('a')).toHaveAttribute(
        'href',
        'http://localhost:8080/app/api/v1',
      );
      localBase.unmount();
    });

    it('should guard window.open on linked images to allow only http(s) URLs', () => {
      const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
      try {
        const localLinked = render(
          <MarkdownRenderer content="[![Local](https://example.com/a.png)](http://localhost:3000/demo)" />,
        );
        const localImg = localLinked.container.querySelector('img') as HTMLImageElement;
        fireEvent.click(localImg, { ctrlKey: true });
        expect(openSpy).toHaveBeenCalledWith(
          'http://localhost:3000/demo',
          '_blank',
          'noopener,noreferrer',
        );
        localLinked.unmount();

        openSpy.mockClear();
        const hashLinked = render(
          <MarkdownRenderer content="[![Anchor](https://example.com/b.png)](#section-1)" />,
        );
        const hashImg = hashLinked.container.querySelector('img') as HTMLImageElement;
        fireEvent.click(hashImg, { ctrlKey: true });
        expect(openSpy).not.toHaveBeenCalled();
        hashLinked.unmount();
      } finally {
        openSpy.mockRestore();
      }
    });
  });

  describe('Images', () => {
    it('should render images', () => {
      const { container } = render(
        <MarkdownRenderer content="![Alt text](https://example.com/image.png)" />,
      );
      const img = container.querySelector('img');
      expect(img).toHaveAttribute('src', 'https://example.com/image.png');
      expect(img).toHaveAttribute('alt', 'Alt text');
    });

    it('should resolve relative image URLs with baseUrl', () => {
      const { container } = render(
        <MarkdownRenderer
          content="![Image](./images/logo.png)"
          baseUrl="https://github.com/user/repo"
        />,
      );
      const img = container.querySelector('img');
      expect(img?.getAttribute('src')).toContain('github.com');
    });

    it('should normalize an issue-page baseUrl to the repo root', () => {
      // WeeklyIssueModal hands over `issue.html_url`; resolving against it
      // produced `…/issues/123/raw/HEAD/…` 404s, so it must reduce to the
      // repository root first.
      const { container } = render(
        <MarkdownRenderer
          content="![Image](docs/images/hero.svg)"
          baseUrl="https://github.com/user/repo/issues/123"
        />,
      );
      const img = container.querySelector('img');
      expect(img?.getAttribute('src')).toBe(
        'https://github.com/user/repo/raw/HEAD/docs/images/hero.svg',
      );
    });

    it('should resolve root-relative image URLs inside the repo, not the github.com host root', () => {
      const { container } = render(
        <MarkdownRenderer
          content="![Image](/docs/images/hero-dark.svg)"
          baseUrl="https://github.com/user/repo"
        />,
      );
      const img = container.querySelector('img');
      expect(img?.getAttribute('src')).toBe(
        'https://github.com/user/repo/raw/HEAD/docs/images/hero-dark.svg',
      );
    });

    it('should keep relative image URLs untouched for a non-GitHub baseUrl', () => {
      // Tweet / Telegram page URLs have no derivable repo root; rewriting
      // against them would only produce a different 404, so the URL is left
      // as authored.
      const { container } = render(
        <MarkdownRenderer
          content="![Image](docs/images/hero.svg)"
          baseUrl="https://x.com/someone/status/123"
        />,
      );
      const img = container.querySelector('img');
      expect(img?.getAttribute('src')).toBe('docs/images/hero.svg');
    });

    it('should resolve relative <picture> source srcset URLs with baseUrl', () => {
      const { container } = render(
        <MarkdownRenderer
          enableHtml
          baseUrl="https://github.com/user/repo"
          content={
            '<picture>' +
            '<source media="(prefers-color-scheme: dark)" srcset="docs/images/readme/hero-dark.svg 1x, docs/images/readme/hero-dark@2x.svg 2x">' +
            '<img src="docs/images/readme/hero.svg" alt="hero">' +
            '</picture>'
          }
        />,
      );

      const source = container.querySelector('source');
      const srcSet = source?.getAttribute('srcset') ?? '';
      expect(srcSet).toContain(
        'https://github.com/user/repo/raw/HEAD/docs/images/readme/hero-dark.svg 1x',
      );
      expect(srcSet).toContain(
        'https://github.com/user/repo/raw/HEAD/docs/images/readme/hero-dark@2x.svg 2x',
      );
      // The dark-mode candidate must not stay relative — Electron serves the UI
      // from file://, so a relative srcset 404s as file:///.../dist/<asset>.
      expect(srcSet).not.toContain('srcset="docs/');
    });

    it('should pin protocol-relative image URLs to https under baseUrl', () => {
      const { container } = render(
        <MarkdownRenderer
          content="![CDN](//cdn.example.com/images/logo.png)"
          baseUrl="https://github.com/user/repo"
        />,
      );
      const img = container.querySelector('img');
      expect(img?.getAttribute('src')).toBe('https://cdn.example.com/images/logo.png');
    });

    it('should drop unsafe srcset schemes instead of forwarding them to the DOM', () => {
      const { container } = render(
        <MarkdownRenderer
          enableHtml
          baseUrl="https://github.com/user/repo"
          content={
            '<picture>' +
            '<source srcset="javascript:alert(1) 1x, docs/images/hero.svg 1x">' +
            '<img src="docs/images/hero.svg" alt="hero">' +
            '</picture>'
          }
        />,
      );

      const srcSet = container.querySelector('source')?.getAttribute('srcset') ?? '';
      expect(srcSet).not.toContain('javascript:');
      expect(srcSet).toContain('https://github.com/user/repo/raw/HEAD/docs/images/hero.svg 1x');
    });

    it('should preserve the theme MIME hint on sanitized picture sources', () => {
      const { container } = render(
        <MarkdownRenderer
          enableHtml
          baseUrl="https://github.com/user/repo"
          content={
            '<picture>' +
            '<source type="image/avif" srcset="docs/images/hero.avif">' +
            '<img src="docs/images/hero.png" alt="hero">' +
            '</picture>'
          }
        />,
      );

      expect(container.querySelector('source')).toHaveAttribute('type', 'image/avif');
    });

    it('should keep <img> a direct child of <picture> with the image tools outside', () => {
      const { container } = render(
        <MarkdownRenderer
          enableHtml
          baseUrl="https://github.com/user/repo"
          content={
            '<picture>' +
            '<source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-dark.svg">' +
            '<img src="docs/images/hero.svg" alt="hero">' +
            '</picture>'
          }
        />,
      );

      // Browsers only read <source> when <img> is its direct child, so no
      // wrapper (skeleton, ring, captions…) may sit between them.
      expect(container.querySelector('picture > source')).toBeInTheDocument();
      expect(container.querySelector('picture > img')).toBeInTheDocument();
      expect(container.querySelector('picture > span')).toBeNull();
      // The image tools themselves are hoisted outside the <picture>.
      const picture = container.querySelector('picture');
      expect(picture?.parentElement).not.toBeNull();
      expect(picture?.parentElement?.querySelector('span')).toBeInTheDocument();
    });

    it('should not split srcset candidates on commas inside URLs', () => {
      const { container } = render(
        <MarkdownRenderer
          enableHtml
          baseUrl="https://github.com/user/repo"
          content={
            '<picture>' +
            '<source srcset="https://cdn.example.com/w_800,q_auto/hero.jpg 1x, docs/images/hero@2x.jpg 2x">' +
            '<img src="docs/images/hero.jpg" alt="hero">' +
            '</picture>'
          }
        />,
      );

      const srcSet = container.querySelector('source')?.getAttribute('srcset') ?? '';
      // The CDN URL keeps its own commas; only the relative candidate is rewritten.
      expect(srcSet).toBe(
        'https://cdn.example.com/w_800,q_auto/hero.jpg 1x, ' +
          'https://github.com/user/repo/raw/HEAD/docs/images/hero@2x.jpg 2x',
      );
    });

    it('should filter srcset schemes even without a baseUrl', () => {
      const { container } = render(
        <MarkdownRenderer
          enableHtml
          content={
            '<picture>' +
            '<source srcset="//cdn.example.com/hero.webp 1x, data:image/png;base64,AAAA 1x, docs/images/hero.png 2x">' +
            '<img src="hero.png" alt="hero">' +
            '</picture>'
          }
        />,
      );

      const srcSet = container.querySelector('source')?.getAttribute('srcset') ?? '';
      // Protocol-relative candidates become https, unsafe schemes are dropped,
      // and unresolvable relative candidates stay as authored (like img[src]).
      expect(srcSet).toBe('https://cdn.example.com/hero.webp 1x, docs/images/hero.png 2x');
    });

    it('should zoom and download the source the browser actually selected', async () => {
      const selectedSrc = 'https://cdn.example.com/hero-dark.svg';
      const { container } = render(
        <MarkdownRenderer
          enableHtml
          baseUrl="https://github.com/user/repo"
          content={
            '<picture>' +
            `<source srcset="${selectedSrc}">` +
            '<img src="docs/images/hero.svg" alt="hero">' +
            '</picture>'
          }
        />,
      );

      const img = container.querySelector('img') as HTMLImageElement;
      // jsdom never runs <picture> selection: emulate the browser picking the
      // dark <source> instead of the relative <img> fallback.
      Object.defineProperty(img, 'currentSrc', { configurable: true, value: selectedSrc });
      fireEvent.load(img);

      fireEvent.click(img);
      const overlay = document.querySelector('[data-slot="lightbox-content"]');
      expect(overlay).not.toBeNull();
      expect(overlay).toHaveClass('z-lightbox');
      // The zoom preview must show what the user is looking at, not the fallback.
      expect(overlay?.querySelector('img')).toHaveAttribute('src', selectedSrc);

      const fetchMock = vi.fn().mockResolvedValue({ blob: async () => new Blob(['x']) });
      vi.stubGlobal('fetch', fetchMock);
      // jsdom has neither URL.createObjectURL nor hyperlink navigation: swallow
      // the anchor click so only the fetched URL matters here.
      const anchorClick = vi
        .spyOn(HTMLAnchorElement.prototype, 'click')
        .mockImplementation(() => undefined);
      try {
        const downloadButton = overlay?.querySelector(
          'button[title="下载图片"]',
        ) as HTMLButtonElement;
        expect(downloadButton).toBeInTheDocument();

        fireEvent.click(downloadButton);
        await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(selectedSrc));
      } finally {
        anchorClick.mockRestore();
        vi.unstubAllGlobals();
      }
    });

    it('should fall back to the authored image URL when no source was selected', () => {
      const { container } = render(
        <MarkdownRenderer
          enableHtml
          baseUrl="https://github.com/user/repo"
          content={
            '<picture>' +
            '<source srcset="https://cdn.example.com/hero-dark.svg">' +
            '<img src="docs/images/hero.svg" alt="hero">' +
            '</picture>'
          }
        />,
      );

      // jsdom reports an empty currentSrc, so the load keeps the fallback URL.
      const img = container.querySelector('img') as HTMLImageElement;
      fireEvent.load(img);

      fireEvent.click(img);
      const overlay = document.querySelector('[data-slot="lightbox-content"]');
      expect(overlay).not.toBeNull();
      expect(overlay).toHaveClass('z-lightbox');
      expect(overlay?.querySelector('img')).toHaveAttribute(
        'src',
        'https://github.com/user/repo/raw/HEAD/docs/images/hero.svg',
      );
    });
  });

  describe('Image Lightbox (Nested Radix Dialog)', () => {
    it('uses z-lightbox with pointer-events-auto and no z-[99999] when opened inside a host Dialog', () => {
      function DialogHost() {
        const [open, setOpen] = useState(true);
        return (
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogContent>
              <DialogTitle>README Host</DialogTitle>
              <MarkdownRenderer content="![Architecture diagram](https://example.com/arch.png)" />
            </DialogContent>
          </Dialog>
        );
      }

      render(<DialogHost />);
      const triggerImg = screen.getByAltText('Architecture diagram');
      fireEvent.click(triggerImg);

      const lightboxOverlay = document.querySelector('[data-slot="lightbox-overlay"]');
      const lightboxContent = document.querySelector('[data-slot="lightbox-content"]');
      const lightboxStage = document.querySelector('[data-slot="lightbox-stage"]');

      expect(lightboxOverlay).toBeInTheDocument();
      expect(lightboxContent).toBeInTheDocument();
      expect(lightboxStage).toBeInTheDocument();

      expect(lightboxOverlay).toHaveClass('z-lightbox', 'pointer-events-auto');
      expect(lightboxContent).toHaveClass('z-lightbox', 'pointer-events-auto');
      expect(lightboxStage).toHaveClass('pointer-events-auto');
      expect(document.querySelector('[class*="z-[99999]"]')).toBeNull();
      expect(screen.getByRole('heading', { name: 'Architecture diagram' })).toBeInTheDocument();
    });

    it('isolates Escape to close only the lightbox inside a host Dialog and restores focus to the trigger image', async () => {
      const user = userEvent.setup();
      function DialogHost() {
        const [open, setOpen] = useState(true);
        return (
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogContent>
              <DialogTitle>README Host</DialogTitle>
              <MarkdownRenderer content="![System diagram](https://example.com/diagram.png)" />
            </DialogContent>
          </Dialog>
        );
      }

      render(<DialogHost />);
      const triggerImg = screen.getByAltText('System diagram');
      const triggerButton = triggerImg.closest('button') as HTMLButtonElement;
      expect(triggerButton).not.toBeNull();
      await user.click(triggerButton);

      expect(document.querySelector('[data-slot="lightbox-content"]')).toBeInTheDocument();

      await user.keyboard('{Escape}');

      await waitFor(() => {
        expect(document.querySelector('[data-slot="lightbox-content"]')).not.toBeInTheDocument();
      });
      // Host dialog must remain open
      expect(screen.getByText('README Host')).toBeInTheDocument();
      // Focus must return to the trigger button
      expect(document.activeElement).toBe(triggerButton);
    });

    it('closes only the lightbox on backdrop click inside a host Dialog', async () => {
      const user = userEvent.setup();
      function DialogHost() {
        const [open, setOpen] = useState(true);
        return (
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogContent>
              <DialogTitle>README Host</DialogTitle>
              <MarkdownRenderer content="![System diagram](https://example.com/diagram.png)" />
            </DialogContent>
          </Dialog>
        );
      }

      render(<DialogHost />);
      const triggerImg = screen.getByAltText('System diagram');
      await user.click(triggerImg);

      const stage = document.querySelector('[data-slot="lightbox-stage"]') as HTMLElement;
      expect(stage).toBeInTheDocument();
      await user.click(stage);

      await waitFor(() => {
        expect(document.querySelector('[data-slot="lightbox-content"]')).not.toBeInTheDocument();
      });
      expect(screen.getByText('README Host')).toBeInTheDocument();
    });

    it('isolates Escape and backdrop dismissal inside a host Sheet', async () => {
      const user = userEvent.setup();
      function SheetHost() {
        const [open, setOpen] = useState(true);
        return (
          <Sheet open={open} onOpenChange={setOpen}>
            <SheetContent>
              <SheetTitle>Release Notes Sheet</SheetTitle>
              <MarkdownRenderer content="![Release screenshot](https://example.com/release.png)" />
            </SheetContent>
          </Sheet>
        );
      }

      render(<SheetHost />);
      const triggerImg = screen.getByAltText('Release screenshot');
      const triggerButton = triggerImg.closest('button') as HTMLButtonElement;
      expect(triggerButton).not.toBeNull();
      await user.click(triggerButton);

      expect(document.querySelector('[data-slot="lightbox-content"]')).toBeInTheDocument();

      // Escape closes only the lightbox
      await user.keyboard('{Escape}');
      await waitFor(() => {
        expect(document.querySelector('[data-slot="lightbox-content"]')).not.toBeInTheDocument();
      });
      expect(screen.getByText('Release Notes Sheet')).toBeInTheDocument();
      expect(document.activeElement).toBe(triggerButton);

      // Re-open and verify backdrop click closes only the lightbox
      await user.click(triggerButton);
      const stage = document.querySelector('[data-slot="lightbox-stage"]') as HTMLElement;
      await user.click(stage);
      await waitFor(() => {
        expect(document.querySelector('[data-slot="lightbox-content"]')).not.toBeInTheDocument();
      });
      expect(screen.getByText('Release Notes Sheet')).toBeInTheDocument();
    });

    it('supports wheel zoom, button zoom, drag-to-pan, and resets to 1:1 on close', () => {
      render(<MarkdownRenderer content="![Zoomable](https://example.com/zoom.png)" />);
      const triggerImg = screen.getByAltText('Zoomable');
      fireEvent.click(triggerImg);

      const content = document.querySelector('[data-slot="lightbox-content"]') as HTMLElement;
      const stage = document.querySelector('[data-slot="lightbox-stage"]') as HTMLElement;
      expect(content).toHaveTextContent('100%');

      // Scroll-wheel zoom in
      fireEvent.wheel(content, { deltaY: -100 });
      expect(content).toHaveTextContent('115%');

      // Zoom in button (+50%)
      fireEvent.click(screen.getByRole('button', { name: '放大' }));
      expect(content).toHaveTextContent('165%');

      // Drag to pan while zoomed in
      fireEvent.mouseDown(stage, { clientX: 100, clientY: 100 });
      fireEvent.mouseMove(stage, { clientX: 150, clientY: 130 });
      fireEvent.mouseUp(stage);

      const previewImg = stage.querySelector('img') as HTMLImageElement;
      expect(previewImg.style.transform).toContain('translate(');
      expect(previewImg.style.transform).not.toContain('translate(0px, 0px)');

      // Clicking close resets state; re-opening starts at 100% and 0,0
      fireEvent.click(screen.getByRole('button', { name: '关闭 (Esc)' }));
      expect(document.querySelector('[data-slot="lightbox-content"]')).not.toBeInTheDocument();

      fireEvent.click(triggerImg);
      const reopenedContent = document.querySelector(
        '[data-slot="lightbox-content"]',
      ) as HTMLElement;
      const reopenedImg = reopenedContent.querySelector('img') as HTMLImageElement;
      expect(reopenedContent).toHaveTextContent('100%');
      expect(reopenedImg.style.transform).toMatch(/scale\(1\) translate\(0px(?:, 0px)?\)/);
    });

    it('provides an accessible fallback button label and dialog title when alt text is empty', () => {
      const { container } = render(
        <MarkdownRenderer content="![](https://example.com/no-alt.png)" />,
      );
      const triggerImg = container.querySelector('img') as HTMLImageElement;
      expect(triggerImg).not.toHaveAttribute('tabindex');
      const triggerButton = screen.getByRole('button', { name: '图片预览' });
      expect(triggerButton).toContainElement(triggerImg);
      fireEvent.click(triggerButton);

      const dialog = screen.getByRole('dialog');
      expect(dialog).toHaveAccessibleName('图片预览');
    });

    it('renders linked images without nested <a><button>, supports keyboard activation, and exposes a focusable <a> caption', async () => {
      const user = userEvent.setup();
      const { container } = render(
        <MarkdownRenderer content="[![Build status](https://example.com/chart.png)](https://example.com/docs)" />,
      );

      const triggerButton = screen.getByRole('button', { name: 'Build status' });
      expect(triggerButton.closest('a')).toBeNull();

      const img = container.querySelector('img') as HTMLImageElement;
      Object.defineProperty(img, 'naturalWidth', { configurable: true, value: 800 });
      Object.defineProperty(img, 'naturalHeight', { configurable: true, value: 450 });
      fireEvent.load(img);

      // Caption link is a native focusable <a> with aria-hidden icon
      const captionLink = screen.getByRole('link', { name: /example\.com\/docs/ });
      expect(captionLink).toHaveAttribute('href', 'https://example.com/docs');
      expect(captionLink).toHaveAttribute('target', '_blank');
      expect(captionLink).toHaveAttribute('rel', 'noopener noreferrer');
      expect(captionLink.className).toContain('group-focus-within/img:opacity-100');
      expect(captionLink.className).toContain('focus-visible:opacity-100');
      expect(captionLink.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');

      // Keyboard activation on the button opens the lightbox
      triggerButton.focus();
      await user.keyboard('{Enter}');
      expect(document.querySelector('[data-slot="lightbox-content"]')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '打开链接' })).toBeInTheDocument();

      await user.keyboard('{Escape}');
      await waitFor(() => {
        expect(document.querySelector('[data-slot="lightbox-content"]')).not.toBeInTheDocument();
      });
      expect(document.activeElement).toBe(triggerButton);
    });

    it('supports single-pointer pan buttons, arrow-key panning when zoomed, and resets pan when zooming back to <= 100%', () => {
      render(<MarkdownRenderer content="![Pannable diagram](https://example.com/pan.png)" />);
      fireEvent.click(screen.getByRole('button', { name: 'Pannable diagram' }));

      const content = document.querySelector('[data-slot="lightbox-content"]') as HTMLElement;
      const stage = document.querySelector('[data-slot="lightbox-stage"]') as HTMLElement;
      const previewImg = stage.querySelector('img') as HTMLImageElement;

      // Pan buttons are hidden at 100% and arrow keys do not pan
      expect(screen.queryByRole('button', { name: '向左平移' })).not.toBeInTheDocument();
      fireEvent.keyDown(content, { key: 'ArrowRight' });
      expect(previewImg.style.transform).toMatch(/scale\(1\) translate\(0px(?:, 0px)?\)/);

      // Zoom in to 150% -> directional pan buttons appear
      fireEvent.click(screen.getByRole('button', { name: '放大' }));
      expect(content).toHaveTextContent('150%');

      const panRightBtn = screen.getByRole('button', { name: '向右平移' });
      const panDownBtn = screen.getByRole('button', { name: '向下平移' });
      expect(screen.getByRole('button', { name: '向左平移' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '向上平移' })).toBeInTheDocument();

      // Clicking pan buttons updates transform
      fireEvent.click(panRightBtn);
      fireEvent.click(panDownBtn);
      const afterButtonPan = previewImg.style.transform;
      expect(afterButtonPan).not.toContain('translate(0px, 0px)');

      // Arrow keys pan the zoomed image
      fireEvent.keyDown(content, { key: 'ArrowLeft' });
      fireEvent.keyDown(content, { key: 'ArrowUp' });
      expect(previewImg.style.transform).toMatch(/scale\(1\.5\) translate\(0px(?:, 0px)?\)/);

      // Pan again, then zoom out back to 100% -> zoomPos resets to 0,0 and pan buttons hide
      fireEvent.keyDown(content, { key: 'ArrowRight' });
      expect(previewImg.style.transform).not.toContain('translate(0px, 0px)');

      fireEvent.click(screen.getByRole('button', { name: '缩小' }));
      expect(content).toHaveTextContent('100%');
      expect(previewImg.style.transform).toMatch(/scale\(1\) translate\(0px(?:, 0px)?\)/);
      expect(screen.queryByRole('button', { name: '向左平移' })).not.toBeInTheDocument();
    });

    it('suspends the lightbox portal when KeepAliveViewActiveContext becomes false and reopens on return', () => {
      const { rerender } = render(
        <KeepAliveViewActiveContext value={true}>
          <MarkdownRenderer content="![Keep-alive diagram](https://example.com/keep-alive.png)" />
        </KeepAliveViewActiveContext>,
      );

      const triggerImg = screen.getByAltText('Keep-alive diagram');
      fireEvent.click(triggerImg);

      expect(document.querySelector('[data-slot="lightbox-overlay"]')).toBeInTheDocument();
      expect(document.querySelector('[data-slot="lightbox-content"]')).toBeInTheDocument();

      // Switch away to another keep-alive route: portal should unmount without losing zoomed state
      rerender(
        <KeepAliveViewActiveContext value={false}>
          <MarkdownRenderer content="![Keep-alive diagram](https://example.com/keep-alive.png)" />
        </KeepAliveViewActiveContext>,
      );

      expect(document.querySelector('[data-slot="lightbox-overlay"]')).not.toBeInTheDocument();
      expect(document.querySelector('[data-slot="lightbox-content"]')).not.toBeInTheDocument();

      // Return to the route: lightbox should reopen automatically
      rerender(
        <KeepAliveViewActiveContext value={true}>
          <MarkdownRenderer content="![Keep-alive diagram](https://example.com/keep-alive.png)" />
        </KeepAliveViewActiveContext>,
      );

      expect(document.querySelector('[data-slot="lightbox-overlay"]')).toBeInTheDocument();
      expect(document.querySelector('[data-slot="lightbox-content"]')).toBeInTheDocument();
    });

    it('suppresses focus restoration while keep-alive view is inactive but restores focus on normal close', async () => {
      const user = userEvent.setup();
      const { rerender } = render(
        <KeepAliveViewActiveContext value={true}>
          <MarkdownRenderer content="![Focus diagram](https://example.com/focus.png)" />
        </KeepAliveViewActiveContext>,
      );

      const triggerImg = screen.getByAltText('Focus diagram');
      const triggerButton = triggerImg.closest('button') as HTMLButtonElement;
      await user.click(triggerButton);
      expect(document.querySelector('[data-slot="lightbox-content"]')).toBeInTheDocument();

      // Deactivating the view suspends the lightbox without stealing focus back to the hidden trigger button
      rerender(
        <KeepAliveViewActiveContext value={false}>
          <MarkdownRenderer content="![Focus diagram](https://example.com/focus.png)" />
        </KeepAliveViewActiveContext>,
      );

      expect(document.querySelector('[data-slot="lightbox-content"]')).not.toBeInTheDocument();
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(document.activeElement).not.toBe(triggerButton);

      // Returning to the view reopens the lightbox, and normal Escape close restores focus to triggerButton
      rerender(
        <KeepAliveViewActiveContext value={true}>
          <MarkdownRenderer content="![Focus diagram](https://example.com/focus.png)" />
        </KeepAliveViewActiveContext>,
      );

      expect(document.querySelector('[data-slot="lightbox-content"]')).toBeInTheDocument();
      await user.keyboard('{Escape}');

      await waitFor(() => {
        expect(document.querySelector('[data-slot="lightbox-content"]')).not.toBeInTheDocument();
      });
      expect(document.activeElement).toBe(triggerButton);
    });

    it('resets drag state when KeepAliveViewActiveContext becomes false mid-drag', () => {
      const { rerender } = render(
        <KeepAliveViewActiveContext value={true}>
          <MarkdownRenderer content="![Draggable diagram](https://example.com/drag.png)" />
        </KeepAliveViewActiveContext>,
      );

      const triggerImg = screen.getByAltText('Draggable diagram');
      fireEvent.click(triggerImg);

      // Zoom in and begin dragging without releasing mouse button
      fireEvent.click(screen.getByRole('button', { name: '放大' }));
      const stage = document.querySelector('[data-slot="lightbox-stage"]') as HTMLElement;
      fireEvent.mouseDown(stage, { clientX: 100, clientY: 100 });
      fireEvent.mouseMove(stage, { clientX: 140, clientY: 120 });

      const previewImg = stage.querySelector('img') as HTMLImageElement;
      expect(previewImg.style.cursor).toBe('grabbing');

      // Switch away mid-drag and return
      rerender(
        <KeepAliveViewActiveContext value={false}>
          <MarkdownRenderer content="![Draggable diagram](https://example.com/drag.png)" />
        </KeepAliveViewActiveContext>,
      );
      expect(document.querySelector('[data-slot="lightbox-content"]')).not.toBeInTheDocument();

      rerender(
        <KeepAliveViewActiveContext value={true}>
          <MarkdownRenderer content="![Draggable diagram](https://example.com/drag.png)" />
        </KeepAliveViewActiveContext>,
      );

      const reopenedStage = document.querySelector('[data-slot="lightbox-stage"]') as HTMLElement;
      const reopenedImg = reopenedStage.querySelector('img') as HTMLImageElement;
      expect(reopenedImg.style.cursor).toBe('grab');

      // Clicking backdrop should close cleanly (not blocked by stuck drag state)
      fireEvent.click(reopenedStage);
      expect(document.querySelector('[data-slot="lightbox-content"]')).not.toBeInTheDocument();
    });
  });

  describe('Code Blocks', () => {
    it('should render GitHub-native code blocks without manual line numbers', () => {
      const content = '```javascript\nline1\nline2\nline3\nline4\n```';
      const { container } = render(<MarkdownRenderer content={content} />);
      expect(container.querySelector('pre')).toBeInTheDocument();
      expect(container.querySelector('code.language-javascript')).toBeInTheDocument();
      // No synthetic line-number column
      const pre = container.querySelector('pre');
      expect(pre?.querySelectorAll('span[aria-hidden="true"]')).toHaveLength(0);
    });

    it('should not nest the CodeBlock pre inside the outer markdown pre', () => {
      // react-markdown v10 下 pre 收到的子元素 type 是覆写后的 code 组件；
      // 握手失效时外层裸 <pre> 会包住 CodeBlock 自己的 <pre>（双份背景/内边距）。
      const { container } = render(
        <MarkdownRenderer content={'```javascript\nconst a = 1;\n```'} />,
      );
      expect(container.querySelector('pre pre')).toBeNull();
    });

    it('should route language-less fenced blocks through CodeBlock (copy button + trim)', () => {
      const { container } = render(
        <MarkdownRenderer content={'```\n\nplain fenced text\n\n```'} />,
      );
      expect(container.querySelector('pre pre')).toBeNull();
      expect(container.querySelector('button[aria-label="复制代码"]')).toBeInTheDocument();
      expect(container.querySelector('pre code')!.textContent).toBe('plain fenced text');
    });

    it('should provide a hover copy button for code blocks', () => {
      const content = '```javascript\nconsole.log("hello");\n```';
      const { container } = render(<MarkdownRenderer content={content} />);
      expect(container.querySelector('button[aria-label="复制代码"]')).toBeInTheDocument();
    });

    it('should normalize language aliases', () => {
      const { container } = render(<MarkdownRenderer content={'```sh\necho "hello"\n```'} />);
      expect(container.querySelector('.language-bash')).toBeInTheDocument();
    });

    it('should render mermaid fences as diagrams', async () => {
      const { container } = render(
        <MarkdownRenderer content={'```mermaid\nflowchart TD\nA-->B\n```'} />,
      );
      await waitFor(() => {
        expect(container.querySelector('.mermaid')).toBeInTheDocument();
      });
      expect(container.querySelector('.mermaid')).toHaveTextContent('diagram');
    });
  });

  describe('GitHub Flavored Markdown', () => {
    it('should render task lists', () => {
      const { container } = render(<MarkdownRenderer content="- [x] Task 1" />);
      const checkboxes = container.querySelectorAll('input[type="checkbox"]');
      expect(checkboxes).toHaveLength(1);
      expect(checkboxes[0]).toHaveAttribute('checked');
    });

    it('should render strikethrough', () => {
      const { container } = render(<MarkdownRenderer content="~~strikethrough~~" />);
      expect(container.querySelector('del')).toHaveTextContent('strikethrough');
    });

    it('should render tables with alignment', () => {
      const content = `| Left | Center | Right |
|:-----|:------:|------:|
| L1   | C1     | R1    |`;
      const { container } = render(<MarkdownRenderer content={content} />);
      expect(container.querySelector('table')).toBeInTheDocument();
    });
  });

  describe('Performance Optimizations', () => {
    it('should not re-render when content is the same', () => {
      const { rerender } = render(<MarkdownRenderer content="Test content" />);
      const initialElement = screen.getByText('Test content');

      rerender(<MarkdownRenderer content="Test content" />);
      const afterElement = screen.getByText('Test content');

      expect(initialElement).toBe(afterElement);
    });

    it('should handle empty content gracefully', () => {
      const { container } = render(<MarkdownRenderer content="" />);
      expect(container.querySelector('.markdown-body')).toBeInTheDocument();
    });
  });

  describe('shouldRender prop', () => {
    it('should show loading state when shouldRender is false', () => {
      const { container } = render(<MarkdownRenderer content="Test" shouldRender={false} />);
      expect(screen.getByRole('status')).toBeInTheDocument();
      expect(container.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(0);
    });
  });

  describe('enableHtml prop', () => {
    it('should render HTML when enableHtml is true', () => {
      const { container } = render(
        <MarkdownRenderer content="<strong>HTML content</strong>" enableHtml={true} />,
      );
      expect(container.querySelector('strong')).toBeInTheDocument();
    });
  });

  describe('Heading IDs', () => {
    it('should assign IDs to headings from headingIds map', () => {
      const headingIds = new Map<string, string>();
      headingIds.set('Test Heading', 'custom-id-123');

      const { container } = render(
        <MarkdownRenderer content="# Test Heading" headingIds={headingIds} />,
      );
      const h1 = container.querySelector('h1');
      expect(h1).toHaveAttribute('id', 'custom-id-123');
    });

    it('should generate unique IDs for headings not in map', () => {
      const { container } = render(<MarkdownRenderer content="# New Heading" />);
      const h1 = container.querySelector('h1');
      expect(h1?.getAttribute('id')).toMatch(/^heading-extra-\d+$/);
    });

    it('should disambiguate duplicate headings by occurrence count', () => {
      const headingIds = new Map<string, string>();
      headingIds.set('Setup', 'heading-0');
      headingIds.set('Setup__1', 'heading-1');

      const { container } = render(
        <MarkdownRenderer content={'# Setup\n\n# Setup'} headingIds={headingIds} />,
      );
      const [first, second] = Array.from(container.querySelectorAll('h1'));
      expect(first).toHaveAttribute('id', 'heading-0');
      expect(second).toHaveAttribute('id', 'heading-1');
    });
  });

  describe('GitHub Alerts', () => {
    const alertContent = '> [!NOTE]\n> Useful information';

    it('should render GitHub alerts as markdown-alert blocks', () => {
      const { container } = render(<MarkdownRenderer content={alertContent} />);
      const alert = container.querySelector('.markdown-alert.markdown-alert-note');
      expect(alert).toBeInTheDocument();
      expect(alert?.querySelector('.markdown-alert-title')).toHaveTextContent('NOTE');
      expect(alert?.querySelector('svg.octicon')).toBeInTheDocument();
    });

    it('should keep alerts intact when HTML sanitization is enabled', () => {
      const { container } = render(<MarkdownRenderer content={alertContent} enableHtml={true} />);
      const alert = container.querySelector('.markdown-alert.markdown-alert-note');
      expect(alert).toBeInTheDocument();
      expect(alert?.querySelector('svg.octicon path')).toHaveAttribute('d');
    });

    it('should still render plain blockquotes untouched', () => {
      const { container } = render(<MarkdownRenderer content="> quoted text" />);
      expect(container.querySelector('blockquote')).toHaveTextContent('quoted text');
      expect(container.querySelector('.markdown-alert')).not.toBeInTheDocument();
    });
  });

  describe('Gemoji shortcodes', () => {
    it('should convert :smile: to its unicode emoji', () => {
      const { container } = render(<MarkdownRenderer content="Great job! :smile:" />);
      // :smile: → U+1F604 (😄); written as a codepoint so the assertion
      // can't silently pass for a visually similar emoji
      expect(container.querySelector('p')).toHaveTextContent('Great job! \u{1F604}');
    });
  });

  describe('breaks prop', () => {
    const twoLines = 'line one\nline two';

    it('should join single newlines into one paragraph by default (GitHub parity)', () => {
      const { container } = render(<MarkdownRenderer content={twoLines} />);
      expect(container.querySelectorAll('p')).toHaveLength(1);
      expect(container.querySelector('br')).toBeNull();
    });

    it('should convert single newlines to <br> when breaks is true', () => {
      const { container } = render(<MarkdownRenderer content={twoLines} breaks={true} />);
      expect(container.querySelector('br')).not.toBeNull();
    });
  });

  describe('Math (KaTeX)', () => {
    it('uses a Safari-compatible inline math detector', () => {
      // 老 Safari 不支持 lookbehind：直接断言导出正则的 source，
      // 避免对整个文件做文本扫描，也去掉对 cwd 的依赖。
      // 正向 (?<= 与负向 (?<! 两种 lookbehind 一并拒绝。
      expect(MATH_PATTERN.source).not.toMatch(/\(\?<([=!])/);
      // 防止为绕过检查而破坏检测能力：四种数学语法仍必须命中
      expect(MATH_PATTERN.test('$$E=mc^2$$')).toBe(true);
      expect(MATH_PATTERN.test('\\[display\\]')).toBe(true);
      expect(MATH_PATTERN.test('\\(inline\\)')).toBe(true);
      expect(MATH_PATTERN.test('$x^2$')).toBe(true);
    });

    it('should not load math support for plain documents', async () => {
      // 本用例必须在下方 display-math 用例之前运行：vitest 会缓存已解析的 mock
      // 模块，display 用例触发过动态 import 后计数器不再增长。
      mathLoaderCalls.remark = 0;
      mathLoaderCalls.rehype = 0;
      const { container } = render(<MarkdownRenderer content="Just $5 and text" />);
      // 与 effect 相同的门控判断：普通文档不满足数学语法
      expect(MATH_PATTERN.test('Just $5 and text')).toBe(false);
      // 排空动态导入的微任务：若 effect 绕过门控发起 import，计数器会在这里增长
      for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0));
      expect(mathLoaderCalls.remark).toBe(0);
      expect(mathLoaderCalls.rehype).toBe(0);
      expect(container.querySelector('.katex')).toBeNull();
    });

    it('should lazily load KaTeX and render display math', async () => {
      const { container } = render(<MarkdownRenderer content="$$E=mc^2$$" />);
      await waitFor(
        () => {
          expect(container.querySelector('.katex')).toBeInTheDocument();
        },
        { timeout: 5000 },
      );
    }, 10000);
  });
});
