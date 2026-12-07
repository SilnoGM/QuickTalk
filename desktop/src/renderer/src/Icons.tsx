type IconName =
  | 'search'
  | 'folder'
  | 'list'
  | 'grid'
  | 'filter'
  | 'sliders'
  | 'close'
  | 'pin'
  | 'pin-filled'
  | 'plus'
  | 'star'
  | 'chevron'
  | 'check'
  | 'copy'
  | 'edit'
  | 'trash'
  | 'cloud-off'
  | 'upload'
  | 'file';

export function Icon({ name, className = 'ico' }: { name: IconName; className?: string }) {
  const common = {
    className,
    viewBox: '0 0 24 24',
    'aria-hidden': true
  } as const;

  switch (name) {
    case 'search':
      return (
        <svg {...common}>
          <circle cx="10.8" cy="10.8" r="6.3" />
          <path d="m15.4 15.4 4.2 4.2" />
        </svg>
      );
    case 'folder':
      return (
        <svg {...common}>
          <path d="M3.5 7.2a2 2 0 0 1 2-2h4l2 2.2h7a2 2 0 0 1 2 2v7.6a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2Z" />
        </svg>
      );
    case 'list':
      return (
        <svg {...common}>
          <path d="M8 6h12M8 12h12M8 18h12" />
          <circle cx="4" cy="6" r=".9" />
          <circle cx="4" cy="12" r=".9" />
          <circle cx="4" cy="18" r=".9" />
        </svg>
      );
    case 'grid':
      return (
        <svg {...common}>
          <rect x="4" y="4" width="6.2" height="6.2" rx="1.2" />
          <rect x="13.8" y="4" width="6.2" height="6.2" rx="1.2" />
          <rect x="4" y="13.8" width="6.2" height="6.2" rx="1.2" />
          <rect x="13.8" y="13.8" width="6.2" height="6.2" rx="1.2" />
        </svg>
      );
    case 'filter':
      return (
        <svg {...common}>
          <path d="M4 5h16l-6.4 7.2v5.2L10.4 19v-6.8Z" />
        </svg>
      );
    case 'sliders':
      return (
        <svg {...common}>
          <path d="M4 7h16M4 12h16M4 17h16" />
          <circle cx="9" cy="7" r="1.8" />
          <circle cx="15" cy="12" r="1.8" />
          <circle cx="8" cy="17" r="1.8" />
        </svg>
      );
    case 'close':
      return (
        <svg {...common}>
          <path d="m6 6 12 12M18 6 6 18" />
        </svg>
      );
    case 'pin':
      return (
        <svg {...common}>
          <path d="M9.2 4.2h5.6" />
          <path d="M10.2 4.2v3.6L8.2 11h7.6l-2-3.2V4.2" />
          <path d="M12 11v7.8" />
        </svg>
      );
    case 'pin-filled':
      return (
        <svg {...common}>
          <path d="M9.2 4.2h5.6" />
          <path
            d="M10.2 4.2v3.6L8.2 11h7.6l-2-3.2V4.2Z"
            style={{ fill: 'currentColor', stroke: 'none' }}
          />
          <path d="M12 11v7.8" />
        </svg>
      );
    case 'plus':
      return (
        <svg {...common}>
          <path d="M12 5v14M5 12h14" />
        </svg>
      );
    case 'star':
      return (
        <svg {...common}>
          <path d="m12 3.6 2.5 5.1 5.6.8-4 4 .9 5.6-5-2.7-5 2.7.9-5.6-4-4 5.6-.8Z" />
        </svg>
      );
    case 'chevron':
      return (
        <svg {...common}>
          <path d="m9 6 6 6-6 6" />
        </svg>
      );
    case 'check':
      return (
        <svg {...common}>
          <path d="m5 12.5 4.2 4.2L19 6.8" />
        </svg>
      );
    case 'copy':
      return (
        <svg {...common}>
          <rect x="8.4" y="8.4" width="11.2" height="11.2" rx="2.6" />
          <path d="M15.6 8.4V6.4A2.4 2.4 0 0 0 13.2 4H6.4A2.4 2.4 0 0 0 4 6.4v6.8a2.4 2.4 0 0 0 2.5 2.4h2" />
        </svg>
      );
    case 'edit':
      return (
        <svg {...common}>
          <path d="M4.4 19.6h4l9.8-9.8a2 2 0 0 0-2.8-2.8L5.6 16.8Z" />
          <path d="m13.8 8.6 2.8 2.8" />
        </svg>
      );
    case 'trash':
      return (
        <svg {...common}>
          <path d="M4.2 7h15.6M9.2 7V4.8h5.6V7M6.6 7l.9 12.2h9l.9-12.2" />
        </svg>
      );
    case 'cloud-off':
      return (
        <svg {...common}>
          <path d="M6.2 17.5h10.9a3.8 3.8 0 0 0 1.2-7.4A5.4 5.4 0 0 0 7.6 8.4" />
          <path d="m5.2 5.2 13.6 13.6" />
        </svg>
      );
    case 'upload':
      return (
        <svg {...common}>
          <path d="M12 16V4.8M7.6 9.2 12 4.8l4.4 4.4" />
          <path d="M4.5 15.5v2.3a1.7 1.7 0 0 0 1.7 1.7h11.6a1.7 1.7 0 0 0 1.7-1.7v-2.3" />
        </svg>
      );
    case 'file':
      return (
        <svg {...common}>
          <path d="M6 3.8h7.2L18 8.6v11.6H6Z" />
          <path d="M13.2 3.8v4.8H18" />
        </svg>
      );
    default:
      return null;
  }
}

export type { IconName };
