import React from 'react';
import {
  Bookmark,
  Clock,
  Code2,
  Filter,
  Flame,
  Layers3,
  Shield,
  Sparkles,
  Star,
  Tag,
} from 'lucide-react';

interface SmartViewIconProps {
  icon?: string;
  className?: string;
}

export const SmartViewIcon: React.FC<SmartViewIconProps> = ({
  icon,
  className = 'size-3.5 shrink-0',
}) => {
  switch (icon) {
    case 'sparkles':
      return <Sparkles className={className} aria-hidden="true" />;
    case 'filter':
      return <Filter className={className} aria-hidden="true" />;
    case 'star':
      return <Star className={className} aria-hidden="true" />;
    case 'code':
      return <Code2 className={className} aria-hidden="true" />;
    case 'flame':
      return <Flame className={className} aria-hidden="true" />;
    case 'layers':
      return <Layers3 className={className} aria-hidden="true" />;
    case 'shield':
      return <Shield className={className} aria-hidden="true" />;
    case 'clock':
      return <Clock className={className} aria-hidden="true" />;
    case 'tag':
      return <Tag className={className} aria-hidden="true" />;
    case 'bookmark':
      return <Bookmark className={className} aria-hidden="true" />;
    default:
      if (icon && /[^\x20-\x7E]/.test(icon)) {
        return (
          <span className="text-sm leading-none" aria-hidden="true">
            {icon}
          </span>
        );
      }
      return <Bookmark className={className} aria-hidden="true" />;
  }
};
