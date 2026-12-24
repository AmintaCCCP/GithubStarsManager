import { useT } from '../i18n/useT';
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { ArrowDown } from 'lucide-react';
import { useKeepAliveViewActive } from '../hooks/useKeepAliveViewActive';
import { useAppStore } from '../store/useAppStore';
import { Button } from './ui/button';

interface ScrollToBottomProps {
  scrollContainerRef: React.RefObject<HTMLElement | null>;
}

export const ScrollToBottom: React.FC<ScrollToBottomProps> = ({ scrollContainerRef }) => {
  const t = useT('app');
  const isViewActive = useKeepAliveViewActive();
  const [isVisible, setIsVisible] = useState(false);
  // 当 README 模态框打开时隐藏按钮，避免遮挡模态框内容
  const readmeModalOpen = useAppStore((state) => state.readmeModalOpen);
  const reduceMotion = useAppStore((state) => state.themeTokens.animation === 'reduced');
  const containerRef = useRef<HTMLElement | null>(null);

  const checkVisibility = useCallback(() => {
    const container = scrollContainerRef.current;
    if (!container) return;

    const { scrollTop, scrollHeight, clientHeight } = container;
    const containerCanScroll = scrollHeight > clientHeight + 50;

    if (containerCanScroll) {
      const isNearBottom = scrollTop + clientHeight >= scrollHeight - 50;
      setIsVisible(scrollTop > 50 && !isNearBottom);
    } else {
      const windowScrollY = window.scrollY;
      const documentHeight = document.documentElement.scrollHeight;
      const viewportHeight = window.innerHeight;
      const isNearBottom = windowScrollY + viewportHeight >= documentHeight - 50;
      setIsVisible(windowScrollY > 50 && !isNearBottom);
    }
  }, [scrollContainerRef]);

  const scrollToBottom = useCallback(() => {
    const container = scrollContainerRef.current;
    if (!container) return;

    const { scrollHeight, clientHeight } = container;
    const containerCanScroll = scrollHeight > clientHeight + 50;
    const systemReduceMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const behavior: ScrollBehavior = reduceMotion || systemReduceMotion ? 'auto' : 'smooth';

    if (containerCanScroll) {
      container.scrollTo({
        top: scrollHeight,
        behavior,
      });
    } else {
      window.scrollTo({
        top: document.documentElement.scrollHeight,
        behavior,
      });
    }
  }, [reduceMotion, scrollContainerRef]);

  useEffect(() => {
    if (!isViewActive) {
      setIsVisible(false);
      return;
    }

    const container = scrollContainerRef.current;
    if (!container) return;

    containerRef.current = container;

    container.addEventListener('scroll', checkVisibility, { passive: true });
    window.addEventListener('scroll', checkVisibility, { passive: true });
    checkVisibility();

    return () => {
      if (containerRef.current) {
        containerRef.current.removeEventListener('scroll', checkVisibility);
      }
      window.removeEventListener('scroll', checkVisibility);
    };
  }, [checkVisibility, isViewActive, scrollContainerRef]);

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      onClick={scrollToBottom}
      className={`
        fixed z-floating
        flex size-9 items-center justify-center
        rounded-lg border-0 bg-floating text-secondary shadow-elev-2
        transition-[opacity,transform,background-color,color] duration-micro ease-out-subtle
        hover:bg-fill-hover hover:text-foreground hover:duration-instant
        focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50
        ${
          isVisible && !readmeModalOpen
            ? 'opacity-100 translate-y-0 pointer-events-auto'
            : 'opacity-0 translate-y-3 pointer-events-none'
        }
        bottom-24 left-4
        sm:bottom-28 sm:left-6
        lg:bottom-24 lg:left-10
      `}
      aria-label={t('scrollToBottom.scroll-to-bottom')}
      aria-hidden={!isVisible || readmeModalOpen}
      tabIndex={isVisible && !readmeModalOpen ? 0 : -1}
      title={t('scrollToBottom.scroll-to-bottom')}
    >
      <ArrowDown className="size-4" />
    </Button>
  );
};
